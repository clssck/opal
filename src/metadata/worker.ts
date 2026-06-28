import type { BindingSpec, Database, PreparedStatement } from '@sqlite.org/sqlite-wasm'
import type { DvPage } from '../dataview/types'
import { parseTasks } from '../tasks'
import { basenameOf, extOf, nameOf, parentPath, walkFiles } from '../vault/walk'
import { parseMarkdown } from './parse'
import type { WorkerRequest } from './protocol'
import { buildResolveIndex, keyOf, resolveLink, targetNameKey, type ResolveIndex } from './resolve'
import {
  closeOpenedDb,
  type OpenedDb,
  openVaultDb,
  purgeAllVaultDbs,
  reopenVaultDb,
} from './sqlite/db'
import { ftsMatchQuery, ftsQueryTerms } from './sqlite/fts'
import { SCHEMA_SQL, SCHEMA_VERSION } from './sqlite/schema'
import type {
  Backlink,
  FileMeta,
  GraphData,
  GraphEdge,
  IndexProgress,
  LinkRef,
  SearchHit,
  TagCount,
  TaskItem,
  TaskPriority,
  TaskStatus,
} from './types'

// `self` is DOM-typed because tsconfig pulls in both DOM and WebWorker libs;
// narrow it to the worker scope so postMessage has the single-arg signature.
const ctx = self as unknown as DedicatedWorkerGlobalScope

// Bumped on each init; an in-flight index aborts when it sees a newer token.
let indexToken = 0
let purgeCutoffToken = 0
let currentVaultId = ''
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

const STAT_CHUNK = 16
const READ_CHUNK = 12
const WRITE_BATCH = 500
const MAX_NODES = 800
const MAX_EDGES = 2500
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

interface ParsedNote {
  path: string
  mtime: number
  size: number
  content: string
  meta: FileMeta
  tasks: TaskItem[]
}

interface WriteStatements {
  upsertNote: PreparedStatement
  deleteLinks: PreparedStatement
  deleteTags: PreparedStatement
  deleteTasks: PreparedStatement
  insertLink: PreparedStatement
  insertTag: PreparedStatement
  insertTask: PreparedStatement
}

interface DeleteStatements {
  deleteLinks: PreparedStatement
  deleteTags: PreparedStatement
  deleteTasks: PreparedStatement
  deleteNote: PreparedStatement
}

interface RenameStatements extends WriteStatements {
  updateNotePath: PreparedStatement
}

interface CachedResolveIndex {
  db: Database
  index: ResolveIndex
}

interface HighlightedExcerpt {
  excerpt: string
  ranges: [number, number][]
}

let cachedResolveIndex: CachedResolveIndex | null = null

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
} satisfies { [K in RequestType]: RequestHandler<K> }

async function handle(req: WorkerRequest): Promise<void> {
  try {
    await requestHandlers[req.type](req as never)
  } catch (err) {
    respondError(req.id, err instanceof Error ? err.message : String(err))
  }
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
  await mutateDb(req.id, (db) => updateNote(db, req.path, req.content))
}

async function handleRemove(req: RequestOf<'remove'>): Promise<void> {
  await mutateDb(req.id, (db) => deleteNotePaths(db, [req.path]))
}

async function handleRename(req: RequestOf<'rename'>): Promise<void> {
  await mutateDb(req.id, (db) => renameInDb(db, req.from, req.to))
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
  await respondFromDb(req.id, { nodes: [], edges: [] }, graph)
}

async function handleTasks(req: RequestOf<'tasks'>): Promise<void> {
  await respondFromDb(req.id, [], taskItems)
}

async function handlePages(req: RequestOf<'pages'>): Promise<void> {
  await respondFromDb(req.id, [], pages)
}

