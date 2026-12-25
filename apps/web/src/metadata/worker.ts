import type { DvPage } from '@opal/core/dataview'
import { dataviewPage, localCsvPaths } from '@opal/core/metadata'
import { NgramModel } from '@opal/core/ngram'
import type { TaskItem, TaskPriority, TaskStatus } from '@opal/core/tasks'
import type { BindingSpec, Database, PreparedStatement } from '@sqlite.org/sqlite-wasm'
import { DEMO_VAULT_DIR } from '../vault/demo'
import { basenameOf, extOf, nameOf, walkFiles } from '../vault/walk'
import { GRAPH_BUDGET, selectGraph } from './graph'
import { parseMarkdown } from './parse'
import {
  cancelledInitError,
  type PageSnapshot,
  type WorkerRequest,
  type WorkerResponse,
  type WorkerResponseError,
} from './protocol'
import { addResolvePath, buildResolveIndex, keyOf, type ResolveIndex, resolveLink } from './resolve'
import { csvSnapshots } from './sqlite/csv'
import {
  closeOpenedDb,
  discardVaultDbFiles,
  isCorruptDbError,
  type OpenedDb,
  openVaultDb,
  purgeAllVaultDbs,
  reopenVaultDb,
} from './sqlite/db'
import { ftsMatchQuery, ftsQueryTerms } from './sqlite/fts'
import { assertCacheReadable, ensureSchemaVersion } from './sqlite/migrate'
import {
  finalizeWriteStatements,
  makeWriteStatements,
  type ParsedNote,
  refreshNote,
} from './sqlite/writes'
import type {
  Backlink,
  FileMeta,
  GraphData,
  GraphMode,
  IndexProgress,
  SearchHit,
  TagCount,
} from './types'

// `self` is DOM-typed because tsconfig pulls in both DOM and WebWorker libs;
// narrow it to the worker scope so postMessage has the single-arg signature.
const ctx = self as unknown as DedicatedWorkerGlobalScope

// Bumped on each init; an in-flight index aborts when it sees a newer token.
let indexToken = 0
let purgeCutoffToken = 0
let currentVaultId = ''
let currentRoot: FileSystemDirectoryHandle | undefined
let indexRevision = 0
// A new vault already passes every field through this worker. Keep just the
// serialized projection until the first dashboard asks, not the Markdown or
// task trees. A warm index (including existing creation times) stays on SQLite.
let initialFields: string[] | undefined
const FIELD_BUFFER_CHARS = 16 * 1024 * 1024
let opened: OpenedDb | null = null
let paused = false

// Queries can arrive while init() is still booting SQLite (async). Gate them on
// the db being open so they wait — and answer against the progressively-indexed
// db — instead of throwing. Resolves with the open db as soon as it's available,
// or null when no vault is open / init failed.
interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
}
function deferred<T>(): Deferred<T> {
  return Promise.withResolvers<T>()
}
let dbReady: Promise<Database | null> = Promise.resolve(null)

// File handles answer through the browser's file-system process, so throughput
// comes from keeping many requests in flight, not from the thread's own work.
const STAT_WINDOW = 64
const READ_AHEAD = 32
const WRITE_BATCH = 500
// Parsed notes retain their source text and derived trees until SQLite accepts
// them. Bound both one hostile note and the combined read/write pipeline by
// declared UTF-8 bytes; the fixed budgets also cover UTF-16 expansion.
const MAX_INDEXED_NOTE_BYTES = 8 * 1024 * 1024
const INDEX_READ_AHEAD_BYTES = 32 * 1024 * 1024
const INDEX_WRITE_BATCH_BYTES = 16 * 1024 * 1024
const SEARCH_MARK_START = '\u0001'
const SEARCH_MARK_END = '\u0002'
const SEARCH_EXCERPT_MAX = 220
const SEARCH_SNIPPET_TOKENS = 32
const SEARCH_LINE_TERM_LIMIT = 8

type Row = Record<string, unknown>

interface FileEntry {
  path: string
  handle: FileSystemFileHandle
}

interface WalkedFile {
  path: string
  mtime: number
  size: number
  file: File
}

interface NoteKey {
  path: string
  mtime: number
  size: number
}

interface DeleteStatements {
  deleteLinks: PreparedStatement
  deleteTags: PreparedStatement
  deleteTasks: PreparedStatement
  deleteNote: PreparedStatement
}

interface CachedResolveIndex {
  db: Database
  index: ResolveIndex
}

interface HighlightedExcerpt {
  excerpt: string
  ranges: [number, number][]
}

// Live edits, removals and renames that arrived while a scan was reading the vault.
// The scan's file snapshots predate them, so it must not write those paths; it
// rescans instead, which sees the vault as it is now.
interface LiveMutations {
  paths: Set<string>
  trees: string[]
}
let scanMutations: LiveMutations | null = null

function noteLiveMutation(touched: { paths?: string[]; trees?: string[] }): void {
  if (!scanMutations) return
  for (const path of touched.paths ?? []) scanMutations.paths.add(path)
  scanMutations.trees.push(...(touched.trees ?? []))
}

function isLiveMutation(mutations: LiveMutations, path: string): boolean {
  return (
    mutations.paths.has(path) ||
    mutations.trees.some((tree) => path === tree || path.startsWith(`${tree}/`))
  )
}

let cachedResolveIndex: CachedResolveIndex | null = null
// Built from the notes table on the first completion request, then updated by
// every write. Dropped whenever the database may change underneath it.
let wordModel: NgramModel | null = null

ctx.onmessage = (e: MessageEvent) => {
  if (isWorkerRequest(e.data)) void handle(e.data)
}

function isWorkerRequest(data: unknown): data is WorkerRequest {
  return (
    typeof data === 'object' &&
    data !== null &&
    'type' in data &&
    'id' in data &&
    typeof data.type === 'string' &&
    typeof data.id === 'number'
  )
}

type RequestType = WorkerRequest['type']
type RequestOf<T extends RequestType> = Extract<WorkerRequest, { type: T }>
type RequestHandler<T extends RequestType> = (req: RequestOf<T>) => Promise<void>

const requestHandlers = {
  init: handleInit,
  'purge-local-indexes': handlePurgeLocalIndexes,
  pause: handlePause,
  resume: handleResume,
  update: handleUpdate,
  remove: handleRemove,
  rename: handleRename,
  search: handleSearch,
  backlinks: handleBacklinks,
  tags: handleTags,
  graph: handleGraph,
  tasks: handleTasks,
  pages: handlePages,
  'field-pages': handlePages,
  complete: handleComplete,
  'warm-words': handleWarmWords,
} satisfies { [K in RequestType]: RequestHandler<K> }

async function handle(req: WorkerRequest): Promise<void> {
  try {
    await requestHandlers[req.type](req as never)
  } catch (err) {
    respondError(req.id, requestFailure(err))
  }
}

