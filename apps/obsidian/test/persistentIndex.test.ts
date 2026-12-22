/// <reference types="bun" />
import { evaluate, parseDql, type DvPage } from '@opal/core/dataview'
import { afterAll, afterEach, beforeAll, beforeEach, expect, test, vi } from 'bun:test'
import type { TFile, Vault } from 'obsidian'
import { DataviewIndex } from '../src/dataviewIndex'
import { watchIndexCache, type CacheRecord, type IndexCache } from '../src/indexCache'
import { VaultWordIndex } from '../src/wordIndex'
import { FakeVault } from './fakeVault'

// Like IndexedDB, return independent structured clones in key order. A held
// read owns its snapshot even when the next generation has already saved data.
class Store implements IndexCache {
  readonly rows = new Map<string, CacheRecord>()
  hold?: Promise<void>
  backpressure?: Promise<void>
  async load(accept: (records: CacheRecord[]) => boolean) {
    const rows = structuredClone([...this.rows.values()]).sort((a, b) =>
      a.path.localeCompare(b.path),
    )
    if (this.hold) await this.hold
    for (const row of rows) if (!accept([row])) break
  }
  put(row: CacheRecord) {
    this.rows.set(row.path, structuredClone(row))
  }
  remove(path: string) {
    if (path.endsWith('/')) {
      for (const key of this.rows.keys()) if (key.startsWith(path)) this.rows.delete(key)
    } else this.rows.delete(path)
  }
  async flush() {}
}

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const active: (DataviewIndex | VaultWordIndex)[] = []
beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  for (const index of active.splice(0)) index.stop()
  vi.useRealTimers()
})

function fixture() {
  const vault = new FakeVault()
  const pages = new Store()
  const words = new Store()
  const host = vault as unknown as Vault
  const add = (path: string, text: string) =>
    Object.assign(vault.create(path, text), { stat: { ctime: 1, mtime: 2, size: text.length } })
  function start(beforeLayout?: () => void) {
    let layout!: () => void
    const unwatch = watchIndexCache(host, [pages, words], {
      onLayoutReady(callback) {
        layout = callback
      },
    })
    beforeLayout?.()
    layout()
    const snapshots: (readonly DvPage[])[] = []
    const index = new DataviewIndex(host, (rows) => snapshots.push(rows), pages)
    const model = new VaultWordIndex(host, words)
    active.push(index, model)
    index.start()
    model.start()
    return {
      index,
      model,
      snapshots,
      stop() {
        unwatch()
        index.stop()
        model.stop()
        vault.reads.length = 0
      },
    }
  }
  return { vault, add, pages, words, start }
}

test('warm queries, deferred lists, CSV dependencies and word ranking survive a new plugin instance', async () => {
  const { add, start, vault } = fixture()
  const task = add(
    'Z/Plan.md',
    '---\nday: 2025-03-01\nrank: 4\n---\n# Aim\n- [ ] Plan [[Alpha]]\n  - Child [v:: 9]\nweekly project review. Report report.\n```dataview\nTABLE FROM csv("rows.csv")\n```',
  )
  add('Alpha.md', '- [x] Complete\nweekly project research.\n`rejected`\n')
  add('Blank.md', '')
  const csv = vault.create('Z/rows.csv', 'value\n1')
  const cold = start()
  await vi.runAllTimersAsync()
  const before = cold.snapshots.at(-1)!
  const ranking = await cold.model.complete(['weekly', 'project'], 're', 5)
  expect(ranking).toContain('review')
  expect(ranking).not.toContain('rejected')
  cold.stop()
  vault.modify(csv, 'value\n2')
  const warm = start()
  await vi.runAllTimersAsync()
  const after = warm.snapshots.at(-1)!
  expect(vault.reads).toEqual(['Z/rows.csv'])
  for (const query of [
    'TASK',
    'TABLE file.lists.text, file.inlinks, file.outlinks, day, rank SORT file.name',
  ]) {
    const ast = parseDql(query)
    expect(evaluate(ast, after)).toEqual(evaluate(ast, before))
  }
  expect(after.find((page) => page.csv)?.csv).toEqual([{ value: '2' }])
  expect(await warm.model.complete(['weekly', 'project'], 're', 5)).toEqual(ranking)
  vault.delete(task)
  await vi.runAllTimersAsync()
  expect(await warm.model.complete(['weekly', 'project'], 're', 5)).not.toContain('review')
  expect(warm.snapshots.at(-1)?.map((page) => page.path)).toEqual(['Alpha.md', 'Blank.md'])
})

