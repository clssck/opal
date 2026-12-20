import { parseTasks } from '@opal/core/tasks'
import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseMarkdown } from '../src/metadata/parse'
import { SCHEMA_SQL } from '../src/metadata/sqlite/schema'
import {
  finalizeWriteStatements,
  makeWriteStatements,
  refreshNote,
  type WriteStatements,
} from '../src/metadata/sqlite/writes'

const sqlite3 = await sqlite3InitModule()
let db: Database
let stmts: WriteStatements

beforeEach(() => {
  db = new sqlite3.oo1.DB(':memory:')
  db.exec(SCHEMA_SQL)
  stmts = makeWriteStatements(db)
})

afterEach(() => {
  finalizeWriteStatements(stmts)
  db.close()
})

function index(path: string, content: string): void {
  refreshNote(stmts, {
    path,
    mtime: 1,
    size: content.length,
    content,
    meta: parseMarkdown(path, content),
    tasks: parseTasks(path, content),
  })
}

function rows(sql: string): Record<string, unknown>[] {
  return db.selectObjects(sql)
}

describe('index writes', () => {
  it('stores every link, tag and task row with SQL types intact', () => {
    index(
      'Café.md',
      [
        '# Café',
        'See [[Alpha]], [[Béta|the beta]] and ![[diagram.png]].',
        'Tagged #urgent and #work/deep',
        '- [ ] Ship it 📅 2026-10-01 ⏫ #release',
        '- [x] Done thing ✅ 2026-09-01',
      ].join('\n'),
    )

    expect(rows('SELECT src, target, name_key, display, embed, line FROM links')).toEqual([
      { src: 'Café.md', target: 'Alpha', name_key: 'alpha', display: null, embed: 0, line: 1 },
      { src: 'Café.md', target: 'Béta', name_key: 'béta', display: 'the beta', embed: 0, line: 1 },
      {
        src: 'Café.md',
        target: 'diagram.png',
        name_key: 'diagram.png',
        display: null,
        embed: 1,
        line: 1,
      },
    ])
    expect(rows('SELECT path, tag FROM tags ORDER BY tag')).toEqual([
      { path: 'Café.md', tag: 'release' },
      { path: 'Café.md', tag: 'urgent' },
      { path: 'Café.md', tag: 'work/deep' },
    ])
    expect(
      rows('SELECT path, line, checked, status, text, due, done, priority, tags FROM tasks'),
    ).toEqual([
      {
        path: 'Café.md',
        line: 3,
        checked: 0,
        status: 'todo',
        text: 'Ship it #release',
        due: '2026-10-01',
        done: null,
        priority: 'high',
        tags: '["release"]',
      },
      {
        path: 'Café.md',
        line: 4,
        checked: 1,
        status: 'done',
        text: 'Done thing',
        due: null,
        done: '2026-09-01',
        priority: 'none',
        tags: '[]',
      },
    ])
  })

  it('replaces a note’s rows on re-index instead of accumulating them', () => {
    index('Note.md', '[[A]] [[B]] #one\n- [ ] first')
    index('Other.md', '[[A]] #keep')
    index('Note.md', '[[C]] #two')

    expect(rows('SELECT src, target FROM links ORDER BY src, target')).toEqual([
      { src: 'Note.md', target: 'C' },
      { src: 'Other.md', target: 'A' },
    ])
    expect(rows('SELECT path, tag FROM tags ORDER BY path')).toEqual([
      { path: 'Note.md', tag: 'two' },
      { path: 'Other.md', tag: 'keep' },
    ])
    expect(rows('SELECT count(*) AS n FROM tasks')).toEqual([{ n: 0 }])
    expect(rows('SELECT count(*) AS n FROM notes')).toEqual([{ n: 2 }])
  })
})
