import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { Database } from '@sqlite.org/sqlite-wasm'
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { MetadataClient } from '../src/metadata'
import { MemoryFileSystem } from './fixtures/filesystem'

// Exercise the real worker, migration, SQLite WASM and FTS. Only the browser's
// OPFS pool and message transport are replaced; each vault is memory-only.
let db: Database
// A damaged cache fails every statement that mentions this text ('*' = all of them).
let damage: string | undefined
let openFailure: Error | undefined
const unlink = vi.fn()

function malformed(): Error {
  return Object.assign(new Error('database disk image is malformed'), { resultCode: 11 })
}
vi.mock('@sqlite.org/sqlite-wasm/sqlite3.wasm?inline-bytes', () => ({
  default: readFileSync(
    createRequire(import.meta.url).resolve('@sqlite.org/sqlite-wasm/sqlite3.wasm'),
  ),
}))
vi.mock(import('@sqlite.org/sqlite-wasm'), async (original) => {
  const { default: init } = await original()
  return {
    default: async () => {
      const sqlite = await init()
      return Object.assign(sqlite, {
        installOpfsSAHPoolVfs: async () => ({
          isPaused: () => false,
          unlink,
          OpfsSAHPoolDb: class {
            constructor() {
              if (openFailure) throw openFailure
              const real = new sqlite.oo1.DB(':memory:')
              db = real
              // A damaged file opens fine; SQLite reports it when a page is read.
              return new Proxy(real, {
                get(target, property) {
                  const value = Reflect.get(target, property, target)
                  if (typeof value !== 'function') return value
                  return (...args: unknown[]) => {
                    const [sql] = args
                    if (
                      damage &&
                      (property === 'exec' || property === 'selectValue') &&
                      (damage === '*' ||
                        String(typeof sql === 'object' ? JSON.stringify(sql) : sql).includes(
                          damage,
                        ))
                    ) {
                      throw malformed()
                    }
                    return value.apply(target, args)
                  }
                },
              })
            }
          },
        }),
      })
    },
  }
})

let client: MetadataClient
let vaultId: string
let sequence = 0
const worker = {
  onmessage: (_event: MessageEvent) => {},
  postMessage(data: unknown) {
    clientPort.onmessage({ data } as MessageEvent)
  },
}
const clientPort = {
  onmessage: (_event: MessageEvent) => {},
  postMessage(data: unknown) {
    worker.onmessage({ data } as MessageEvent)
  },
  terminate() {},
}

beforeAll(async () => {
  vi.stubGlobal('self', worker)
  // Dynamic on purpose: the worker binds `self` at module evaluation, so the stub must exist first.
  await import('../src/metadata/worker')
})
beforeEach(() => {
  vaultId = `scratch-${++sequence}`
  client = new MetadataClient(clientPort as unknown as Worker)
})
afterEach(() => {
  client.dispose()
  if (db?.isOpen()) db.close()
  damage = undefined
  openFailure = undefined
  unlink.mockReset()
  vi.restoreAllMocks()
})
afterAll(() => vi.unstubAllGlobals())

const before = '---\nrating: 1\n---\n[[Alpha]]\n- [ ] violet'
const after = '---\nrating: 2\n---\n[[Bravo]]\n- [x] indigo'

async function checkFresh(path: string) {
  expect((await client.pages()).filter((page) => page.tasks.length)).toMatchObject([
    { path, fields: { rating: 2 }, tasks: [{ path, text: 'indigo', checked: true }] },
  ])
  expect(await client.tasks()).toMatchObject([{ path, text: 'indigo', checked: true }])
  expect(await client.search('violet')).toEqual([])
  expect(await client.search('indigo')).toMatchObject([{ path }])
  expect(await client.backlinks('Alpha.md')).toEqual([])
  expect(await client.backlinks('Bravo.md')).toMatchObject([
    { from: path, contexts: [{ text: '[[Bravo]]' }] },
  ])
}