test('only new, renamed, changed or invalid rows are read; deleted notes cannot reappear', async () => {
  const { add, start, vault, pages, words } = fixture()
  for (let i = 0; i < 30; i++) add(`Same${i}.md`, `- [ ] Item ${i}`)
  const modified = add('Modified.md', '- [ ] old')
  const replaced = add('Replaced.md', '- [ ] old')
  const grown = add('Grown.md', '- [ ] old')
  const moved = add('Moved.md', '- [ ] Moved')
  const deleted = add('Deleted.md', '- [ ] Ghost')
  add('Broken.md', '- [ ] Recover')
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  vault.modify(modified, '- [ ] new')
  modified.stat.mtime++
  vault.modify(replaced, '- [ ] now')
  replaced.stat.ctime++
  vault.modify(grown, '- [ ] longer')
  grown.stat.size = grown.text.length
  vault.rename(moved, 'Moved/Child.md')
  vault.delete(deleted)
  add('Added.md', '- [ ] Added')
  pages.rows.get('Broken.md')!.data = { tasks: [null] }
  words.rows.delete('Broken.md')
  const warm = start()
  await vi.runAllTimersAsync()
  expect([...new Set(vault.reads)].sort()).toEqual([
    'Added.md',
    'Broken.md',
    'Grown.md',
    'Modified.md',
    'Moved/Child.md',
    'Replaced.md',
  ])
  const tasks = warm.snapshots.at(-1)!.flatMap((page) => page.tasks)
  expect(tasks.filter((task) => !task.text.startsWith('Item')).map((task) => task.text)).toEqual([
    'Added',
    'Recover',
    'longer',
    'new',
    'Moved',
    'now',
  ])
  expect(tasks.find((task) => task.text === 'Moved')?.path).toBe('Moved/Child.md')
  expect(await warm.model.complete([], 'gh', 5)).toEqual([])
  for (const store of [pages, words]) {
    expect(store.rows.has('Deleted.md')).toBe(false)
    expect(store.rows.has('Moved.md')).toBe(false)
  }
  warm.stop()
  const next = start()
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual([])
  expect(next.snapshots.at(-1)?.flatMap((page) => page.tasks)).toEqual(tasks)
})

test('an editor buffer beats a delayed restore but is never persisted as disk state', async () => {
  const { add, start, pages, vault } = fixture()
  const file = add('Note.md', '- [ ] Disk')
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  const gate = Promise.withResolvers<void>()
  pages.hold = gate.promise
  const warm = start()
  warm.index.edited(file as unknown as TFile, '- [ ] Unsaved')
  gate.resolve()
  await vi.runAllTimersAsync()
  expect(warm.snapshots.flatMap((rows) => rows.map((page) => page.tasks[0].text))).toEqual([
    'Unsaved',
  ])
  warm.stop()
  pages.hold = undefined
  const fresh = start()
  await vi.runAllTimersAsync()
  expect(fresh.snapshots.at(-1)?.[0].tasks[0].text).toBe('Disk')
  expect(vault.reads).toEqual([])
})

