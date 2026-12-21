import { localCsvPaths, parseDataviewPage } from '@opal/core/metadata'
import sqlite3InitModule, { type Database } from '@sqlite.org/sqlite-wasm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { parseMarkdown } from '../src/metadata/parse'
import { csvSnapshots } from '../src/metadata/sqlite/csv'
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

function index(path: string, content: string, mtime = 1): void {
  const meta = parseMarkdown(path, content)
  refreshNote(stmts, {
    path,
    mtime,
    size: new Blob([content]).size,
    content,
    meta,
    tasks: meta.tasks,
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

  it('stores the same query fields, tags and task locations as direct Dataview parsing', () => {
    const path = 'Demos/Types.Md'
    const content = [
      '---',
      'Rate: 1',
      'active: true',
      'nested: {list: [1, null, .nan, true]}',
      'tags: ["#project"]',
      '---',
      'Rate:: 5',
      '__proto__:: independent',
      '~~~~',
      '~~~',
      '- [ ] hidden #hidden',
      '~~~~',
      '# Tasks',
      '- [x] visible #kept ✅ 2026-10-01 [effort:: 3] ^block',
      '  continued with [[Other#^anchor|label]]',
      '  - [!] nested',
    ].join('\n')
    index(path, content)

    const page = parseDataviewPage(path, content)
    const [{ fields, frontmatter, dv_meta }] = rows(
      'SELECT fields, frontmatter, dv_meta FROM notes',
    )
    expect(JSON.parse(String(fields))).toEqual(page.fields)
    expect(JSON.parse(String(frontmatter))).toEqual(page.frontmatter)
    expect(JSON.parse(String(dv_meta))).toEqual(
      JSON.parse(
        JSON.stringify({
          outlinks: page.outlinks,
          lists: page.lists,
          inline: page.inline,
        }),
      ),
    )
    expect(rows('SELECT tag FROM tags ORDER BY rowid').map(({ tag }) => tag)).toEqual(page.tags)
    expect(rows('SELECT path, line, status, done FROM tasks')).toEqual(
      page.tasks.map(({ path, line, status, done }) => ({
        path,
        line,
        status,
        done: done ?? null,
      })),
    )
  })

  it('keeps task identity, reminder, dependencies and nested bullets in the cache', () => {
    const path = 'Release.md'
    const parent =
      '- [?] Review release ❌ 2026-09-10 (@2026-09-11 08:15) 🆔 review ⛔ test, signoff 🏁 delete ^review'
    const child = '  - [X] Run checks'
    index(path, ['# Release', parent, '  - From the build log', child].join('\r\n'))

    expect(
      rows(`
      SELECT line, marker, cancelled, reminder, task_id, depends_on, on_completion,
             heading, block_link, source, parent_line, is_sub_item, bullets
      FROM tasks ORDER BY line
    `),
    ).toEqual([
      {
        line: 1,
        marker: '?',
        cancelled: '2026-09-10',
        reminder: '2026-09-11T08:15',
        task_id: 'review',
        depends_on: '["test","signoff"]',
        on_completion: 'delete',
        heading: 'Release',
        block_link: '^review',
        source: parent,
        parent_line: null,
        is_sub_item: null,
        bullets: '[{"line":2,"text":"From the build log","depth":1}]',
      },
      {
        line: 3,
        marker: 'X',
        cancelled: null,
        reminder: null,
        task_id: null,
        depends_on: null,
        on_completion: null,
        heading: 'Release',
        block_link: null,
        source: child,
        parent_line: 1,
        is_sub_item: 1,
        bullets: null,
      },
    ])
  })

  it('stores a note’s tasks in document order with numeric-looking text kept as text', () => {
    const lines = Array.from({ length: 40 }, (_, i) => `- [ ] ${i % 2 ? '00123' : 'item'} ${i}`)
    index('Many.md', lines.join('\n'))
    index('Other.md', '- [ ] 7')

    const stored = rows(
      `SELECT line, text, typeof(text) AS kind FROM tasks WHERE path = 'Many.md' ORDER BY rowid`,
    )
    expect(stored.map((row) => row.line)).toEqual(lines.map((_, i) => i))
    expect(stored.map((row) => row.text)).toEqual(lines.map((line) => line.slice('- [ ] '.length)))
    expect(new Set(stored.map((row) => row.kind))).toEqual(new Set(['text']))
    expect(rows(`SELECT typeof(text) AS kind, text FROM tasks WHERE path = 'Other.md'`)).toEqual([
      { kind: 'text', text: '7' },
    ])
  })

  it('preserves the first observed timestamp and stores byte size across edits', () => {
    index('É.md', 'prior', 100)
    index('É.md', '📚', 200)
    expect(rows('SELECT ctime, mtime, size FROM notes')).toEqual([
      { ctime: 100, mtime: 200, size: 4 },
    ])
  })

  it('reads only requested CSV content, reuses unchanged content and evicts deleted rows', async () => {
    const files = new Map([
      ['Data/List.CSV', { content: 'name,rank\nlocal,1', mtime: 10 }],
      ['List.CSV', { content: 'name,rank\nfallback,3', mtime: 20 }],
      ['Unrelated.csv', { content: 'name,rank\nignore,9', mtime: 10 }],
    ])
    const reads: string[] = []
    function directory(prefix = ''): FileSystemDirectoryHandle {
      return {
        async getDirectoryHandle(name: string) {
          return directory(`${prefix}${name}/`)
        },
        async getFileHandle(name: string) {
          const path = prefix + name
          const record = files.get(path)
          if (!record) throw new DOMException('missing', 'NotFoundError')
          const { content, mtime } = record
          return {
            async getFile() {
              return {
                lastModified: mtime,
                size: content.length,
                async text() {
                  reads.push(path)
                  return content
                },
              }
            },
          }
        },
      } as unknown as FileSystemDirectoryHandle
    }
    const root = directory()
    const sources = [
      localCsvPaths('List.CSV', 'Data/Source.md'),
      localCsvPaths('https://remote/List.CSV', 'Other.md'),
    ]
    const snapshots = () => csvSnapshots(db, root, sources, () => true)

    expect(await snapshots()).toMatchObject([
      { path: 'Data/List.CSV', csv: [{ name: 'local', rank: '1' }] },
    ])
    expect(await snapshots()).toHaveLength(1)
    expect(reads).toEqual(['Data/List.CSV'])

    files.set('Data/List.CSV', { content: 'name,rank\nnewer,2', mtime: 11 })
    expect(await snapshots()).toMatchObject([{ csv: [{ name: 'newer', rank: '2' }] }])
    files.delete('Data/List.CSV')
    expect(await snapshots()).toMatchObject([
      { path: 'List.CSV', csv: [{ name: 'fallback', rank: '3' }] },
    ])
    expect(rows('SELECT path FROM csv_snapshots')).toEqual([{ path: 'List.CSV' }])
    expect(reads).toEqual(['Data/List.CSV', 'Data/List.CSV', 'List.CSV'])
    expect(rows('SELECT path FROM notes')).toEqual([])
    expect(rows('SELECT src FROM links')).toEqual([])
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