it('ranks prefix hits before limiting and preserves ties, excerpts, offsets and lines', async () => {
  const fs = new MemoryFileSystem({
    'One.md': '# One\ncontext\nCafé project',
    'Two.md': '# Two\ncontext\nCafé project',
    'Three.md': '# Café project\nCafé project\nCafé project',
    'Four.md': '# Unrelated\nproject',
  })
  await client.init(fs.root, vaultId)
  const hits = await client.search('cafe pro', 3)
  expect(hits.map((hit) => hit.path)).toEqual(['Three.md', 'One.md', 'Two.md'])
  expect(hits[0].score).toBeGreaterThan(hits[1].score)
  expect(hits[0]).toMatchObject({
    title: 'Café project',
    excerpt: 'Café project',
    ranges: [
      [0, 4],
      [5, 12],
    ],
    line: 0,
  })
  expect(hits[1].line).toBe(2)
  expect(hits[1].ranges.map(([a, b]) => hits[1].excerpt.slice(a, b))).toEqual(['Café', 'project'])
  expect(await client.search('cafe pro', 2)).toEqual(hits.slice(0, 2))
  expect(await client.search('cafe pro', 0)).toEqual([])
  await client.remove('Three.md')
  expect(await client.search('cafe pro', 2)).toEqual([
    expect.objectContaining({ path: 'One.md' }),
    expect.objectContaining({ path: 'Two.md' }),
  ])
})

it('refreshes pages, tasks, FTS and backlinks on same-stat edits, folder moves and deletion', async () => {
  const fs = new MemoryFileSystem({ 'Alpha.md': '', 'Bravo.md': '', '𐐀': { 'Source.md': before } })
  await client.init(fs.root, vaultId)
  expect(await client.backlinks('Alpha.md')).toMatchObject([{ from: '𐐀/Source.md' }])
  const [task] = await client.tasks()
  const [note] = (await client.pages()).filter((page) => page.tasks.length)
  expect(task.text).toBe('violet')
  fs.putText(note.path, after, true)
  await client.update(note.path, after, { mtimeMs: note.mtime!, size: note.size! })
  await checkFresh(note.path)
  await client.rename('𐐀', 'Moved')
  await checkFresh('Moved/Source.md')
  await client.rename('Bravo.md', 'Elsewhere.md')
  expect(await client.backlinks('Bravo.md')).toEqual([])
  expect(await client.backlinks('Elsewhere.md')).toEqual([])
  await client.update('Archive/Bravo.md', '')
  expect(await client.backlinks('Archive/Bravo.md')).toMatchObject([{ from: 'Moved/Source.md' }])
  await client.remove('Moved/Source.md')
  expect((await client.pages()).map((page) => page.path)).toEqual([
    'Alpha.md',
    'Archive/Bravo.md',
    'Elsewhere.md',
  ])
  expect(await client.tasks()).toEqual([])
  expect(await client.search('indigo')).toEqual([])
  expect(await client.backlinks('Archive/Bravo.md')).toEqual([])
})

it('round trips nested task metadata and literal text through both bulk readers', async () => {
  const parent =
    '- [?] "Review" ❌ 2026-09-10 (@2026-09-11 08:15) 🆔 review ⛔ test, signoff 🏁 delete ^review'
  const content = ['# Release', parent, '  - From the build log', '  - [X] 00123'].join('\n')
  await client.init(new MemoryFileSystem({ 'Release.md': content }).root, vaultId)
  const tasks = await client.tasks()
  expect(tasks).toMatchObject([
    {
      marker: '?',
      cancelled: '2026-09-10',
      reminder: '2026-09-11T08:15',
      id: 'review',
      dependsOn: ['test', 'signoff'],
      onCompletion: 'delete',
      heading: 'Release',
      blockLink: '^review',
      source: parent,
      bullets: [{ line: 2, text: 'From the build log', depth: 1 }],
    },
    { text: '00123', checked: true, parent: 1, isSubItem: true },
  ])
  expect((await client.pages())[0].tasks).toEqual(tasks)
})