async function mutateDb(id: number, write: (db: Database) => void): Promise<void> {
  const db = await dbReady
  if (db) {
    write(db)
    emitChanged()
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
  invalidateResolveIndex()
  dbReady = Promise.resolve(null)
  paused = false
  await purgeAllVaultDbs(staleOpened)
  postProgress({ indexed: 0, total: 0, done: true })
  emitChanged()
}

async function pauseDb(): Promise<void> {
  if (paused) return
  indexToken++
  if (opened) {
    if (opened.db.isOpen()) opened.db.close()
    opened.pool.pauseVfs()
  }
  dbReady = Promise.resolve(null)
  invalidateResolveIndex()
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
  root: FileSystemDirectoryHandle,
  vaultId: string,
  onReady: (db: Database) => void,
): Promise<void> {
  const token = ++indexToken
  const db = await openReindexDb(vaultId, token)
  if (!db || token !== indexToken) return
  onReady(db)

  const entries = await collectMarkdownEntries(root)
  if (token !== indexToken) return

  const total = entries.length
  postProgress({ indexed: 0, total, done: total === 0 })

  const walkedFiles = await statMarkdownEntries(entries, token)
  if (!walkedFiles || token !== indexToken) return

  const plan = planReindex(walkedFiles, loadNoteKeys(db), total)
  if (token !== indexToken) return
  deleteNotePaths(db, plan.evict)

  const indexed = await parseAndApplyChangedNotes(db, plan, total, token)
  if (indexed === null || token !== indexToken) return

  postProgress({ indexed, total, done: true })
  respond(id, { count: indexed })
  emitChanged()
}

async function openReindexDb(vaultId: string, token: number): Promise<Database | null> {
  try {
    return await ensureVaultDb(vaultId, token)
  } catch (err) {
    if (token !== indexToken) return null
    throw err
  }
}

async function collectMarkdownEntries(root: FileSystemDirectoryHandle): Promise<FileEntry[]> {
  const entries: FileEntry[] = []
  for await (const f of walkFiles(root)) {
    if (extOf(f.path) === 'md') entries.push({ path: f.path, handle: f.handle })
  }
  return entries
}

async function statMarkdownEntries(
  entries: FileEntry[],
  token: number,
): Promise<WalkedFile[] | null> {
  const walkedFiles: WalkedFile[] = []
  for (let i = 0; i < entries.length; i += STAT_CHUNK) {
    const stats = await Promise.all(entries.slice(i, i + STAT_CHUNK).map(statMarkdownEntry))
    for (const stat of stats) if (stat) walkedFiles.push(stat)
    if (token !== indexToken) return null
  }
  return walkedFiles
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
}

function planReindex(
  walkedFiles: WalkedFile[],
  existing: Map<string, NoteKey>,
  total: number,
): ReindexPlan {
  const walkedPaths = new Set(walkedFiles.map((entry) => entry.path))
  const toRead: WalkedFile[] = []
  const newPaths = new Set<string>()
  let indexed = total - walkedFiles.length

  for (const entry of walkedFiles) {
    const prev = existing.get(entry.path)
    if (prev && prev.mtime === entry.mtime && prev.size === entry.size) {
      indexed = advanceReindexProgress(indexed, total)
      continue
    }
    toRead.push(entry)
    if (!prev) newPaths.add(entry.path)
  }

  const evict = [...existing.keys()].filter((path) => !walkedPaths.has(path))
  return { toRead, evict, newPaths, indexed }
}

function advanceReindexProgress(indexed: number, total: number): number {
  const next = indexed + 1
  if (next % 64 === 0 && next < total) postProgress({ indexed: next, total, done: false })
  return next
}

async function parseAndApplyChangedNotes(
  db: Database,
  plan: ReindexPlan,
  total: number,
  token: number,
): Promise<number | null> {
  const pending: ParsedNote[] = []
  let indexed = plan.indexed

  for (let i = 0; i < plan.toRead.length; i += READ_CHUNK) {
    const parsed = await Promise.all(plan.toRead.slice(i, i + READ_CHUNK).map(parseWalkedFile))
    if (token !== indexToken) return null
    for (const note of parsed) {
      if (note) pending.push(note)
      indexed = advanceReindexProgress(indexed, total)
    }
    if (pending.length >= WRITE_BATCH) flushParsedNotes(db, pending, plan.newPaths)
    if (token !== indexToken) return null
  }

  flushParsedNotes(db, pending, plan.newPaths)
  return indexed
}

async function parseWalkedFile(entry: WalkedFile): Promise<ParsedNote | null> {
  try {
    const text = await entry.file.text()
    const meta = parseMarkdown(entry.path, text)
    const tasks = parseTasks(entry.path, text)
    return {
      path: entry.path,
      mtime: entry.mtime,
      size: entry.size,
      content: text,
      meta,
      tasks,
    }
  } catch {
    return null
  }
}

function flushParsedNotes(db: Database, pending: ParsedNote[], newPaths: Set<string>): void {
  if (pending.length === 0) return
  applyParsedNotes(
    db,
    pending,
    pending.some((note) => newPaths.has(note.path)),
  )
  pending.length = 0
}

async function ensureVaultDb(vaultId: string, token: number): Promise<Database | null> {
  if (opened && currentVaultId === vaultId && opened.db.isOpen()) return opened.db

  if (opened) closeOpenedDb(opened)

  const next = await openVaultDbWithRetry(vaultId)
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
  ensureSchemaVersion(opened.db)
  return opened.db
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
  )
}

