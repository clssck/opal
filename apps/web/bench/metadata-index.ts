import { parseTasks } from '@opal/core/tasks'
import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm'
import { parseMarkdown } from '../src/metadata/parse'
import { SCHEMA_SQL } from '../src/metadata/sqlite/schema'
import {
  finalizeWriteStatements,
  makeWriteStatements,
  refreshNote,
} from '../src/metadata/sqlite/writes'
import type { SyntheticMetadataFixture } from '../tests/fixtures/metadata'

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

function rowCount(db: Database, table: string): number {
  return Number(db.selectValue(`SELECT count(*) FROM ${table}`))
}

export async function createMetadataIndexBenchmark(
  fixture: SyntheticMetadataFixture,
): Promise<MetadataIndexBenchmark> {
  const sqlite3 = await sqlite3InitModule()
  const db = new sqlite3.oo1.DB(':memory:')
  db.exec(SCHEMA_SQL)
  const statements = makeWriteStatements(db)

  return {
    index() {
      let headings = 0
      db.exec('SAVEPOINT benchmark_iteration')
      try {
        for (const note of fixture.notes) {
          const meta = parseMarkdown(note.path, note.content)
          const tasks = parseTasks(note.path, note.content)
          headings += meta.headings.length
          refreshNote(statements, {
            path: note.path,
            mtime: 1,
            size: note.content.length,
            content: note.content,
            meta,
            tasks,
          })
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
      finalizeWriteStatements(statements)
      db.close()
    },
  }
}