it('skips redundant refreshes only for identical Markdown saves', async () => {
  await client.init(new MemoryFileSystem({ 'Source.md': before }).root, vaultId)
  const [page] = await client.pages()
  const changed = vi.fn()
  client.onChange(changed)
  const stat = { mtimeMs: page.mtime!, size: page.size! }
  await client.update(page.path, before, stat)
  expect(changed).not.toHaveBeenCalled()
  await client.update(page.path, after, stat)
  expect(changed).toHaveBeenCalledTimes(1)
  await client.update('scores.csv', 'x,y')
  expect(changed).toHaveBeenCalledTimes(2)
})

it('answers page requests that overlap an edit with one snapshot that includes it', async () => {
  const fs = new MemoryFileSystem({ 'Source.md': before, 'Alpha.md': '', 'Bravo.md': '' })
  await client.init(fs.root, vaultId)
  const first = client.pages()
  const edit = client.update('Source.md', after)
  // The edit invalidates the client's in-flight request, so this one is separate.
  const second = client.pages()
  const [a, b] = await Promise.all([first, second, edit])
  for (const pages of [a, b]) {
    expect(pages.find((page) => page.path === 'Source.md')).toMatchObject({ fields: { rating: 2 } })
  }
})

it('never returns the next vault to a queued page request', async () => {
  await client.init(new MemoryFileSystem({ 'Old.md': before }).root, vaultId)
  const pending = client.pages()
  await client.init(new MemoryFileSystem({ 'New.md': after }).root, `${vaultId}-new`)
  expect(await pending).toEqual([])
  expect(await client.pages()).toMatchObject([{ path: 'New.md' }])
})

function holdRead() {
  const started = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const text = File.prototype.text
  vi.spyOn(File.prototype, 'text').mockImplementationOnce(async function (this: File) {
    started.resolve()
    await release.promise
    return text.call(this)
  })
  return { started: started.promise, release: release.resolve }
}

it('does not replay stale file snapshots over concurrent edits, deletions or newly added notes', async () => {
  const fs = new MemoryFileSystem({
    'Source.md': before,
    'Removed.md': before,
    'Alpha.md': '',
    'Bravo.md': '',
  })
  const gate = holdRead()
  const scan = client.init(fs.root, vaultId)
  await gate.started
  fs.remove('Removed.md')
  await client.remove('Removed.md')
  fs.putText('Source.md', after)
  await client.update('Source.md', after)
  fs.putText('Added.md', 'also here')
  await client.update('Added.md', 'also here')
  gate.release()
  await scan
  const projected = await client.pages('fields')
  expect(projected.map((page) => page.path)).toEqual([
    'Added.md',
    'Alpha.md',
    'Bravo.md',
    'Source.md',
  ])
  expect(projected.at(-1)?.fields.rating).toBe(2)
  expect((await client.pages()).map((page) => page.path)).toEqual([
    'Added.md',
    'Alpha.md',
    'Bravo.md',
    'Source.md',
  ])
  await checkFresh('Source.md')
})

it('keeps a live update when the visible file handle still returns an older snapshot', async () => {
  const fs = new MemoryFileSystem({ 'Source.md': before, 'Alpha.md': '', 'Bravo.md': '' })
  const gate = holdRead()
  const scan = client.init(fs.root, vaultId)
  await gate.started
  await client.update('Source.md', after)
  gate.release()
  await scan
  await checkFresh('Source.md')
})

it('catches a move made before the source note was indexed', async () => {
  const fs = new MemoryFileSystem({ 'Source.md': after, 'Alpha.md': '', 'Bravo.md': '' })
  const gate = holdRead()
  const scan = client.init(fs.root, vaultId)
  await gate.started
  fs.remove('Source.md')
  fs.putText('Renamed.md', after)
  await client.rename('Source.md', 'Renamed.md')
  gate.release()
  await scan
  await checkFresh('Renamed.md')
})