test.each([0, 1])(
  'a stat change during shared read %i cannot stamp old text as current',
  async (offset) => {
    const { add, start, vault } = fixture()
    const notes = [add('First.md', '- [ ] peach'), add('Second.md', '- [ ] peach')]
    const release = vault.holdRead(notes[0].path)
    const cold = start()
    await vi.runAllTimersAsync()
    const changed = notes[offset]
    // The host updates the TFile before dispatching its modify event.
    changed.text = '- [ ] apple'
    changed.stat.mtime++
    release()
    await vi.runAllTimersAsync()
    expect(cold.snapshots.at(-1)?.[offset].tasks[0].text).toBe('apple')
    cold.stop()
    const warm = start()
    await vi.runAllTimersAsync()
    expect(warm.snapshots.at(-1)?.[offset].tasks[0].text).toBe('apple')
    expect(await warm.model.complete([], 'ap', 5)).toEqual(['apple'])
    expect(vault.reads).toEqual([])
  },
)

test('a slow cache writer bounds scan progress without losing edits or the tail of the vault', async () => {
  const { add, start, pages, words, vault } = fixture()
  const first = add('First.md', '- [ ] old')
  for (let i = 0; i < 40; i++) add(`More${i}.md`, `- [ ] item ${i}`)
  const gate = Promise.withResolvers<void>()
  pages.backpressure = words.backpressure = gate.promise
  const cold = start()
  await vi.runAllTimersAsync()
  expect(vault.reads.length).toBeLessThan(41)
  vault.modify(first, '- [ ] new')
  pages.backpressure = words.backpressure = undefined
  gate.resolve()
  await vi.runAllTimersAsync()
  expect(cold.snapshots.at(-1)?.[0].tasks[0].text).toBe('new')
  cold.stop()
  const warm = start()
  await vi.runAllTimersAsync()
  expect(warm.snapshots.at(-1)?.length).toBe(41)
  expect(warm.snapshots.at(-1)?.[0].tasks[0].text).toBe('new')
  expect(await warm.model.complete([], 'ne', 5)).toEqual(['new'])
  expect(vault.reads).toEqual([])
})

test.each(['pages', 'words'])(
  'same-stamp edits invalidate the stopped %s consumer',
  async (feature) => {
    const { add, start, vault } = fixture()
    const file = add('one.md', '- [ ] mango')
    const run = start()
    await vi.runAllTimersAsync()
    const paused = feature === 'pages' ? run.index : run.model
    paused.stop()
    vault.modify(file, '- [ ] melon')
    await vi.runAllTimersAsync()
    paused.start()
    await vi.runAllTimersAsync()
    expect(run.snapshots.at(-1)?.[0].tasks[0].text).toBe('melon')
    expect(await run.model.complete([], 'mel', 5)).toEqual(['melon'])
    expect(await run.model.complete([], 'man', 5)).toEqual([])
  },
)

test.each([true, false])(
  'folder replacement discards old descendants during restore: %s',
  async (during) => {
    const { add, start, pages, words, vault } = fixture()
    add('child/x.md', '- [ ] mango')
    add('child-2/x.md', '- [ ] other')
    const cold = start()
    await vi.runAllTimersAsync()
    const gate = Promise.withResolvers<void>()
    if (during) {
      cold.stop()
      pages.hold = words.hold = gate.promise
    }
    let run = during ? start() : cold
    vault.deleteFolder('child')
    if (!during) {
      await vi.runAllTimersAsync()
      run.stop()
    }
    Object.assign(vault.createFolder('child', 'x.md', '- [ ] melon'), {
      stat: { ctime: 1, mtime: 2, size: 11 },
    })
    if (!during) run = start()
    gate.resolve()
    await vi.runAllTimersAsync()
    const pagesAfter = run.snapshots.at(-1)!
    expect(pagesAfter.find((page) => page.path === 'child/x.md')?.tasks[0].text).toBe('melon')
    expect(await run.model.complete([], 'man', 5)).toEqual([])
    expect(await run.model.complete([], 'mel', 5)).toEqual(['melon'])
    expect(new Set(vault.reads)).toEqual(new Set(['child/x.md']))
  },
)