function requestFailure(err: unknown): WorkerResponseError {
  return { code: 'request-failed', message: err instanceof Error ? err.message : String(err) }
}

async function handleInit(req: RequestOf<'init'>): Promise<void> {
  const d = deferred<Database | null>()
  dbReady = d.promise
  try {
    await reindexAll(req.id, req.root, req.vaultId, d.resolve)
  } finally {
    d.resolve(currentVaultId === req.vaultId ? (opened?.db ?? null) : null)
  }
}

async function handlePurgeLocalIndexes(req: RequestOf<'purge-local-indexes'>): Promise<void> {
  await purgeLocalIndexData()
  respond(req.id, null)
}

async function handlePause(req: RequestOf<'pause'>): Promise<void> {
  await pauseDb()
  respond(req.id, null)
}

async function handleResume(req: RequestOf<'resume'>): Promise<void> {
  await resumeDb()
  respond(req.id, null)
}

async function handleUpdate(req: RequestOf<'update'>): Promise<void> {
  await mutateDb(req.id, { paths: [req.path] }, (db) => {
    if (extOf(req.path) === 'md') return updateNote(db, req.path, req.content, req.stat)
    return true // A referenced CSV may have changed.
  })
}

async function handleRemove(req: RequestOf<'remove'>): Promise<void> {
  await mutateDb(req.id, { paths: [req.path] }, (db) => deleteNotePaths(db, [req.path]))
}

async function handleRename(req: RequestOf<'rename'>): Promise<void> {
  await mutateDb(req.id, { trees: [req.from, req.to] }, (db) => renameInDb(db, req.from, req.to))
}

async function handleSearch(req: RequestOf<'search'>): Promise<void> {
  await respondFromDb(req.id, [], (db) => search(db, req.query, req.limit))
}

async function handleBacklinks(req: RequestOf<'backlinks'>): Promise<void> {
  await respondFromDb(req.id, [], (db) => backlinks(db, req.path))
}

async function handleTags(req: RequestOf<'tags'>): Promise<void> {
  await respondFromDb(req.id, [], tagCounts)
}

async function handleGraph(req: RequestOf<'graph'>): Promise<void> {
  await respondFromDb(req.id, emptyGraph(), (db) => graph(db, req.mode))
}

const TASK_CHUNK_SIZE = 1024

async function handleTasks(req: RequestOf<'tasks'>): Promise<void> {
  const ready = dbReady
  const db = await ready
  if (!db?.isOpen() || ready !== dbReady) return respond(req.id, [])
  const rows = await readRows(db, 'tasks')
  if (!rows || ready !== dbReady || !db.isOpen()) return respond(req.id, [])
  const { tasks } = rows
  if (tasks.length <= TASK_CHUNK_SIZE) return respond(req.id, tasks)

  // Slice one completed snapshot, never re-read later chunks after an edit.
  // Yield between clones so a search can run before the next batch is queued.
  const channel = new MessageChannel()
  try {
    for (let offset = 0; offset < tasks.length; offset += TASK_CHUNK_SIZE) {
      const end = offset + TASK_CHUNK_SIZE
      const done = end >= tasks.length
      ctx.postMessage({
        type: 'task-chunk',
        id: req.id,
        offset,
        tasks: tasks.slice(offset, end),
        done,
      } satisfies WorkerResponse)
      if (done) return
      const turn = deferred<void>()
      channel.port1.onmessage = () => turn.resolve()
      channel.port2.postMessage(null)
      await turn.promise
      if (fieldRead) await fieldRead.catch(() => undefined)
      if (ready !== dbReady || !db.isOpen()) return respond(req.id, [])
    }
  } finally {
    channel.port1.close()
    channel.port2.close()
  }
}

type PageRequest = RequestOf<'pages' | 'field-pages'>

// Coalesce overlapping requests of the same kind without ever giving a
// full query a projection missing task or list data.
const pageBatches = new Map<PageRequest['type'], { ready: typeof dbReady; ids: number[] }>()

async function handlePages(req: PageRequest): Promise<void> {
  const ready = dbReady
  const batch = pageBatches.get(req.type)
  if (batch?.ready === ready) {
    batch.ids.push(req.id)
    return
  }
  const ids: number[] = []
  pageBatches.set(req.type, { ready, ids })
  const tick = Promise.withResolvers<void>()
  setTimeout(tick.resolve, 0)
  await tick.promise
  if (pageBatches.get(req.type)?.ready === ready) pageBatches.delete(req.type)
  try {
    respond(req.id, await pageSnapshot(ready, req.type), ids)
  } catch (err) {
    const failure = requestFailure(err)
    respondError(req.id, failure)
    for (const id of ids) respondError(id, failure)
  }
}

async function pageSnapshot(
  ready: typeof dbReady,
  mode: PageRequest['type'],
): Promise<PageSnapshot> {
  const db = await ready
  if (ready !== dbReady) return { pages: [], reusable: false }
  const root = currentRoot
  if (!db?.isOpen() || !root) return { pages: [], reusable: false }

  const token = indexToken
  const rows = await readRows(db, mode)
  if (!rows) return { pages: [], reusable: false }
  const { notes, revision, sources } = rows
  const sameVault = () => indexToken === token && db.isOpen()
  const current = () => sameVault() && indexRevision === revision
  // Even a missing CSV may appear without a Markdown index change.
  const csv = await csvSnapshots(db, root, sources, current)
  // Concurrent snapshots share Markdown rows, not their live CSV reads.
  if (!sameVault()) return { pages: [], reusable: false }
  return {
    pages: csv.length ? notes.concat(csv) : notes,
    reusable: sources.length === 0 && current(),
  }
}

async function handleComplete(req: RequestOf<'complete'>): Promise<void> {
  await respondFromDb(req.id, [], (db) =>
    wordModelFor(db).complete(req.context, req.prefix, req.limit),
  )
}

async function handleWarmWords(req: RequestOf<'warm-words'>): Promise<void> {
  const ready = dbReady
  const db = await ready
  if (db?.isOpen() && ready === dbReady && !wordModel) {
    const model = await scanNotes(
      db,
      () => new NgramModel(),
      (model, range) => {
        for (const row of db.selectObjects(
          'SELECT content FROM notes WHERE id BETWEEN ? AND ?',
          range,
        )) {
          model.add(stringValue(row.content))
        }
      },
    )
    // An interactive completion may already have built the model during a yield.
    if (model) wordModel ??= model
  }
  respond(req.id, null)
}

async function mutateDb(
  id: number,
  touched: { paths?: string[]; trees?: string[] },
  write: (db: Database) => boolean | void,
): Promise<void> {
  const db = await dbReady
  if (db) {
    const changed = write(db)
    // An identical live save still supersedes a stale read in the current scan.
    noteLiveMutation(touched)
    if (changed !== false) emitChanged()
  }
  respond(id, null)
}