it('rejects a superseded scan without publishing its late reads', async () => {
  const fs = new MemoryFileSystem({ 'Source.md': before, 'Alpha.md': '', 'Bravo.md': '' })
  const gate = holdRead()
  const stale = client.init(fs.root, vaultId)
  await gate.started
  fs.putText('Source.md', after)
  await client.init(fs.root, vaultId)
  gate.release()
  await expect(stale).rejects.toMatchObject({ code: 'cancelled' })
  await checkFresh('Source.md')
})

it('stops serving the old revision of a changed note it cannot read, and recovers on the next scan', async () => {
  const fs = new MemoryFileSystem({ 'Source.md': before, 'Alpha.md': '', 'Bravo.md': '' })
  await client.init(fs.root, vaultId)
  fs.putText('Source.md', after)
  vi.spyOn(File.prototype, 'text').mockRejectedValueOnce(
    new DOMException('Denied', 'NotAllowedError'),
  )
  await client.init(fs.root, vaultId)
  expect(await client.search('violet')).toEqual([])
  expect(await client.tasks()).toEqual([])
  expect(await client.backlinks('Alpha.md')).toEqual([])
  await client.init(fs.root, vaultId)
  await checkFresh('Source.md')
})

const MAX_INDEXED_NOTE_BYTES = 8 * 1024 * 1024

it('skips oversized notes before reading and evicts their previously indexed revision', async () => {
  const fs = new MemoryFileSystem({ 'Kept.md': after, 'Oversized.md': before })
  await client.init(fs.root, vaultId)
  fs.putText('Oversized.md', 'x'.repeat(MAX_INDEXED_NOTE_BYTES + 1))
  const reads: string[] = []
  const text = File.prototype.text
  vi.spyOn(File.prototype, 'text').mockImplementation(async function (this: File) {
    reads.push(this.name)
    return text.call(this)
  })
  const progress: { oversized: number; done: boolean }[] = []
  client.onProgress((update) => progress.push(update))

  await client.init(fs.root, vaultId)

  expect(reads).not.toContain('Oversized.md')
  expect((await client.pages()).map((page) => page.path)).toEqual(['Kept.md'])
  expect(await client.search('violet')).toEqual([])
  expect(progress.at(-1)).toMatchObject({ oversized: 1, done: true })
})

it('bounds read ahead by bytes and continues indexing ordinary notes after a byte flush', async () => {
  const noteBytes = 2 * 1024 * 1024
  const body = new Uint8Array(noteBytes)
  const notes = Object.fromEntries(
    Array.from({ length: 17 }, (_, index) => [`large-${index}.md`, body]),
  )
  const release = Promise.withResolvers<void>()
  const firstWindow = Promise.withResolvers<void>()
  let started = 0
  vi.spyOn(File.prototype, 'text').mockImplementation(async function (this: File) {
    started++
    if (started === 16) firstWindow.resolve()
    await release.promise
    return `# ${this.name}`
  })

  const scan = client.init(new MemoryFileSystem(notes).root, vaultId)
  await firstWindow.promise
  expect(started).toBe(16)
  release.resolve()
  await scan
  expect(await client.pages()).toHaveLength(17)
})

it('removes an indexed note when a live update exceeds the per-note byte limit', async () => {
  await client.init(new MemoryFileSystem({ 'Source.md': before }).root, vaultId)
  const content = 'x'.repeat(MAX_INDEXED_NOTE_BYTES + 1)

  await client.update('Source.md', content, { mtimeMs: 200, size: content.length })

  expect(await client.pages()).toEqual([])
  expect(await client.search('violet')).toEqual([])
})