test('an observed revision mismatch followed by EIO cannot revive old data after timestamp rollback', async () => {
  const { add, start, vault } = fixture()
  const file = add('one.md', '- [ ] mango')
  file.stat.mtime = 20
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  vault.modify(file, '- [ ] melon')
  file.stat.mtime = 21
  const read = vault.cachedRead.bind(vault)
  vault.cachedRead = () => Promise.reject(new Error('EIO'))
  const broken = start()
  await vi.runAllTimersAsync()
  expect(broken.snapshots.at(-1)).toEqual([])
  broken.stop()
  file.stat.mtime = 20
  vault.cachedRead = read
  const warm = start()
  await vi.runAllTimersAsync()
  expect(warm.snapshots.at(-1)?.[0].tasks[0].text).toBe('melon')
  expect(await warm.model.complete([], 'mel', 5)).toEqual(['melon'])
})

test('invalid dependency arrays are rebuilt before publishing to task queries', async () => {
  const { add, start, pages, vault } = fixture()
  add('one.md', '- [ ] mango')
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  const data = pages.rows.get('one.md')!.data as { tasks: { dependsOn?: unknown }[] }
  data.tasks[0].dependsOn = 'bad'
  const warm = start()
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['one.md'])
  expect(warm.snapshots.at(-1)?.[0].tasks).toMatchObject([{ text: 'mango' }])
  expect(warm.snapshots.at(-1)?.[0].tasks[0].dependsOn).toBeUndefined()
})

test('boot create replay keeps hits but edits, replacements and rename swaps invalidate before layout', async () => {
  const { add, start, vault } = fixture()
  const a = add('a.md', '- [ ] ivory')
  const b = add('b.md', '- [ ] peach')
  const c = add('c.md', '- [ ] lemon')
  const d = add('d.md', '- [ ] grape')
  add('unchanged.md', '- [ ] apple')
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  const warm = start(() => {
    add('unchanged.md', '- [ ] apple')
    vault.modify(a, '- [ ] ebony')
    vault.delete(b)
    add('b.md', '- [ ] mango')
    vault.rename(c, 'tmp.md')
    vault.rename(d, 'c.md')
    vault.rename(c, 'd.md')
  })
  await vi.runAllTimersAsync()
  expect([...new Set(vault.reads)].sort()).toEqual(['a.md', 'b.md', 'c.md', 'd.md'])
  expect(warm.snapshots.at(-1)?.map((page) => page.tasks[0].text)).toEqual([
    'ebony',
    'mango',
    'grape',
    'lemon',
    'apple',
  ])
  expect(await warm.model.complete([], 'ebo', 5)).toEqual(['ebony'])
  expect(await warm.model.complete([], 'ivo', 5)).toEqual([])
})

test('same-stamp events and stop/restart invalidate in-flight restores of both indexes', async () => {
  const { add, start, pages, words, vault } = fixture()
  const note = add('Note.md', '- [ ] yellow')
  const cold = start()
  await vi.runAllTimersAsync()
  cold.stop()
  const gate = Promise.withResolvers<void>()
  pages.hold = words.hold = gate.promise
  const warm = start()
  vault.modify(note, '- [ ] violet')
  warm.stop()
  pages.hold = words.hold = undefined
  warm.index.start()
  warm.model.start()
  await vi.runAllTimersAsync()
  gate.resolve()
  await vi.runAllTimersAsync()
  expect(warm.snapshots.map((rows) => rows[0].tasks[0].text)).toEqual(['violet'])
  expect(await warm.model.complete([], 'ye', 5)).toEqual([])
  expect(await warm.model.complete([], 'vi', 5)).toEqual(['violet'])
  warm.stop()
  const fresh = start()
  await vi.runAllTimersAsync()
  expect(fresh.snapshots.at(-1)?.[0].tasks[0].text).toBe('violet')
  expect(vault.reads).toEqual([])
})