async function respondFromDb<T>(id: number, fallback: T, read: (db: Database) => T): Promise<void> {
  const db = await dbReady
  respond(id, db ? read(db) : fallback)
}

async function purgeLocalIndexData(): Promise<void> {
  const token = ++indexToken
  purgeCutoffToken = Math.max(purgeCutoffToken, token)
  const staleOpened = opened
  opened = null
  currentVaultId = ''
  currentRoot = undefined
  invalidateResolveIndex()
  wordModel = null
  dbReady = Promise.resolve(null)
  paused = false
  await purgeAllVaultDbs(staleOpened)
  postProgress({ indexed: 0, total: 0, oversized: 0, done: true })
  emitChanged()
}

async function pauseDb(): Promise<void> {
  if (paused) return
  initialFields = undefined
  indexToken++
  if (opened) {
    if (opened.db.isOpen()) opened.db.close()
    opened.pool.pauseVfs()
  }
  dbReady = Promise.resolve(null)
  invalidateResolveIndex()
  wordModel = null
  paused = true
}

async function resumeDb(): Promise<void> {
  if (!paused) return
  if (!opened || !currentVaultId) {
    paused = false
    return
  }
  await opened.pool.unpauseVfs()
  opened.db = reopenVaultDb(opened.pool, currentVaultId)
  dbReady = Promise.resolve(opened.db)
  paused = false
}

async function reindexAll(
  id: number,
  root: RequestOf<'init'>['root'],
  vaultId: string,
  onReady: (db: Database) => void,
): Promise<void> {
  const token = ++indexToken
  initialFields = undefined
  wordModel = null
  const db = await openReindexDb(vaultId, token)
  if (cancelInitIfStale(id, token)) return
  if (!db) throw new Error('Metadata database did not open.')

  if (root === 'demo') {
    root = await (await navigator.storage.getDirectory()).getDirectoryHandle(DEMO_VAULT_DIR)
    if (cancelInitIfStale(id, token)) return
  }
  currentRoot = root
  onReady(db)

  let total = 0
  let indexed = 0
  let oversized = 0
  let projection: string[] | undefined
  try {
    // A rename can move files the scan hasn't indexed yet. Only that case needs
    // a new walk: a live update or removal already supplies the complete change.
    for (;;) {
      const mutations: LiveMutations = { paths: new Set(), trees: [] }
      scanMutations = mutations
      const walkedFiles = await walkMarkdownFiles(root, token, (walked) => {
        total = walked
        postProgress({ indexed: 0, total, oversized: 0, done: total === 0 })
      })
      if (cancelInitIfStale(id, token)) return
      if (!walkedFiles) throw new Error('Metadata file scan did not complete.')

      const existing = loadNoteKeys(db)
      const plan = planReindex(walkedFiles, existing, total)
      oversized = plan.oversized
      if (cancelInitIfStale(id, token)) return
      // A note a live edit just added is absent from this pass's walk; keep it.
      const evict = plan.evict.filter((path) => !isLiveMutation(mutations, path))
      deleteNotePaths(db, evict)
      if (evict.length) emitChanged()

      const pass = await parseAndApplyChangedNotes(
        db,
        plan,
        total,
        token,
        mutations,
        existing.size === 0,
      )
      if (cancelInitIfStale(id, token)) return
      if (pass === null) throw new Error('Metadata indexing did not complete.')
      indexed = pass.indexed
      projection = mutations.paths.size || mutations.trees.length ? undefined : pass.projection
      if (!mutations.trees.length) break
    }
  } finally {
    if (token === indexToken) scanMutations = null
  }

  // Invalidate partial snapshots before progress and init consumers request the final one.
  emitChanged()
  if (projection) {
    initialFields = projection
    setTimeout(() => {
      if (token === indexToken) initialFields = undefined
    }, 10_000)
  }
  postProgress({ indexed, total, oversized, done: true })
  respond(id, { count: indexed })
}

function cancelInitIfStale(id: number, token: number): boolean {
  const error = cancelledInitError(token, indexToken)
  if (!error) return false
  respondError(id, error)
  return true
}

async function openReindexDb(vaultId: string, token: number): Promise<Database | null> {
  try {
    return await ensureVaultDb(vaultId, token)
  } catch (err) {
    if (token !== indexToken) return null
    throw err
  }
}

// Stats each note as the walk finds it, so file-handle latency overlaps the walk
// instead of following it. `onWalked` gets the note count when the walk ends,
// before the last stats land. Notes that cannot be stat'd are left out; the
// rest keep walk order.
async function walkMarkdownFiles(
  root: FileSystemDirectoryHandle,
  token: number,
  onWalked: (total: number) => void,
): Promise<WalkedFile[] | null> {
  const stats: (WalkedFile | null)[] = []
  let active = 0
  let wake: (() => void) | undefined
  // Only the walker waits for a slot. Racing the entire window on each file
  // would attach another listener to every outstanding stat on every iteration.
  const waitForStat = () => {
    const { promise, resolve } = Promise.withResolvers<void>()
    wake = resolve
    return promise
  }
  for await (const entry of walkFiles(root)) {
    if (token !== indexToken) return null
    if (extOf(entry.path) !== 'md') continue
    if (active === STAT_WINDOW) await waitForStat()
    if (token !== indexToken) return null
    const index = stats.length
    stats.push(null)
    active++
    void statMarkdownEntry(entry).then((stat) => {
      stats[index] = stat
      active--
      wake?.()
      wake = undefined
    })
  }
  if (token !== indexToken) return null
  onWalked(stats.length)
  while (active) await waitForStat()
  if (token !== indexToken) return null
  return stats.filter((stat) => stat !== null)
}

async function statMarkdownEntry(entry: FileEntry): Promise<WalkedFile | null> {
  try {
    const file = await entry.handle.getFile()
    return { path: entry.path, mtime: file.lastModified, size: file.size, file }
  } catch {
    return null
  }
}

interface ReindexPlan {
  toRead: WalkedFile[]
  evict: string[]
  newPaths: Set<string>
  indexed: number
  oversized: number
}

function planReindex(
  walkedFiles: WalkedFile[],
  existing: Map<string, NoteKey>,
  total: number,
): ReindexPlan {
  const walkedPaths = new Set(walkedFiles.map((entry) => entry.path))
  const toRead: WalkedFile[] = []
  const evict: string[] = []
  const newPaths = new Set<string>()
  let indexed = total - walkedFiles.length
  let oversized = 0

  for (const entry of walkedFiles) {
    const prev = existing.get(entry.path)
    if (!isIndexableNoteSize(entry.size)) {
      if (prev) evict.push(entry.path)
      oversized++
      indexed = advanceReindexProgress(indexed, total, oversized)
      continue
    }
    if (prev && prev.mtime === entry.mtime && prev.size === entry.size) {
      indexed = advanceReindexProgress(indexed, total, oversized)
      continue
    }
    toRead.push(entry)
    if (!prev) newPaths.add(entry.path)
  }

  evict.push(...[...existing.keys()].filter((path) => !walkedPaths.has(path)))
  return { toRead, evict, newPaths, indexed, oversized }
}