it.each(['*', 'meta_kv', 'tasks'])(
  'discards and rebuilds only this vault’s cache when SQLite reports damage (%s)',
  async (where) => {
    const fs = new MemoryFileSystem({ 'Source.md': after, 'Alpha.md': '', 'Bravo.md': '' })
    await client.init(fs.root, vaultId)
    // A reload: the worker reopens the cache file, which is now damaged.
    db.close()
    damage = where
    unlink.mockImplementation((path) => {
      if (path === '/index.sqlite3') damage = undefined
      return true
    })
    await client.init(fs.root, vaultId)
    await checkFresh('Source.md')
    expect(unlink.mock.calls.map(([path]) => path)).toEqual([
      '/index.sqlite3',
      '/index.sqlite3-journal',
      '/index.sqlite3-wal',
    ])
  },
)

function numberedNotes(count: number, special?: Record<number, string>): Record<string, string> {
  return Object.fromEntries(
    Array.from({ length: count }, (_, index) => [
      `n-${String(index).padStart(4, '0')}.md`,
      special?.[index] ?? `filler ${index}`,
    ]),
  )
}

// Make every batch consume a full time slice. Start the competing operation
// at the yield, before the next batch can run, without wall-clock sleeps.
function atReadYield() {
  let clock = 0
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 20))
  const yielded = Promise.withResolvers<() => void>()
  const post = MessagePort.prototype.postMessage
  vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementationOnce(function (
    this: MessagePort,
    message: unknown,
  ) {
    yielded.resolve(() => post.call(this, message))
  })
  return yielded.promise
}

it('answers search during a bulk read and retries across a live edit without mixing revisions', async () => {
  const fs = new MemoryFileSystem(numberedNotes(520, { 0: before, 256: after, 519: before }))
  await client.init(fs.root, vaultId)
  await client.remove('n-0128.md')
  const yielded = atReadYield()
  let finished = false
  const pending = client.pages().then((rows) => {
    finished = true
    return rows
  })
  const resume = await yielded
  expect(await client.search('indigo')).toMatchObject([{ path: 'n-0256.md' }])
  expect(finished).toBe(false)
  const tasks = client.tasks()
  await client.update('n-0000.md', after)
  resume()
  const pages = await pending
  expect(pages).toHaveLength(519)
  const expected = [
    { path: 'n-0000.md', checked: true },
    { path: 'n-0256.md', checked: true },
    { path: 'n-0519.md', checked: false },
  ]
  expect(pages.flatMap((page) => page.tasks)).toMatchObject(expected)
  expect(await tasks).toMatchObject(expected)
})

it('keeps field-only, full and planner reads distinct across edits and Markdown renames', async () => {
  const name = 'Résumé 2.md'
  const source = '---\nScore: 2\ntags: [field]\n---\nscore:: 3\nscore:: 4\n[[A]]\n- [ ] review'
  const fs = new MemoryFileSystem({ 'Résumé 10.md': '', [name]: source })
  await client.init(fs.root, vaultId)
  const [light, full, tasks] = await Promise.all([
    client.pages('fields'),
    client.pages(),
    client.tasks(),
  ])
  expect(light.map((page) => page.path)).toEqual([name, 'Résumé 10.md'])
  expect(light).toEqual(
    full.map(({ lists: _lists, outlinks: _links, ...rest }) => ({ ...rest, tasks: [] })),
  )
  expect(light[0]).toMatchObject({
    frontmatter: { Score: 2 },
    inline: { score: ['3', '4'] },
    tags: ['field'],
  })
  expect(full[0].tasks).toEqual(tasks)
  expect(tasks).toMatchObject([{ text: 'review' }])
  await client.rename(name, 'A.md')
  await client.update('A.md', 'field:: 42\n- [x] edited')
  expect((await client.pages('fields'))[0]).toMatchObject({
    path: 'A.md',
    inline: { field: ['42'] },
  })
  expect((await client.pages())[0].tasks).toMatchObject([{ text: 'edited', checked: true }])
})

