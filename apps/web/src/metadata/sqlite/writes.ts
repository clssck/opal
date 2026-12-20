import type { TaskItem } from '@opal/core/tasks'
import type { Database, PreparedStatement } from '@sqlite.org/sqlite-wasm'
import { targetNameKey } from '../resolve'
import type { FileMeta, LinkRef } from '../types'

// Statements that write one parsed note into the index. Shared by the metadata
// worker and the indexing benchmark so the benchmark measures the real path.

export interface ParsedNote {
  path: string
  mtime: number
  size: number
  content: string
  meta: FileMeta
  tasks: TaskItem[]
}

export interface WriteStatements {
  upsertNote: PreparedStatement
  deleteLinks: PreparedStatement
  deleteTags: PreparedStatement
  deleteTasks: PreparedStatement
  insertLinks: PreparedStatement
  insertTags: PreparedStatement
  insertTasks: PreparedStatement
}

export function makeWriteStatements(db: Database): WriteStatements {
  return {
    upsertNote: db.prepare(`
      INSERT INTO notes(path, mtime, size, title, content, frontmatter, fields,
                        ctime, title_from_path, dv_meta, csv_sources)
      VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?2, ?8, ?9, ?10)
      ON CONFLICT(path) DO UPDATE SET
        mtime = excluded.mtime,
        size = excluded.size,
        title = excluded.title,
        content = excluded.content,
        frontmatter = excluded.frontmatter,
        fields = excluded.fields,
        title_from_path = excluded.title_from_path,
        dv_meta = excluded.dv_meta,
        csv_sources = excluded.csv_sources
    `),
    deleteLinks: db.prepare('DELETE FROM links WHERE src = ?'),
    deleteTags: db.prepare('DELETE FROM tags WHERE path = ?'),
    deleteTasks: db.prepare('DELETE FROM tasks WHERE path = ?'),
    // Row lists go in as one JSON array per note rather than one statement per
    // row: every bound string is a UTF-8 copy into the wasm heap and every step
    // a JS/wasm round trip, which dominated indexing of link-heavy notes.
    // json_each yields the rows in array order.
    insertLinks: db.prepare(`
      INSERT INTO links(src, target, name_key, display, embed, line)
      SELECT ?1, value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4
      FROM json_each(?2)
    `),
    insertTags: db.prepare('INSERT INTO tags(path, tag) SELECT ?1, value FROM json_each(?2)'),
    insertTasks: db.prepare(`
      INSERT INTO tasks(
        path, line, checked, status, text, raw, due, done, scheduled, start,
        created, recurring, priority, tags, marker, cancelled, reminder, task_id,
        depends_on, on_completion, heading, block_link, source, parent_line, is_sub_item, bullets
      )
      SELECT
        value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5,
        value ->> 6, value ->> 7, value ->> 8, value ->> 9, value ->> 10, value ->> 11,
        value ->> 12, value ->> 13, value ->> 14, value ->> 15, value ->> 16, value ->> 17,
        value ->> 18, value ->> 19, value ->> 20, value ->> 21, value ->> 22, value ->> 23,
        value ->> 24, value ->> 25
      FROM json_each(?1)
    `),
  }
}

export function finalizeWriteStatements(stmts: WriteStatements): void {
  stmts.upsertNote.finalize()
  stmts.deleteLinks.finalize()
  stmts.deleteTags.finalize()
  stmts.deleteTasks.finalize()
  stmts.insertLinks.finalize()
  stmts.insertTags.finalize()
  stmts.insertTasks.finalize()
}
export function refreshNote(stmts: WriteStatements, note: ParsedNote): void {
  const { title, titleFromPath, frontmatter, fields, outlinks, lists, inline, csvSources } =
    note.meta
  // File System Access exposes no birth time. Use the first observed mtime;
  // subsequent reads, edits and renames preserve it in the cached note row.
  stmts.upsertNote
    .bind([
      note.path,
      note.mtime,
      note.size,
      title,
      note.content,
      frontmatter === null ? null : stringifyJson(frontmatter, null),
      stringifyJson(fields, '{}'),
      titleFromPath ? 1 : 0,
      stringifyJson({ outlinks, lists, inline }, '{}'),
      csvSources.length ? JSON.stringify(csvSources) : null,
    ])
    .stepReset()

  stmts.deleteLinks.bind([note.path]).stepReset()
  stmts.deleteTags.bind([note.path]).stepReset()
  stmts.deleteTasks.bind([note.path]).stepReset()

  insertNoteRows(stmts, note.path, note.meta.links, note.meta.tags, note.tasks)
}

export function insertNoteRows(
  stmts: WriteStatements,
  path: string,
  links: LinkRef[],
  tags: string[],
  tasks: TaskItem[],
): void {
  if (links.length > 0) {
    const rows = links.map((link) => [
      link.target,
      targetNameKey(link.target),
      link.display ?? null,
      link.embed ? 1 : 0,
      link.line,
    ])
    stmts.insertLinks.bind([path, JSON.stringify(rows)]).stepReset()
  }
  if (tags.length > 0) stmts.insertTags.bind([path, JSON.stringify(tags)]).stepReset()
  if (tasks.length > 0) {
    const rows = tasks.map((task) => [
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
      task.marker ?? null,
      task.cancelled ?? null,
      task.reminder ?? null,
      task.id ?? null,
      task.dependsOn ? JSON.stringify(task.dependsOn) : null,
      task.onCompletion ?? null,
      task.heading ?? null,
      task.blockLink ?? null,
      task.source ?? null,
      task.parent ?? null,
      task.isSubItem === undefined ? null : Number(task.isSubItem),
      task.bullets ? JSON.stringify(task.bullets) : null,
    ])
    stmts.insertTasks.bind([JSON.stringify(rows)]).stepReset()
  }
}

export function stringifyJson(value: unknown, fallback: string | null): string | null {
  try {
    const json = JSON.stringify(value)
    if (json !== undefined) return json
  } catch {
    // Non-JSON frontmatter values should not make the whole index unusable.
  }
  return fallback
}