function isIndexableNoteSize(size: number): boolean {
  return Number.isFinite(size) && size >= 0 && size <= MAX_INDEXED_NOTE_BYTES
}

function advanceReindexProgress(indexed: number, total: number, oversized: number): number {
  const next = indexed + 1
  if (next % 64 === 0 && next < total) {
    postProgress({ indexed: next, total, oversized, done: false })
  }
  return next
}

async function parseAndApplyChangedNotes(
  db: Database,
  plan: ReindexPlan,
  total: number,
  token: number,
  mutations: LiveMutations,
  emptyIndex: boolean,
): Promise<{ indexed: number; projection?: string[] } | null> {
  let projection: string[] | undefined = emptyIndex ? [] : undefined
  let remaining = FIELD_BUFFER_CHARS
  const pending: ParsedNote[] = []
  const unreadable: string[] = []
  let indexed = plan.indexed
  let pendingBytes = 0

  // Reads run ahead by both count and declared bytes. Pending parsed notes share
  // the same retained-byte budget, so resolved promises cannot accumulate behind
  // a count-only write batch. Notes are still consumed and written in plan order.
  const ahead: {
    entry: WalkedFile
    bytes: number
    result: Promise<ParsedNote | null>
  }[] = []
  const { toRead } = plan
  let aheadBytes = 0
  let nextRead = 0
  const fillReadAhead = () => {
    while (nextRead < toRead.length && ahead.length < READ_AHEAD) {
      const entry = toRead[nextRead]
      if (pendingBytes + aheadBytes + entry.size > INDEX_READ_AHEAD_BYTES) break
      ahead.push({ entry, bytes: entry.size, result: parseWalkedFile(entry) })
      aheadBytes += entry.size
      nextRead++
    }
  }
  fillReadAhead()
  while (ahead.length) {
    const read = ahead.shift()!
    const note = await read.result
    aheadBytes -= read.bytes
    if (token !== indexToken) return null
    if (note) {
      pending.push(note)
      pendingBytes += read.bytes
      if (projection) {
        const row = serializeFields(note)
        if (!row || (remaining -= row.length) < 0) projection = undefined
        else projection.push(row)
      }
    } else unreadable.push(read.entry.path)
    indexed = advanceReindexProgress(indexed, total, plan.oversized)
    fillReadAhead()
    if (pending.length >= WRITE_BATCH || pendingBytes >= INDEX_WRITE_BATCH_BYTES) {
      flushParsedNotes(db, pending, plan.newPaths, mutations)
      pendingBytes = 0
      if (token !== indexToken) return null
      fillReadAhead()
    }
  }

  flushParsedNotes(db, pending, plan.newPaths, mutations)
  // A changed note that cannot be read must not keep serving its previous revision.
  const stale = unreadable.filter((path) => !isLiveMutation(mutations, path))
  if (stale.length) {
    deleteNotePaths(db, stale)
    emitChanged()
  }
  return { indexed, projection }
}

function serializeFields({ path, mtime, size, meta }: ParsedNote): string | undefined {
  const { fields, tags, inline, frontmatter, csvSources } = meta
  try {
    return JSON.stringify({ path, mtime, size, fields, tags, inline, frontmatter, csvSources })
  } catch {
    // Use the ordinary stored representation for non-JSON YAML.
    return undefined
  }
}

async function parseWalkedFile(entry: WalkedFile): Promise<ParsedNote | null> {
  // Keep the check at the read boundary as well as in planning so a future
  // caller cannot start an oversized full-file read accidentally.
  if (!isIndexableNoteSize(entry.size)) return null
  try {
    const text = await entry.file.text()
    const meta = parseMarkdown(entry.path, text)
    return {
      path: entry.path,
      mtime: entry.mtime,
      size: entry.size,
      content: text,
      meta,
      tasks: meta.tasks,
    }
  } catch {
    return null
  }
}

function flushParsedNotes(
  db: Database,
  pending: ParsedNote[],
  newPaths: Set<string>,
  mutations: LiveMutations,
): void {
  const notes = pending.filter((note) => !isLiveMutation(mutations, note.path))
  pending.length = 0
  if (notes.length === 0) return
  applyParsedNotes(db, notes)
  // Inserts receive increasing SQLite IDs. Append in commit order to retain
  // the same tie-breaking as a fresh SELECT ... ORDER BY id.
  if (cachedResolveIndex?.db === db) {
    for (const note of notes) {
      if (newPaths.has(note.path)) addResolvePath(cachedResolveIndex.index, note.path)
    }
  }
  emitChanged()
}

async function ensureVaultDb(
  vaultId: string,
  token: number,
  recovered = false,
): Promise<Database | null> {
  if (opened && currentVaultId === vaultId && opened.db.isOpen()) return opened.db

  if (opened) closeOpenedDb(opened)

  // The cache is derived from the vault: a damaged one is discarded and rebuilt
  // once. Anything else (a lock held by another tab, a full disk) is not damage.
  const rebuild = async (err: unknown): Promise<Database | null> => {
    if (token !== indexToken) return null
    if (recovered || !isCorruptDbError(err)) throw err
    await discardVaultDbFiles(vaultId)
    return ensureVaultDb(vaultId, token, true)
  }

  let next: OpenedDb
  try {
    next = await openVaultDbWithRetry(vaultId)
  } catch (err) {
    return rebuild(err)
  }
  if (token !== indexToken) {
    if (token <= purgeCutoffToken) {
      await purgeAllVaultDbs(next)
    } else {
      closeOpenedDb(next)
    }
    return null
  }

  try {
    ensureSchemaVersion(next.db)
    assertCacheReadable(next.db)
  } catch (err) {
    closeOpenedDb(next)
    return rebuild(err)
  }

  if (token !== indexToken) {
    if (token <= purgeCutoffToken) {
      await purgeAllVaultDbs(next)
    } else {
      closeOpenedDb(next)
    }
    return null
  }

  opened = next
  currentVaultId = vaultId
  paused = false
  return next.db
}

async function openVaultDbWithRetry(vaultId: string): Promise<OpenedDb> {
  let lastError: unknown = null
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await openVaultDb(vaultId)
    } catch (err) {
      lastError = err
    }
  }
  const detail = lastError instanceof Error ? lastError.message : String(lastError)
  throw new Error(
    `Unable to open the metadata SQLite database. Another Opal tab may still hold the OPFS lock. ${detail}`,
    { cause: lastError },
  )
}