it('matches a cold field snapshot with stored rows and preserves creation time on reindex', async () => {
  const name = 'Data 12.md'
  const source =
    '---\nowner: [[Team]]\ntags: [team/a, team/b]\n---\nstatus:: one\nstatus:: two\n#draft'
  const fs = new MemoryFileSystem({ [name]: source, 'Data 2.md': before })
  await client.init(fs.root, vaultId)
  const initial = await client.pages('fields')
  expect(initial.map((page) => page.path)).toEqual(['Data 2.md', name])
  expect(initial[1].inline).toEqual({ status: ['one', 'two'] })
  await client.init(fs.root, vaultId)
  expect(await client.pages('fields')).toEqual(initial)
  await client.update(name, after, { mtimeMs: initial[1].mtime! + 200, size: after.length })
  expect((await client.pages('fields'))[1]).toMatchObject({
    ctime: initial[1].ctime,
    mtime: initial[1].mtime! + 200,
    fields: { rating: 2 },
  })
})

it('discards the first projection on writes before any dashboard is opened', async () => {
  await client.init(new MemoryFileSystem({ 'Delete.md': before, 'Move.md': before }).root, vaultId)
  await client.remove('Delete.md')
  await client.rename('Move.md', 'Moved.md')
  await client.update('Moved.md', after)
  expect(await client.pages('fields')).toMatchObject([{ path: 'Moved.md', fields: { rating: 2 } }])
})

it('refreshes CSV paths for link resolution in field-only reads', async () => {
  const fs = new MemoryFileSystem({
    'Notes.md': '```dataview\nTABLE FROM csv("items.csv")\n```',
    'items.csv': 'id,label\n1,Alpha',
  })
  await client.init(fs.root, vaultId)
  expect((await client.pages('fields')).map((page) => page.path)).toEqual(['Notes.md', 'items.csv'])
  fs.remove('items.csv')
  expect((await client.pages('fields')).map((page) => page.path)).toEqual(['Notes.md'])
})

it('keeps CSV additions private to each request sharing a Markdown scan', async () => {
  const doc = '```dataview\nTABLE FROM csv("items.csv")\n```'
  const fs = new MemoryFileSystem({
    ...numberedNotes(513, { 0: doc }),
    'items.csv': 'id,label\n1,Alpha',
  })
  await client.init(fs.root, vaultId)
  const [page] = await client.pages()
  const yielded = atReadYield()
  const first = client.pages()
  const resume = await yielded
  await client.update(page.path, doc, { mtimeMs: page.mtime!, size: page.size! })
  vi.useFakeTimers({ toFake: ['setTimeout'] })
  const second = client.pages()
  try {
    await vi.runAllTimersAsync()
  } finally {
    vi.useRealTimers()
    resume()
  }
  for (const rows of await Promise.all([first, second])) {
    expect(rows.filter((row) => row.path === 'items.csv')).toHaveLength(1)
  }
})

it('updates cached basename resolution in insert order and rebuilds on deletion', async () => {
  const fs = new MemoryFileSystem({ 'A.md': '[[Target]]', long: { 'Target.md': '' } })
  await client.init(fs.root, vaultId)
  expect(await client.backlinks('long/Target.md')).toHaveLength(1)
  await client.update('b/Target.md', '')
  await client.update('a/Target.md', '')
  expect(await client.backlinks('long/Target.md')).toEqual([])
  expect(await client.backlinks('b/Target.md')).toHaveLength(1)
  expect(await client.backlinks('a/Target.md')).toEqual([])
  await client.remove('b/Target.md')
  expect(await client.backlinks('a/Target.md')).toHaveLength(1)
})

