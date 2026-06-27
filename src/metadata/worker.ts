import type { BindingSpec, Database, PreparedStatement } from '@sqlite.org/sqlite-wasm'
import type { DvPage } from '../dataview/types'
import { parseTasks } from '../tasks'
import { basenameOf, extOf, nameOf, parentPath, walkFiles } from '../vault/walk'
import { parseMarkdown } from './parse'
import type { WorkerRequest } from './protocol'
import { buildResolveIndex, keyOf, resolveLink, targetNameKey } from './resolve'
import { type OpenedDb, openVaultDb, reopenVaultDb } from './sqlite/db'
import { ftsMatchQuery, ftsQueryTerms } from './sqlite/fts'
import { SCHEMA_SQL, SCHEMA_VERSION } from './sqlite/schema'
import type {
  Backlink,
  FileMeta,
  GraphData,
  GraphEdge,
  IndexProgress,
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

interface TermHit {
  at: number
  len: number
}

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

async function handle(req: WorkerRequest): Promise<void> {
  try {
    switch (req.type) {
      case 'init': {
        const d = deferred<Database | null>()
        dbReady = d.promise
        try {
          await reindexAll(req.id, req.root, req.vaultId, d.resolve)
        } finally {
          d.resolve(currentVaultId === req.vaultId ? (opened?.db ?? null) : null)
        }
        break
      }
      case 'pause': {
        await pauseDb()
        respond(req.id, null)
        break
      }
      case 'resume': {
        await resumeDb()
        respond(req.id, null)
        break
      }
      case 'update': {
        const db = await dbReady
        if (db) {
          updateNote(db, req.path, req.content)
          emitChanged()
        }
        respond(req.id, null)
        break
      }
      case 'remove': {
        const db = await dbReady
        if (db) {
          deleteNotePaths(db, [req.path])
          emitChanged()
        }
        respond(req.id, null)
        break
      }
      case 'rename': {
        const db = await dbReady
        if (db) {
          renameInDb(db, req.from, req.to)
          emitChanged()
        }
        respond(req.id, null)
        break
      }
      case 'search': {
        const db = await dbReady
        respond(req.id, db ? search(db, req.query, req.limit) : [])
        break
      }
      case 'backlinks': {
        const db = await dbReady
        respond(req.id, db ? backlinks(db, req.path) : [])
        break
      }
      case 'tags': {
        const db = await dbReady
        respond(req.id, db ? tagCounts(db) : [])
        break
      }
      case 'graph': {
        const db = await dbReady
        respond(req.id, db ? graph(db) : { nodes: [], edges: [] })
        break
      }
      case 'tasks': {
        const db = await dbReady
        respond(req.id, db ? taskItems(db) : [])
        break
      }
      case 'pages': {
        const db = await dbReady
        respond(req.id, db ? pages(db) : [])
        break
      }
    }
  } catch (err) {
    respondError(req.id, err instanceof Error ? err.message : String(err))
  }
}

async function pauseDb(): Promise<void> {
  if (paused) return
  indexToken++
  if (opened) {
    if (opened.db.isOpen()) opened.db.close()
    opened.pool.pauseVfs()
  }
  dbReady = Promise.resolve(null)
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
  let db: Database | null
  try {
    db = await ensureVaultDb(vaultId, token)
  } catch (err) {
    if (token !== indexToken) return
    throw err
  }
  if (!db || token !== indexToken) return
  onReady(db)

  const entries: FileEntry[] = []
  for await (const f of walkFiles(root)) {
    if (extOf(f.path) === 'md') entries.push({ path: f.path, handle: f.handle })
  }
  if (token !== indexToken) return

  const total = entries.length
  postProgress({ indexed: 0, total, done: total === 0 })

  const walkedFiles: WalkedFile[] = []
  for (let i = 0; i < entries.length; i += STAT_CHUNK) {
    const stats = await Promise.all(
      entries.slice(i, i + STAT_CHUNK).map(async (entry): Promise<WalkedFile | null> => {
        try {
          const file = await entry.handle.getFile()
          return { path: entry.path, mtime: file.lastModified, size: file.size, file }
        } catch {
          return null
        }
      }),
    )
    for (const stat of stats) if (stat) walkedFiles.push(stat)
    if (token !== indexToken) return
  }

  const existing = loadNoteKeys(db)
  const walkedByPath = new Map(walkedFiles.map((entry) => [entry.path, entry]))
  const walkedPaths = new Set(walkedByPath.keys())
  const toRead: WalkedFile[] = []
  const evict: string[] = []
  let indexed = total - walkedFiles.length

  const advanceProgress = (): void => {
    indexed++
    if (indexed % 64 === 0 && indexed < total) postProgress({ indexed, total, done: false })
  }

  for (const entry of walkedFiles) {
    const prev = existing.get(entry.path)
    if (prev && prev.mtime === entry.mtime && prev.size === entry.size) {
      advanceProgress()
    } else {
      toRead.push(entry)
    }
  }

  for (const path of existing.keys()) {
    if (!walkedPaths.has(path)) evict.push(path)
  }

  if (token !== indexToken) return
  deleteNotePaths(db, evict)

  const pending: ParsedNote[] = []
  for (let i = 0; i < toRead.length; i += READ_CHUNK) {
    const parsed = await Promise.all(
      toRead.slice(i, i + READ_CHUNK).map(async (entry): Promise<ParsedNote | null> => {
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
      }),
    )
    if (token !== indexToken) return
    for (const note of parsed) {
      if (note) pending.push(note)
      advanceProgress()
    }
    if (pending.length >= WRITE_BATCH) {
      applyParsedNotes(db, pending)
      pending.length = 0
    }
    if (token !== indexToken) return
  }

  if (token !== indexToken) return
  applyParsedNotes(db, pending)
  postProgress({ indexed, total, done: true })
  respond(id, { count: indexed })
  emitChanged()
}

async function ensureVaultDb(vaultId: string, token: number): Promise<Database | null> {
  if (opened && currentVaultId === vaultId && opened.db.isOpen()) return opened.db

  if (opened?.db.isOpen()) {
    try {
      opened.db.close()
    } catch {
      // Closing is best-effort; opening the new vault below will surface real failures.
    }
  }

  const next = await openVaultDbWithRetry(vaultId)
  if (token !== indexToken) {
    next.db.close()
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
  applyParsedNotes(db, [note])
}

function applyParsedNotes(db: Database, notes: ParsedNote[]): void {
  if (notes.length === 0) return

  const stmts = makeWriteStatements(db)
  try {
    runTransaction(db, () => {
      for (const note of notes) refreshNote(stmts, note)
    })
  } finally {
    finalizeWriteStatements(stmts)
  }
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

  for (const link of note.meta.links) {
    stmts.insertLink
      .bind([
        note.path,
        link.target,
        targetNameKey(link.target),
        link.display ?? null,
        link.embed ? 1 : 0,
        link.line,
      ])
      .stepReset()
  }
  for (const tag of note.meta.tags) {
    stmts.insertTag.bind([note.path, tag]).stepReset()
  }
  for (const task of note.tasks) {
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
    runTransaction(db, () => {
      for (const row of rows) {
        const oldPath = stringValue(row.path)
        const newPath = oldPath === from ? to : to + oldPath.slice(from.length)
        const text = stringValue(row.content)
        const meta = parseMarkdown(newPath, text)
        const tasks = parseTasks(newPath, text)

        stmts.updateNotePath
          .bind([
            newPath,
            meta.title,
            meta.frontmatter === null ? null : stringifyJson(meta.frontmatter, null),
            stringifyJson(meta.fields, '{}'),
            oldPath,
          ])
          .stepReset()
        stmts.deleteLinks.bind([oldPath]).stepReset()
        stmts.deleteTags.bind([oldPath]).stepReset()
        stmts.deleteTasks.bind([oldPath]).stepReset()

        for (const link of meta.links) {
          stmts.insertLink
            .bind([
              newPath,
              link.target,
              targetNameKey(link.target),
              link.display ?? null,
              link.embed ? 1 : 0,
              link.line,
            ])
            .stepReset()
        }
        for (const tag of meta.tags) {
          stmts.insertTag.bind([newPath, tag]).stepReset()
        }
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
    })
  } finally {
    finalizeRenameStatements(stmts)
  }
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

  const rows = db.selectObjects(
    `SELECT n.path, n.title, n.content, bm25(notes_fts) AS rank
     FROM notes_fts JOIN notes n ON n.id = notes_fts.rowid
     WHERE notes_fts MATCH ?
     ORDER BY rank
     LIMIT ?`,
    [match, cappedLimit] as BindingSpec,
  ) as Row[]
  const q = query.trim().toLowerCase()
  const terms = ftsQueryTerms(query)
  return rows.map((row) => searchHitFromRow(row, q, terms))
}

function searchHitFromRow(row: Row, q: string, terms: string[]): SearchHit {
  const path = stringValue(row.path)
  const title = stringValue(row.title) || nameOf(path)
  const content = stringValue(row.content)
  let score = -numberValue(row.rank)
  if (!Number.isFinite(score)) score = 0

  const titleAt = title.toLowerCase().indexOf(q)
  if (titleAt !== -1) {
    return {
      path,
      title,
      excerpt: title,
      ranges: [[titleAt, titleAt + q.length]],
      score,
      line: 0,
    }
  }

  const lowerContent = content.toLowerCase()
  let at = lowerContent.indexOf(q)
  let len = q.length
  if (at === -1) {
    const termHit = firstTermHit(lowerContent, terms)
    if (termHit) {
      at = termHit.at
      len = termHit.len
    }
  }
  if (at !== -1) return { path, title, score, ...lineAround(content, at, len) }

  const titleTermHit = firstTermHit(title.toLowerCase(), terms)
  if (titleTermHit) {
    return {
      path,
      title,
      excerpt: title,
      ranges: [[titleTermHit.at, titleTermHit.at + titleTermHit.len]],
      score,
      line: 0,
    }
  }

  return { path, title, excerpt: title, ranges: [], score, line: 0 }
}

function firstTermHit(text: string, terms: string[]): TermHit | null {
  let best: TermHit | null = null
  for (const term of terms) {
    const at = text.indexOf(term)
    if (at === -1) continue
    if (!best || at < best.at) best = { at, len: term.length }
  }
  return best
}

function lineAround(
  text: string,
  at: number,
  qlen: number,
): { excerpt: string; ranges: [number, number][]; line: number } {
  const lineStart = text.lastIndexOf('\n', at - 1) + 1
  let lineEnd = text.indexOf('\n', at)
  if (lineEnd === -1) lineEnd = text.length
  let line = 0
  for (let i = 0; i < lineStart; i++) if (text.charCodeAt(i) === 10) line++

  let excerpt = text.slice(lineStart, lineEnd)
  let start = at - lineStart
  const MAX = 220
  if (excerpt.length > MAX) {
    const from = Math.max(0, start - 60)
    const prefix = from > 0 ? '…' : ''
    excerpt = prefix + excerpt.slice(from, from + MAX)
    start = prefix.length + (start - from)
  }
  return { excerpt, ranges: [[start, start + qlen]], line }
}

function backlinks(db: Database, target: string): Backlink[] {
  if (!db.isOpen()) return []

  const index = buildResolveIndex(notePaths(db))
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