function loadNoteKeys(db: Database): Map<string, NoteKey> {
  const rows = db.selectObjects('SELECT path, mtime, size FROM notes') as Row[]
  const out = new Map<string, NoteKey>()
  for (const row of rows) {
    const path = stringValue(row.path)
    if (!path) continue
    out.set(path, { path, mtime: numberValue(row.mtime), size: numberValue(row.size) })
  }
  return out
}

function updateNote(
  db: Database,
  path: string,
  content: string,
  stat: RequestOf<'update'>['stat'],
): boolean {
  const [previous] = db.selectObjects('SELECT mtime, size FROM notes WHERE path = ?', [path])
  const contentSize = new Blob([content]).size
  if (!isIndexableNoteSize(contentSize) || (stat && !isIndexableNoteSize(stat.size))) {
    if (!previous) return false
    deleteNotePaths(db, [path])
    return true
  }
  if (
    stat &&
    previous?.mtime === stat.mtimeMs &&
    previous.size === stat.size &&
    db.selectValue('SELECT content = ? FROM notes WHERE path = ?', [content, path]) === 1
  )
    return false

  const meta = parseMarkdown(path, content)
  const note: ParsedNote = {
    path,
    mtime: stat?.mtimeMs ?? Date.now(),
    size: stat?.size ?? contentSize,
    content,
    meta,
    tasks: meta.tasks,
  }
  applyParsedNotes(db, [note])
  if (!previous && cachedResolveIndex?.db === db) addResolvePath(cachedResolveIndex.index, path)
  return true
}

function applyParsedNotes(db: Database, notes: ParsedNote[]): void {
  if (notes.length === 0) return

  const previous = storedContents(
    db,
    notes.map((note) => note.path),
  )
  const stmts = makeWriteStatements(db)
  try {
    runTransaction(db, () => {
      for (const note of notes) refreshNote(stmts, note)
    })
  } finally {
    finalizeWriteStatements(stmts)
  }
  if (wordModel) {
    for (const content of previous) wordModel.remove(content)
    for (const note of notes) wordModel.add(note.content)
  }
}

function deleteNotePaths(db: Database, paths: string[]): void {
  if (paths.length === 0) return
  const previous = storedContents(db, paths)
  const stmts = makeDeleteStatements(db)
  try {
    runTransaction(db, () => {
      for (const path of paths) {
        stmts.deleteLinks.bind([path]).stepReset()
        stmts.deleteTags.bind([path]).stepReset()
        stmts.deleteTasks.bind([path]).stepReset()
        stmts.deleteNote.bind([path]).stepReset()
      }
    })
  } finally {
    stmts.deleteLinks.finalize()
    stmts.deleteTags.finalize()
    stmts.deleteTasks.finalize()
    stmts.deleteNote.finalize()
  }
  if (wordModel) for (const content of previous) wordModel.remove(content)
  invalidateResolveIndex()
}

// Current text of the given notes, read only while a word model needs it.
function storedContents(db: Database, paths: string[]): string[] {
  if (!wordModel) return []
  const contents: string[] = []
  const stmt = db.prepare('SELECT content FROM notes WHERE path = ?')
  try {
    for (const path of paths) {
      stmt.bind([path])
      if (stmt.step()) contents.push(stmt.getString(0) ?? '')
      stmt.reset()
    }
  } finally {
    stmt.finalize()
  }
  return contents
}

function wordModelFor(db: Database): NgramModel {
  if (wordModel) return wordModel
  const model = new NgramModel()
  const stmt = db.prepare('SELECT content FROM notes')
  try {
    while (stmt.step()) model.add(stmt.getString(0) ?? '')
  } finally {
    stmt.finalize()
  }
  wordModel = model
  return model
}

function makeDeleteStatements(db: Database): DeleteStatements {
  const deleteLinks = db.prepare('DELETE FROM links WHERE src = ?')
  const deleteTags = db.prepare('DELETE FROM tags WHERE path = ?')
  const deleteTasks = db.prepare('DELETE FROM tasks WHERE path = ?')
  const deleteNote = db.prepare('DELETE FROM notes WHERE path = ?')
  return { deleteLinks, deleteTags, deleteTasks, deleteNote }
}

function renameInDb(db: Database, from: string, to: string): void {
  const prefix = `${from}/`
  // SQLite counts characters, JavaScript counts UTF-16 units: let SQLite measure the prefix.
  const rows = db.selectObjects(
    'SELECT path FROM notes WHERE path = ? OR substr(path, 1, length(?)) = ? ORDER BY length(path) DESC',
    [from, prefix, prefix] as BindingSpec,
  )
  if (!rows.length) return

  const renameNote = db.prepare(
    'UPDATE notes SET path = ?, title = CASE WHEN title_from_path THEN ? ELSE title END WHERE path = ?',
  )
  const related = [
    db.prepare('UPDATE links SET src = ? WHERE src = ?'),
    db.prepare('UPDATE tags SET path = ? WHERE path = ?'),
    db.prepare('UPDATE tasks SET path = ? WHERE path = ?'),
  ]
  const removed: string[] = []
  try {
    runTransaction(db, () => {
      for (const row of rows) {
        const oldPath = stringValue(row.path)
        const newPath = to + oldPath.slice(from.length)
        if (extOf(newPath) !== 'md') {
          removed.push(oldPath)
          continue
        }
        renameNote.bind([newPath, basenameOf(nameOf(newPath)), oldPath]).stepReset()
        for (const stmt of related) stmt.bind([newPath, oldPath]).stepReset()
      }
    })
  } finally {
    renameNote.finalize()
    for (const stmt of related) stmt.finalize()
  }
  deleteNotePaths(db, removed)
  invalidateResolveIndex()
}

function runTransaction(db: Database, write: () => void): void {
  db.exec('BEGIN')
  let committed = false
  try {
    write()
    db.exec('COMMIT')
    committed = true
  } finally {
    if (!committed) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // If COMMIT failed after SQLite already closed the transaction, nothing remains to roll back.
      }
    }
  }
}