it('restarts field projections after a mid-scan edit without mixing revisions', async () => {
  await client.init(new MemoryFileSystem(numberedNotes(300, { 0: before })).root, vaultId)
  const yielded = atReadYield()
  const pending = client.pages('fields')
  const resume = await yielded
  await client.update('n-0000.md', after)
  resume()
  expect((await pending)[0].fields.rating).toBe(2)
  expect((await client.pages())[0].tasks).toMatchObject([{ text: 'indigo', checked: true }])
})

it('releases background reads when a field scan is superseded', async () => {
  await client.init(new MemoryFileSystem(numberedNotes(300, { 0: before })).root, vaultId)
  const yielded = atReadYield()
  const fields = client.pages('fields')
  const resume = await yielded
  const tasks = client.tasks()
  const warmup = client.warmWordModel()
  await client.init(new MemoryFileSystem({ 'Other.md': after }).root, `${vaultId}-other`)
  resume()
  expect(await fields).toEqual([])
  expect(await tasks).toEqual([])
  await warmup
  expect((await client.pages('fields')).map((page) => page.path)).toEqual(['Other.md'])
  expect(await client.tasks()).toMatchObject([{ path: 'Other.md' }])
})

it('abandons a suspended task scan on vault switch', async () => {
  await client.init(new MemoryFileSystem(numberedNotes(300, { 0: before })).root, vaultId)
  const yielded = atReadYield()
  const pending = client.tasks()
  const resume = await yielded
  await client.init(new MemoryFileSystem({ 'Other.md': after }).root, `${vaultId}-other`)
  resume()
  expect(await pending).toEqual([])
  expect(await client.tasks()).toMatchObject([{ path: 'Other.md' }])
})

it('stores notes in vault order even when later reads finish first', async () => {
  const fs = new MemoryFileSystem(numberedNotes(60))
  const gate = holdRead()
  const scan = client.init(fs.root, vaultId)
  await gate.started
  gate.release()
  await scan
  const stored = db.selectObjects('SELECT path FROM notes ORDER BY id').map((row) => row.path)
  expect(stored).toEqual(Object.keys(numberedNotes(60)))
})

it('keeps a live update across write batches while later reads are in flight', async () => {
  const fs = new MemoryFileSystem(numberedNotes(520, { 510: before }))
  const gate = holdRead()
  const scan = client.init(fs.root, vaultId)
  await gate.started
  // The visible handle still returns the older text, as in a lagging file system.
  await client.update('n-0510.md', after)
  gate.release()
  await scan
  expect(await client.search('violet')).toEqual([])
  expect(await client.search('indigo')).toMatchObject([{ path: 'n-0510.md' }])
  expect(await client.pages()).toHaveLength(520)
})

// Five tasks per note: 300 notes cross several delivery chunks. The first note
// also carries a searchable word and the last one an edit target.
function taskNotes(): Record<string, string> {
  const notes = numberedNotes(300)
  for (const path of Object.keys(notes)) {
    const index = Number(path.slice(2, 6))
    notes[path] = Array.from({ length: 5 }, (_, k) => `- [ ] task ${index}-${k}`).join('\n')
  }
  notes['n-0000.md'] += '\nneedle'
  return notes
}

// Hold the bulk task delivery at its first yield after a chunk was posted.
function atTaskChunkYield() {
  const chunks: { offset: number; tasks: { text: string }[]; done: boolean }[] = []
  let chunked = false
  const original = worker.postMessage.bind(worker)
  vi.spyOn(worker, 'postMessage').mockImplementation((data: unknown) => {
    const message = data as { type?: string }
    if (message.type === 'task-chunk') {
      chunks.push(data as (typeof chunks)[number])
      chunked = true
    }
    original(data)
  })
  const yielded = Promise.withResolvers<() => void>()
  const post = MessagePort.prototype.postMessage
  let held = false
  vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
    this: MessagePort,
    message: unknown,
  ) {
    if (chunked && !held) {
      held = true
      yielded.resolve(() => post.call(this, message))
      return
    }
    post.call(this, message)
  })
  return { chunks, yielded: yielded.promise }
}

