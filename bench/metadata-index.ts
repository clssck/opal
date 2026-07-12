import sqlite3InitModule, {
  type Database,
  type PreparedStatement,
} from '@sqlite.org/sqlite-wasm'
import { parseMarkdown } from '../src/metadata/parse'
import { targetNameKey } from '../src/metadata/resolve'
import { SCHEMA_SQL } from '../src/metadata/sqlite/schema'
import type { FileMeta, TaskItem } from '../src/metadata/types'
import { parseTasks } from '../src/tasks'
import type { SyntheticMetadataFixture, SyntheticMetadataNote } from '../tests/fixtures/metadata'

export interface MetadataIndexCounters {
  notes: number
  headings: number
  links: number
  tags: number
  tasks: number
  ftsRows: number
}

export interface MetadataIndexBenchmark {
  index(): MetadataIndexCounters
  close(): void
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

function prepareWrites(db: Database): WriteStatements {
  return {
    upsertNote: db.prepare(`
      INSERT INTO notes(path, mtime, size, title, content, frontmatter, fields)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(path) DO UPDATE SET
        mtime = excluded.mtime,
        size = excluded.size,
        title = excluded.title,
        content = excluded.content,
        frontmatter = excluded.frontmatter,
        fields = excluded.fields
    `),
    deleteLinks: db.prepare('DELETE FROM links WHERE src = ?'),
    deleteTags: db.prepare('DELETE FROM tags WHERE path = ?'),
    deleteTasks: db.prepare('DELETE FROM tasks WHERE path = ?'),
    insertLink: db.prepare(
      'INSERT INTO links(src, target, name_key, display, embed, line) VALUES (?, ?, ?, ?, ?, ?)',
    ),
    insertTag: db.prepare('INSERT INTO tags(path, tag) VALUES (?, ?)'),
    insertTask: db.prepare(`
      INSERT INTO tasks(
        path, line, checked, status, text, raw, due, done, scheduled, start,
        created, recurring, priority, tags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `),
  }
}

function finalizeWrites(statements: WriteStatements): void {
  for (const statement of Object.values(statements)) statement.finalize()
}

function writeNote(
  statements: WriteStatements,
  note: SyntheticMetadataNote,
  metadata: FileMeta,
  tasks: TaskItem[],
): void {
  statements.upsertNote
    .bind([
      note.path,
      1,
      note.content.length,
      metadata.title,
      note.content,
      metadata.frontmatter === null ? null : JSON.stringify(metadata.frontmatter),
      JSON.stringify(metadata.fields),
    ])
    .stepReset()
  statements.deleteLinks.bind([note.path]).stepReset()
  statements.deleteTags.bind([note.path]).stepReset()
  statements.deleteTasks.bind([note.path]).stepReset()

  for (const link of metadata.links) {
    statements.insertLink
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
  for (const tag of metadata.tags) statements.insertTag.bind([note.path, tag]).stepReset()
  for (const task of tasks) {
    statements.insertTask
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
        JSON.stringify(task.tags),
      ])
      .stepReset()
  }
}

function rowCount(db: Database, table: string): number {
  return Number(db.selectValue(`SELECT count(*) FROM ${table}`))
}

export async function createMetadataIndexBenchmark(
  fixture: SyntheticMetadataFixture,
): Promise<MetadataIndexBenchmark> {
  const sqlite3 = await sqlite3InitModule()
  const db = new sqlite3.oo1.DB(':memory:')
  db.exec(SCHEMA_SQL)
  const statements = prepareWrites(db)

  return {
    index() {
      let headings = 0
      db.exec('SAVEPOINT benchmark_iteration')
      try {
        for (const note of fixture.notes) {
          const metadata = parseMarkdown(note.path, note.content)
          const tasks = parseTasks(note.path, note.content)
          headings += metadata.headings.length
          writeNote(statements, note, metadata, tasks)
        }
        const counters = {
          notes: rowCount(db, 'notes'),
          headings,
          links: rowCount(db, 'links'),
          tags: rowCount(db, 'tags'),
          tasks: rowCount(db, 'tasks'),
          ftsRows: rowCount(db, 'notes_fts'),
        }
        db.exec('ROLLBACK TO benchmark_iteration; RELEASE benchmark_iteration')
        return counters
      } catch (error) {
        db.exec('ROLLBACK TO benchmark_iteration; RELEASE benchmark_iteration')
        throw error
      }
    },
    close() {
      finalizeWrites(statements)
      db.close()
    },
  }
}