function search(db: Database, query: string, limit: number): SearchHit[] {
  if (!db.isOpen()) return []

  const match = ftsMatchQuery(query)
  if (!match) return []

  const cappedLimit = Math.max(0, Math.floor(limit))
  if (cappedLimit === 0) return []

  const lineTerms = ftsQueryTerms(query).slice(0, SEARCH_LINE_TERM_LIMIT)
  const lineTermBindings = lineTerms.flatMap((term) => [term, term])
  // Rank in FTS first. Joining the notes table before LIMIT pages in
  // every matching document, even for a small window of prefix results.
  const rows = db.selectObjects(
    `SELECT path, title, rank, title_excerpt, content_excerpt,
            CASE
              WHEN content_at > 0 THEN
                length(substr(content, 1, content_at)) -
                length(replace(substr(content, 1, content_at), char(10), ''))
              ELSE 0
            END AS line
       FROM (
         SELECT n.path AS path,
                n.title AS title,
                n.content AS content,
                hits.score AS rank, hits.title_excerpt, hits.content_excerpt,
                ${contentMatchPositionSql(lineTerms.length)} AS content_at
           FROM (
             SELECT rowid AS id, bm25(notes_fts) AS score,
                    highlight(notes_fts, 0, ?, ?) AS title_excerpt,
                    snippet(notes_fts, 1, ?, ?, '…', ?) AS content_excerpt
               FROM notes_fts
              WHERE notes_fts MATCH ?
              ORDER BY score, rowid
              LIMIT ?
           ) hits CROSS JOIN notes n ON n.id = hits.id
          ORDER BY hits.score, hits.id
       )`,
    [
      ...lineTermBindings,
      SEARCH_MARK_START,
      SEARCH_MARK_END,
      SEARCH_MARK_START,
      SEARCH_MARK_END,
      SEARCH_SNIPPET_TOKENS,
      match,
      cappedLimit,
    ] as BindingSpec,
  ) as Row[]
  return rows.map(searchHitFromRow)
}

function contentMatchPositionSql(termCount: number): string {
  if (termCount === 0) return '0'
  return `CASE ${Array.from(
    { length: termCount },
    () => 'WHEN instr(lower(n.content), ?) > 0 THEN instr(lower(n.content), ?)',
  ).join(' ')} ELSE 0 END`
}

function searchHitFromRow(row: Row): SearchHit {
  const path = stringValue(row.path)
  const title = stringValue(row.title) || nameOf(path)
  let score = -numberValue(row.rank)
  if (!Number.isFinite(score)) score = 0

  const titleHit = markedExcerpt(stringValue(row.title_excerpt))
  if (titleHit.ranges.length > 0) {
    return {
      path,
      title,
      excerpt: titleHit.excerpt || title,
      ranges: titleHit.ranges,
      score,
      line: 0,
    }
  }

  const contentHit = markedExcerpt(stringValue(row.content_excerpt))
  if (contentHit.excerpt) {
    return {
      path,
      title,
      excerpt: contentHit.excerpt,
      ranges: contentHit.ranges,
      score,
      line: Math.max(0, Math.floor(numberValue(row.line))),
    }
  }

  return { path, title, excerpt: title, ranges: [], score, line: 0 }
}

function markedExcerpt(marked: string): HighlightedExcerpt {
  let excerpt = ''
  let activeStart: number | null = null
  const ranges: [number, number][] = []

  for (let i = 0; i < marked.length; i++) {
    const ch = marked.charAt(i)
    if (ch === SEARCH_MARK_START) {
      if (activeStart === null) activeStart = excerpt.length
      continue
    }
    if (ch === SEARCH_MARK_END) {
      if (activeStart !== null && activeStart < excerpt.length) {
        ranges.push([activeStart, excerpt.length])
      }
      activeStart = null
      continue
    }
    excerpt += ch
  }

  return limitHighlightedExcerpt({ excerpt, ranges })
}

function limitHighlightedExcerpt(hit: HighlightedExcerpt): HighlightedExcerpt {
  if (hit.excerpt.length <= SEARCH_EXCERPT_MAX) return hit

  const focus = hit.ranges[0]?.[0] ?? 0
  const from = Math.max(0, focus - 60)
  const to = Math.min(hit.excerpt.length, from + SEARCH_EXCERPT_MAX)
  const prefix = from > 0 ? '…' : ''
  const suffix = to < hit.excerpt.length ? '…' : ''
  const ranges: [number, number][] = []
  for (const [start, end] of hit.ranges) {
    const clippedStart = Math.max(start, from)
    const clippedEnd = Math.min(end, to)
    if (clippedStart < clippedEnd) {
      ranges.push([prefix.length + clippedStart - from, prefix.length + clippedEnd - from])
    }
  }
  return { excerpt: prefix + hit.excerpt.slice(from, to) + suffix, ranges }
}

function resolveIndexForDb(db: Database): ResolveIndex {
  if (cachedResolveIndex?.db === db) return cachedResolveIndex.index
  const index = buildResolveIndex(notePaths(db))
  cachedResolveIndex = { db, index }
  return index
}

function invalidateResolveIndex(): void {
  cachedResolveIndex = null
}

function backlinks(db: Database, target: string): Backlink[] {
  if (!db.isOpen()) return []

  // Every link that resolves to this note shares its basename, so fetch just the
  // links whose name_key matches — not every link in the vault — then confirm each
  // with resolveLink (exact vs relative vs shortest-basename precedence).
  const nameKey = keyOf(nameOf(target))
  const rows = db.selectObjects(
    `SELECT l.src, l.target, l.line, n.title
       FROM links l JOIN notes n ON n.path = l.src
       WHERE l.name_key = ?
       ORDER BY n.id, l.rowid`,
    [nameKey] as BindingSpec,
  ) as Row[]
  if (!rows.length) return []
  const index = resolveIndexForDb(db)
  const out = new Map<string, Backlink>()
  for (const row of rows) {
    const from = stringValue(row.src)
    if (from === target) continue
    if (resolveLink(stringValue(row.target), index, from) !== target) continue
    let backlink = out.get(from)
    if (!backlink) {
      backlink = { from, title: stringValue(row.title), contexts: [] }
      out.set(from, backlink)
    }
    backlink.contexts.push({ line: numberValue(row.line), text: '' })
  }
  if (out.size === 0) return []

  // Fetch content only for the matched source notes, then fill in line context.
  const froms = [...out.keys()]
  const contentRows = db.selectObjects(
    `SELECT path, content FROM notes WHERE path IN (${froms.map(() => '?').join(',')})`,
    froms,
  ) as Row[]
  const contentByPath = new Map<string, string>()
  for (const row of contentRows) contentByPath.set(stringValue(row.path), stringValue(row.content))
  for (const backlink of out.values()) {
    const content = contentByPath.get(backlink.from) ?? ''
    for (const ctx of backlink.contexts) ctx.text = lineText(content, ctx.line)
  }
  return [...out.values()].sort((a, b) => a.title.localeCompare(b.title))
}

function tagCounts(db: Database): TagCount[] {
  if (!db.isOpen()) return []

  const rows = db.selectObjects('SELECT tag, count(*) AS count FROM tags GROUP BY tag') as Row[]
  const counts = rows.map((row) => ({ tag: stringValue(row.tag), count: numberValue(row.count) }))
  return counts.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
}

function emptyGraph(): GraphData {
  return {
    nodes: [],
    edges: [],
    budget: {
      sourceNodes: 0,
      sourceEdges: 0,
      ...GRAPH_BUDGET,
      sampled: false,
    },
  }
}