it('delivers a large planner snapshot in bounded ordered chunks and small ones whole', async () => {
  await client.init(new MemoryFileSystem(taskNotes()).root, vaultId)
  const posted: { type?: string; tasks?: unknown[] }[] = []
  const original = worker.postMessage.bind(worker)
  vi.spyOn(worker, 'postMessage').mockImplementation((data: unknown) => {
    posted.push(data as (typeof posted)[number])
    original(data)
  })
  const tasks = await client.tasks()
  const chunks = posted.filter((message) => message.type === 'task-chunk')
  expect(tasks).toHaveLength(1500)
  expect(chunks.length).toBeGreaterThan(1)
  for (const { tasks: part } of chunks) expect(part!.length).toBeLessThanOrEqual(2048)
  expect(tasks.map((task) => task.text).slice(0, 7)).toEqual([
    'task 0-0',
    'task 0-1',
    'task 0-2',
    'task 0-3',
    'task 0-4',
    'task 1-0',
    'task 1-1',
  ])
  expect(tasks.at(-1)).toMatchObject({ path: 'n-0299.md', text: 'task 299-4' })
  expect((await client.pages()).flatMap((page) => page.tasks)).toEqual(tasks)

  await client.init(
    new MemoryFileSystem({ 'Small.md': '- [ ] one\n- [ ] two' }).root,
    `${vaultId}-s`,
  )
  posted.length = 0
  expect(await client.tasks()).toHaveLength(2)
  expect(posted.map((message) => message.type)).toEqual(['response'])
})

it('answers search between task chunks and publishes the snapshot whole', async () => {
  await client.init(new MemoryFileSystem(taskNotes()).root, vaultId)
  const { chunks, yielded } = atTaskChunkYield()
  let finished = false
  const pending = client.tasks().then((rows) => {
    finished = true
    return rows
  })
  const resume = await yielded
  expect(chunks).toHaveLength(1)
  expect(await client.search('needle')).toMatchObject([{ path: 'n-0000.md' }])
  expect(finished).toBe(false)
  resume()
  const tasks = await pending
  expect(tasks).toHaveLength(1500)
  expect(tasks.map((task) => task.text)).toEqual(
    Array.from({ length: 1500 }, (_, i) => `task ${Math.floor(i / 5)}-${i % 5}`),
  )
})

it('keeps one revision when an edit lands between task chunks', async () => {
  await client.init(new MemoryFileSystem(taskNotes()).root, vaultId)
  const { yielded } = atTaskChunkYield()
  const pending = client.tasks()
  const resume = await yielded
  await client.update('n-0299.md', '- [x] edited')
  resume()
  const old = await pending
  expect(old).toHaveLength(1500)
  expect(old.at(-1)).toMatchObject({ text: 'task 299-4', checked: false })
  const fresh = await client.tasks()
  expect(fresh).toHaveLength(1496)
  expect(fresh.at(-1)).toMatchObject({ path: 'n-0299.md', text: 'edited', checked: true })
})

it('drops a partly delivered snapshot when the vault changes mid-delivery', async () => {
  await client.init(new MemoryFileSystem(taskNotes()).root, vaultId)
  const { chunks, yielded } = atTaskChunkYield()
  const pending = client.tasks()
  const resume = await yielded
  expect(chunks).toHaveLength(1)
  await client.init(new MemoryFileSystem({ 'Other.md': after }).root, `${vaultId}-other`)
  resume()
  expect(await pending).toEqual([])
  expect(await client.tasks()).toMatchObject([{ path: 'Other.md', text: 'indigo' }])
})

it('never discards a locked cache as corruption', async () => {
  openFailure = Object.assign(new Error('locked'), { resultCode: 5 })
  await expect(client.init(new MemoryFileSystem().root, vaultId)).rejects.toThrow('locked')
  expect(unlink).not.toHaveBeenCalled()
})