function ensureSchemaVersion(db: Database): void {
  let version = ''
  try {
    const raw = db.selectValue("SELECT value FROM meta_kv WHERE key = 'schema_version'")
    if (raw !== undefined && raw !== null) version = String(raw)
  } catch {
    version = ''
  }

  if (version === String(SCHEMA_VERSION)) return

  db.exec(`
    DROP TRIGGER IF EXISTS notes_ai;
    DROP TRIGGER IF EXISTS notes_ad;
    DROP TRIGGER IF EXISTS notes_au;
    DROP TABLE IF EXISTS links;
    DROP TABLE IF EXISTS tags;
    DROP TABLE IF EXISTS tasks;
    DROP TABLE IF EXISTS notes_fts;
    DROP TABLE IF EXISTS notes;
    DROP TABLE IF EXISTS meta_kv;
  `)
  db.exec(SCHEMA_SQL)
  db.prepare('INSERT INTO meta_kv(key, value) VALUES (?, ?)')
    .bind(['schema_version', String(SCHEMA_VERSION)])
    .stepFinalize()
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

function updateNote(db: Database, path: string, content: string): void {
  const note: ParsedNote = {
    path,
    mtime: Date.now(),
    size: content.length,
    content,
    meta: parseMarkdown(path, content),
    tasks: parseTasks(path, content),
  }
  const insertsNewPath =
    (
      db.selectObjects('SELECT 1 AS ok FROM notes WHERE path = ? LIMIT 1', [
        path,
      ] as BindingSpec) as Row[]
    ).length === 0
  applyParsedNotes(db, [note], insertsNewPath)
}

function applyParsedNotes(db: Database, notes: ParsedNote[], noteSetChanged = false): void {
  if (notes.length === 0) return

  const stmts = makeWriteStatements(db)
  try {
    runTransaction(db, () => {
      for (const note of notes) refreshNote(stmts, note)
    })
  } finally {
    finalizeWriteStatements(stmts)
  }
  if (noteSetChanged) invalidateResolveIndex()
}

function makeWriteStatements(db: Database): WriteStatements {
  const upsertNote = db.prepare(`
    INSERT INTO notes(path, mtime, size, title, content, frontmatter, fields)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET
      mtime = excluded.mtime,
      size = excluded.size,
      title = excluded.title,
      content = excluded.content,
      frontmatter = excluded.frontmatter,
      fields = excluded.fields
  `)
  const deleteLinks = db.prepare('DELETE FROM links WHERE src = ?')
  const deleteTags = db.prepare('DELETE FROM tags WHERE path = ?')
  const deleteTasks = db.prepare('DELETE FROM tasks WHERE path = ?')
  const insertLink = db.prepare(
    'INSERT INTO links(src, target, name_key, display, embed, line) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insertTag = db.prepare('INSERT INTO tags(path, tag) VALUES (?, ?)')
  const insertTask = db.prepare(`
    INSERT INTO tasks(
      path, line, checked, status, text, raw, due, done, scheduled, start,
      created, recurring, priority, tags
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  return { upsertNote, deleteLinks, deleteTags, deleteTasks, insertLink, insertTag, insertTask }
}

function refreshNote(stmts: WriteStatements, note: ParsedNote): void {
  stmts.upsertNote
    .bind([
      note.path,
      note.mtime,
      note.size,
      note.meta.title,
      note.content,
      note.meta.frontmatter === null ? null : stringifyJson(note.meta.frontmatter, null),
      stringifyJson(note.meta.fields, '{}'),
    ])
    .stepReset()

  stmts.deleteLinks.bind([note.path]).stepReset()
  stmts.deleteTags.bind([note.path]).stepReset()
  stmts.deleteTasks.bind([note.path]).stepReset()

  insertLinks(stmts, note.path, note.meta.links)
  insertTags(stmts, note.path, note.meta.tags)
  insertTasks(stmts, note.tasks)
}

function insertLinks(stmts: WriteStatements, path: string, links: LinkRef[]): void {
  for (const link of links) {
    stmts.insertLink
      .bind([
        path,
        link.target,
        targetNameKey(link.target),
        link.display ?? null,
        link.embed ? 1 : 0,
        link.line,
      ])
      .stepReset()
  }
}

function insertTags(stmts: WriteStatements, path: string, tags: string[]): void {
  for (const tag of tags) {
    stmts.insertTag.bind([path, tag]).stepReset()
  }
}

function insertTasks(stmts: WriteStatements, tasks: TaskItem[]): void {
  for (const task of tasks) {
    stmts.insertTask
      .bind([
        task.path,
        task.line,
        task.checked ? 1 : 0,
        task.status,
        task.text,
        task.raw,
        task.due ?? null,
        task.done ?? null,
        task.scheduled ?? null,
        task.start ?? null,
        task.created ?? null,
        task.recurring ?? null,
        task.priority,
        stringifyJson(task.tags, '[]'),
      ])
      .stepReset()
  }
}

function finalizeWriteStatements(stmts: WriteStatements): void {
  stmts.upsertNote.finalize()
  stmts.deleteLinks.finalize()
  stmts.deleteTags.finalize()
  stmts.deleteTasks.finalize()
  stmts.insertLink.finalize()
  stmts.insertTag.finalize()
  stmts.insertTask.finalize()
}

function deleteNotePaths(db: Database, paths: string[]): void {
  if (paths.length === 0) return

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
  invalidateResolveIndex()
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
  const rows = db.selectObjects(
    'SELECT path, mtime, size, content FROM notes WHERE path = ? OR substr(path, 1, ?) = ? ORDER BY length(path) DESC',
    [from, prefix.length, prefix] as BindingSpec,
  ) as Row[]
  if (rows.length === 0) return

  const stmts = makeRenameStatements(db)
  try {
    runTransaction(db, () => renameRows(stmts, rows, from, to))
  } finally {
    finalizeRenameStatements(stmts)
  }
  invalidateResolveIndex()
}

function renameRows(stmts: RenameStatements, rows: Row[], from: string, to: string): void {
  for (const row of rows) {
    const oldPath = stringValue(row.path)
    const newPath = oldPath === from ? to : to + oldPath.slice(from.length)
    const text = stringValue(row.content)
    const meta = parseMarkdown(newPath, text)
    const tasks = parseTasks(newPath, text)
    updateRenamedNote(stmts, oldPath, newPath, meta)
    replaceRenamedMetadata(stmts, oldPath, newPath, meta, tasks)
  }
}

function updateRenamedNote(
  stmts: RenameStatements,
  oldPath: string,
  newPath: string,
  meta: FileMeta,
): void {
  stmts.updateNotePath
    .bind([
      newPath,
      meta.title,
      meta.frontmatter === null ? null : stringifyJson(meta.frontmatter, null),
      stringifyJson(meta.fields, '{}'),
      oldPath,
    ])
    .stepReset()
}

function replaceRenamedMetadata(
  stmts: RenameStatements,
  oldPath: string,
  newPath: string,
  meta: FileMeta,
  tasks: TaskItem[],
): void {
  stmts.deleteLinks.bind([oldPath]).stepReset()
  stmts.deleteTags.bind([oldPath]).stepReset()
  stmts.deleteTasks.bind([oldPath]).stepReset()
  insertLinks(stmts, newPath, meta.links)
  insertTags(stmts, newPath, meta.tags)
  insertTasks(stmts, tasks)
}

function makeRenameStatements(db: Database): RenameStatements {
  const write = makeWriteStatements(db)
  const updateNotePath = db.prepare(`
    UPDATE notes
    SET path = ?, title = ?, frontmatter = ?, fields = ?
    WHERE path = ?
  `)
  return { ...write, updateNotePath }
}

function finalizeRenameStatements(stmts: RenameStatements): void {
  finalizeWriteStatements(stmts)
  stmts.updateNotePath.finalize()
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
                bm25(notes_fts) AS rank,
                highlight(notes_fts, 0, ?, ?) AS title_excerpt,
                snippet(notes_fts, 1, ?, ?, '…', ?) AS content_excerpt,
                ${contentMatchPositionSql(lineTerms.length)} AS content_at
           FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
          WHERE notes_fts MATCH ?
          ORDER BY rank
          LIMIT ?
       )`,
    [
      SEARCH_MARK_START,
      SEARCH_MARK_END,
      SEARCH_MARK_START,
      SEARCH_MARK_END,
      SEARCH_SNIPPET_TOKENS,
      ...lineTermBindings,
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

  const index = resolveIndexForDb(db)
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
    froms as BindingSpec,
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

function graph(db: Database): GraphData {
  if (!db.isOpen()) return { nodes: [], edges: [] }

  const notes = noteTitles(db)
  const index = buildResolveIndex(notes.map((note) => note.path))
  const degree = new Map<string, number>()
  const edges: GraphEdge[] = []
  const seen = new Set<string>()
  const rows = db.selectObjects('SELECT src, target FROM links ORDER BY rowid') as Row[]
  for (const row of rows) {
    const from = stringValue(row.src)
    const to = resolveLink(stringValue(row.target), index, from)
    if (!to || to === from) continue
    const key = from < to ? `${from}\u0000${to}` : `${to}\u0000${from}`
    if (seen.has(key)) continue
    seen.add(key)
    edges.push({ source: from, target: to })
    degree.set(from, (degree.get(from) ?? 0) + 1)
    degree.set(to, (degree.get(to) ?? 0) + 1)
  }

  let nodes = notes.map((note) => ({
    id: note.path,
    title: note.title,
    degree: degree.get(note.path) ?? 0,
  }))
  // Heavy-vault caps: keep the most-connected nodes and bound the edge set so the
  // graph never clones/renders an unbounded set on the main thread.
  let kept = edges
  if (nodes.length > MAX_NODES) {
    nodes = [...nodes].sort((a, b) => b.degree - a.degree).slice(0, MAX_NODES)
    const keep = new Set(nodes.map((n) => n.id))
    kept = edges.filter((e) => keep.has(e.source) && keep.has(e.target))
  }
  if (kept.length > MAX_EDGES) {
    kept = [...kept]
      .sort(
        (a, b) =>
          (degree.get(b.source) ?? 0) +
          (degree.get(b.target) ?? 0) -
          ((degree.get(a.source) ?? 0) + (degree.get(a.target) ?? 0)),
      )
      .slice(0, MAX_EDGES)
  }
  return { nodes, edges: kept }
}

function taskItems(db: Database): TaskItem[] {
  if (!db.isOpen()) return []

  const out: TaskItem[] = []
  for (const items of loadTasksByPath(db).values()) out.push(...items)
  return out
}

function pages(db: Database): DvPage[] {
  if (!db.isOpen()) return []

  const tags = loadTagsByPath(db)
  const tasks = loadTasksByPath(db)
  const rows = db.selectObjects('SELECT path, fields FROM notes') as Row[]
  return rows
    .map((row) => {
      const path = stringValue(row.path)
      return {
        path,
        name: basenameOf(nameOf(path)),
        folder: parentPath(path),
        link: markdownLinkTarget(path),
        tags: tags.get(path) ?? [],
        fields: jsonObject(row.fields),
        tasks: tasks.get(path) ?? [],
      }
    })
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }))
}

function markdownLinkTarget(path: string): string {
  if (path.toLowerCase().endsWith('.md')) return path.slice(0, -3)
  return path
}

function notePaths(db: Database): string[] {
  const rows = db.selectObjects('SELECT path FROM notes ORDER BY id') as Row[]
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

function loadTagsByPath(db: Database): Map<string, string[]> {
  const rows = db.selectObjects(
    `SELECT t.path, t.tag
     FROM tags t JOIN notes n ON n.path = t.path
     ORDER BY n.id, t.rowid`,
  ) as Row[]
  const out = new Map<string, string[]>()
  for (const row of rows) {
    const path = stringValue(row.path)
    const arr = out.get(path)
    if (arr) arr.push(stringValue(row.tag))
    else out.set(path, [stringValue(row.tag)])
  }
  return out
}

function loadTasksByPath(db: Database): Map<string, TaskItem[]> {
  const rows = db.selectObjects(
    `SELECT t.path, t.line, t.checked, t.status, t.text, t.raw, t.due, t.done,
            t.scheduled, t.start, t.created, t.recurring, t.priority, t.tags
     FROM tasks t JOIN notes n ON n.path = t.path
     ORDER BY n.id, t.line, t.rowid`,
  ) as Row[]
  const out = new Map<string, TaskItem[]>()
  for (const row of rows) {
    const task = taskFromRow(row)
    const arr = out.get(task.path)
    if (arr) arr.push(task)
    else out.set(task.path, [task])
  }
  return out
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
  return task
}

function lineText(content: string, line: number): string {
  const lines = content.split('\n')
  const text = lines[line]
  if (text === undefined) return ''
  return text.trim()
}

function stringifyJson(value: unknown, fallback: string | null): string | null {
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // Non-JSON frontmatter values should not make the whole index unusable.
  }
  return fallback
}

function jsonObject(value: unknown): Record<string, unknown> {
  const raw = stringValue(value)
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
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
    const parsed = JSON.parse(raw)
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

function respond(id: number, result: unknown): void {
  const message = { type: 'response', id, ok: true, result }
  ctx.postMessage(message)
}
function respondError(id: number, error: string): void {
  const message = { type: 'response', id, ok: false, error }
  ctx.postMessage(message)
}
function emitChanged(): void {
  const message = { type: 'changed' }
  ctx.postMessage(message)
}
function postProgress(progress: IndexProgress): void {
  const message = { type: 'progress', progress }
  ctx.postMessage(message)
}