function graph(db: Database, mode: GraphMode): GraphData {
  if (!db.isOpen()) return emptyGraph()

  const notes = noteTitles(db)
  const rows = db.selectObjects('SELECT src, target FROM links ORDER BY rowid') as Row[]
  return selectGraph(
    notes,
    rows.map((row) => ({
      source: stringValue(row.src),
      target: stringValue(row.target),
    })),
    mode,
  )
}

// Bound each synchronous SQLite read. Finish all statements before handing the
// worker back to interactive requests: a message can write, pause or close SQLite.
const SCAN_SIZE = 256
// Planner reads and language-model warmup can otherwise keep the first
// visible query queued behind a full vault of task text and note bodies.
let fieldRead: Promise<VaultRows | undefined> | undefined
type NoteRange = [number, number]

async function scanNotes<T>(
  db: Database,
  create: () => T,
  read: (result: T, range: NoteRange) => void,
  background = true,
  denseCount?: number,
): Promise<T | undefined> {
  const token = indexToken
  const revision = indexRevision
  let result = create()
  // Planner and word-model scans run concurrently. Bound both the time
  // slice and its smallest unit so one cold batch cannot monopolize input.
  const batchSize = background ? 64 : SCAN_SIZE
  const sliceMs = background ? 4 : 8
  let first = 1
  let deadline = performance.now() + sliceMs
  const channel = new MessageChannel()
  try {
    for (;;) {
      // The integer primary key is assigned by SQLite and can have holes after deletion.
      const last =
        denseCount === undefined
          ? db.selectValue('SELECT id FROM notes WHERE id >= ? ORDER BY id LIMIT 1 OFFSET ?', [
              first,
              batchSize - 1,
            ])
          : first + batchSize - 1 <= denseCount
            ? first + batchSize - 1
            : undefined
      const end = typeof last === 'number' ? last : Number.MAX_SAFE_INTEGER
      read(result, [first, end])
      if (end === Number.MAX_SAFE_INTEGER) return result
      first = end + 1
      if (performance.now() < deadline) continue
      const turn = Promise.withResolvers<void>()
      channel.port1.onmessage = () => turn.resolve()
      channel.port2.postMessage(null)
      await turn.promise
      if (fieldRead && background) await fieldRead.catch(() => undefined)
      if (token !== indexToken || !db.isOpen()) return undefined
      if (revision !== indexRevision) {
        // Never combine two revisions. Under sustained writes complete a fresh
        // snapshot in one turn instead of repeatedly discarding partial scans.
        result = create()
        read(result, [1, Number.MAX_SAFE_INTEGER])
        return result
      }
      deadline = performance.now() + sliceMs
    }
  } finally {
    channel.port1.close()
    channel.port2.close()
  }
}

interface VaultRows {
  notes: DvPage[]
  tasks: TaskItem[]
  sources: string[][]
  revision: number
}

let pageRead:
  { token: number; revision: number; result: Promise<VaultRows | undefined> } | undefined

function readRows(
  db: Database,
  mode: PageRequest['type'] | 'tasks',
): Promise<VaultRows | undefined> {
  // Planner and Dataview often arrive together. A page scan already decodes
  // every task in note/line order, before Dataview sorts its pages by name.
  if (
    mode !== 'field-pages' &&
    pageRead?.token === indexToken &&
    pageRead.revision === indexRevision
  )
    return pageRead.result
  const projection = mode === 'field-pages' ? initialFields : undefined
  if (projection) initialFields = undefined
  const revision = indexRevision
  const result = scanNotes<VaultRows>(
    db,
    () => ({ notes: [], tasks: [], sources: [], revision: indexRevision }),
    (rows, range) => {
      if (projection && revision === indexRevision) {
        readInitialFields(projection, rows, range)
        return
      }
      const byPath =
        mode === 'tasks' ? undefined : readPages(db, rows, range, mode === 'field-pages')
      if (mode !== 'field-pages') readTasks(db, rows.tasks, range, byPath)
    },
    mode === 'tasks',
    projection?.length,
  )
  if (mode === 'tasks') return result
  const sorted = result.then((rows) => {
    if (rows) {
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
      rows.notes.sort((a, b) => collator.compare(a.path, b.path))
    }
    return rows
  })
  if (mode === 'field-pages') {
    fieldRead = sorted
    return sorted.finally(() => {
      if (fieldRead === sorted) fieldRead = undefined
    })
  }
  pageRead = { token: indexToken, revision: indexRevision, result: sorted }
  return sorted.finally(() => {
    if (pageRead?.result === sorted) pageRead = undefined
  })
}

function readInitialFields(projection: string[], rows: VaultRows, [first, last]: NoteRange): void {
  const end = Math.min(last, projection.length)
  for (let i = first - 1; i < end; i++) {
    const { path, mtime, size, fields, tags, inline, frontmatter, csvSources } = JSON.parse(
      projection[i],
    ) as Pick<ParsedNote, 'path' | 'mtime' | 'size'> &
      Pick<FileMeta, 'fields' | 'tags' | 'inline' | 'frontmatter' | 'csvSources'>
    const page = dataviewPage(path, fields, tags, [])
    page.ctime = page.mtime = mtime
    page.size = size
    page.frontmatter = frontmatter ?? undefined
    page.inline = inline
    rows.notes.push(page)
    addCsvSources(rows, csvSources, path)
  }
}

function addCsvSources(rows: VaultRows, sources: string[], path: string): void {
  for (const source of sources) {
    const paths = localCsvPaths(source, path)
    if (paths.length) rows.sources.push(paths)
  }
}

function readPages(
  db: Database,
  rows: VaultRows,
  range: NoteRange,
  fieldsOnly: boolean,
): Map<string, DvPage> {
  const byPath = new Map<string, DvPage>()
  const sql = fieldsOnly
    ? `SELECT path, fields, frontmatter, ctime, mtime, size, csv_sources,
              CASE WHEN json_valid(dv_meta) THEN json_extract(dv_meta, '$.inline') END AS inline
         FROM notes WHERE id BETWEEN ? AND ? ORDER BY id`
    : 'SELECT path, fields, frontmatter, ctime, mtime, size, csv_sources, dv_meta FROM notes WHERE id BETWEEN ? AND ? ORDER BY id'
  for (const row of db.selectObjects(sql, range)) {
    const path = stringValue(row.path)
    const page = dataviewPage(path, jsonObject(row.fields), [], [])
    page.ctime = numberValue(row.ctime)
    page.mtime = numberValue(row.mtime)
    page.size = numberValue(row.size)
    page.frontmatter = row.frontmatter === null ? undefined : jsonObject(row.frontmatter)
    if (fieldsOnly) {
      if (row.inline !== null) page.inline = jsonObject(row.inline) as DvPage['inline']
    } else {
      const metadata = jsonObject(row.dv_meta)
      page.outlinks = metadata.outlinks as DvPage['outlinks']
      page.lists = metadata.lists as DvPage['lists']
      page.inline = metadata.inline as DvPage['inline']
    }
    if (row.csv_sources !== null) addCsvSources(rows, jsonStringArray(row.csv_sources), path)
    byPath.set(path, page)
    rows.notes.push(page)
  }
  // Drive both joins from the bounded notes range, never scan the child table per batch.
  for (const row of db.selectObjects(
    `SELECT t.path, t.tag FROM notes n CROSS JOIN tags t ON t.path = n.path
     WHERE n.id BETWEEN ? AND ? ORDER BY n.id, t.rowid`,
    range,
  )) {
    byPath.get(stringValue(row.path))!.tags.push(stringValue(row.tag))
  }
  return byPath
}

function notePaths(db: Database): string[] {
  // The unary + lets SQLite sort the narrow covering path index in ID
  // order rather than paging every note body back in for a single backlink.
  const rows = db.selectObjects('SELECT path FROM notes ORDER BY +id') as Row[]
  const paths: string[] = []
  for (const row of rows) paths.push(stringValue(row.path))
  return paths
}

function noteTitles(db: Database): { path: string; title: string }[] {
  const rows = db.selectObjects('SELECT path, title FROM notes ORDER BY id') as Row[]
  const notes: { path: string; title: string }[] = []
  for (const row of rows) notes.push({ path: stringValue(row.path), title: stringValue(row.title) })
  return notes
}

function readTasks(
  db: Database,
  tasks: TaskItem[],
  range: NoteRange,
  pages?: Map<string, DvPage>,
): void {
  // Decode one string per task instead of crossing the WASM boundary for
  // each of 26 columns. Keep nullable and JSON-encoded columns as stored.
  const rows = db.selectValues(
    `SELECT json_object(
        'path', t.path, 'line', t.line, 'checked', t.checked, 'status', t.status,
        'text', t.text, 'raw', t.raw, 'due', t.due, 'done', t.done,
        'scheduled', t.scheduled, 'start', t.start, 'created', t.created,
        'recurring', t.recurring, 'priority', t.priority, 'tags', t.tags,
        'marker', t.marker, 'cancelled', t.cancelled, 'reminder', t.reminder,
        'task_id', t.task_id, 'depends_on', t.depends_on, 'on_completion', t.on_completion,
        'heading', t.heading, 'block_link', t.block_link, 'source', t.source,
        'parent_line', t.parent_line, 'is_sub_item', t.is_sub_item, 'bullets', t.bullets
      )
     FROM notes n CROSS JOIN tasks t ON t.path = n.path
     WHERE n.id BETWEEN ? AND ? ORDER BY n.id, t.line, t.rowid`,
    range,
  )
  for (const row of rows) {
    const task = taskFromRow(JSON.parse(String(row)) as Row)
    tasks.push(task)
    pages?.get(task.path)!.tasks.push(task)
  }
}

function taskFromRow(row: Row): TaskItem {
  const task: TaskItem = {
    path: stringValue(row.path),
    line: numberValue(row.line),
    checked: numberValue(row.checked) !== 0,
    status: stringValue(row.status) as TaskStatus,
    text: stringValue(row.text),
    raw: stringValue(row.raw),
    priority: stringValue(row.priority) as TaskPriority,
    tags: jsonStringArray(row.tags),
  }
  const due = nullableString(row.due)
  const done = nullableString(row.done)
  const scheduled = nullableString(row.scheduled)
  const start = nullableString(row.start)
  const created = nullableString(row.created)
  const recurring = nullableString(row.recurring)
  if (due !== undefined) task.due = due
  if (done !== undefined) task.done = done
  if (scheduled !== undefined) task.scheduled = scheduled
  if (start !== undefined) task.start = start
  if (created !== undefined) task.created = created
  if (recurring !== undefined) task.recurring = recurring
  const marker = nullableString(row.marker)
  const cancelled = nullableString(row.cancelled)
  const reminder = nullableString(row.reminder)
  const id = nullableString(row.task_id)
  const heading = nullableString(row.heading)
  const blockLink = nullableString(row.block_link)
  const source = nullableString(row.source)
  if (marker !== undefined) task.marker = marker
  if (cancelled !== undefined) task.cancelled = cancelled
  if (reminder !== undefined) task.reminder = reminder
  if (id !== undefined) task.id = id
  if (heading !== undefined) task.heading = heading
  if (blockLink !== undefined) task.blockLink = blockLink
  if (source !== undefined) task.source = source
  if (typeof row.parent_line === 'number') task.parent = row.parent_line
  if (row.is_sub_item !== null) task.isSubItem = numberValue(row.is_sub_item) !== 0
  if (typeof row.bullets === 'string') {
    try {
      const bullets: unknown = JSON.parse(row.bullets)
      if (Array.isArray(bullets)) task.bullets = bullets
    } catch {
      // Ignore damaged derived metadata until the note is reindexed.
    }
  }
  if (row.depends_on !== null) task.dependsOn = jsonStringArray(row.depends_on)
  if (row.on_completion === 'keep' || row.on_completion === 'delete')
    task.onCompletion = row.on_completion
  return task
}

function lineText(content: string, line: number): string {
  const lines = content.split('\n')
  const text = lines[line]
  if (text === undefined) return ''
  return text.trim()
}

function jsonObject(value: unknown): Record<string, unknown> {
  const raw = stringValue(value)
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  } catch {
    // Corrupt derived metadata is treated as empty; the next update/init rewrites it.
  }
  return {}
}

function jsonStringArray(value: unknown): string[] {
  const raw = stringValue(value)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (Array.isArray(parsed))
      return parsed.filter((item): item is string => typeof item === 'string')
  } catch {
    // Corrupt derived metadata is treated as empty; the next update/init rewrites it.
  }
  return []
}

function numberValue(value: unknown): number {
  if (typeof value === 'number') return value
  if (typeof value === 'bigint') return Number(value)
  if (typeof value === 'string') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function stringValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === null || value === undefined) return ''
  return String(value)
}

function nullableString(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  return undefined
}

function respond(id: number, result: unknown, shared?: number[]): void {
  const message: WorkerResponse = {
    type: 'response',
    id,
    ok: true,
    result,
    ...(shared?.length && { shared }),
  }
  ctx.postMessage(message)
}
function respondError(id: number, error: WorkerResponseError): void {
  const message: WorkerResponse = { type: 'response', id, ok: false, error }
  ctx.postMessage(message)
}
function emitChanged(): void {
  initialFields = undefined
  indexRevision++
  const message = { type: 'changed' }
  ctx.postMessage(message)
}
function postProgress(progress: IndexProgress): void {
  const message = { type: 'progress', progress }
  ctx.postMessage(message)
}
