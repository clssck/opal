/// <reference types="bun" />
import type { DvPage } from '@opal/core/dataview'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { Vault } from 'obsidian'
import { DataviewIndex } from '../src/dataviewIndex'
import { VaultWordIndex } from '../src/wordIndex'
import { FakeVault } from './fakeVault'

const indexes: DataviewIndex[] = []

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

afterEach(() => {
  for (const index of indexes.splice(0)) index.stop()
  vi.useRealTimers()
})

function fixture(count: number) {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const snapshots: (readonly DvPage[])[] = []
  const index = new DataviewIndex(vault as unknown as Vault, (pages) => {
    snapshots.push(pages)
  })
  indexes.push(index)
  const notes = Array.from({ length: count }, (_, i) =>
    vault.create(`Note ${String(i).padStart(2, '0')}.md`, `- [ ] Task ${i}`),
  )
  return { vault, index, snapshots, notes }
}

/** Counts reads that have started but not yet settled. */
function trackConcurrency(vault: FakeVault) {
  const read = vault.cachedRead.bind(vault)
  const state = { active: 0, peak: 0 }
  vault.cachedRead = (file) => {
    state.peak = Math.max(state.peak, ++state.active)
    return read(file).finally(() => state.active--)
  }
  return state
}

const texts = (pages: readonly DvPage[] | undefined) =>
  pages?.flatMap((page) => page.tasks.map((task) => task.text))

test('word completion and Dataview share the cold disk pass, not unsaved editor text', async () => {
  const { vault, index, snapshots, notes } = fixture(40)
  notes[2].text = '- [ ] pangolin'
  const first = vault.holdRead(notes[0].path)
  const words = new VaultWordIndex(vault as unknown as Vault)
  try {
    words.start()
    index.start()
    await vi.runAllTimersAsync()
    expect(vault.reads).toHaveLength(9)
    index.edited(notes[2] as never, '- [ ] parrot')
    first()
    await vi.runAllTimersAsync()
    expect(vault.reads).toHaveLength(40)
    expect(await words.complete([], 'pa', 10)).toEqual(['pangolin'])
    expect(texts(snapshots.at(-1))?.[2]).toBe('parrot')
    vault.modify(notes[2], '- [ ] panther')
    await vi.runAllTimersAsync()
    expect(await words.complete([], 'pa', 10)).toEqual(['panther'])
    expect(texts(snapshots.at(-1))?.[2]).toBe('panther')
  } finally {
    first()
    words.stop()
  }
})

test('queued shared reads never cross a modification, rename, or stop and restart', async () => {
  const { vault, index, notes, snapshots } = fixture(12)
  const words = new VaultWordIndex(vault as unknown as Vault)
  const first = vault.holdRead(notes[0].path)
  try {
    index.start()
    words.start()
    await vi.runAllTimersAsync()
    vault.modify(notes[3], '- [ ] bluejay')
    vault.rename(notes[3], 'Zebra.md')
    vault.delete(notes[4])
    words.stop()
    notes[5].text = '- [ ] blackbird'
    words.start()
    first()
    await vi.runAllTimersAsync()
    const pages = snapshots.at(-1)!
    expect(pages).toHaveLength(11)
    expect(pages.at(-1)).toMatchObject({ path: 'Zebra.md', tasks: [{ text: 'bluejay' }] })
    expect((await words.complete([], 'bl', 10)).sort()).toEqual(['blackbird', 'bluejay'])
  } finally {
    first()
    words.stop()
  }
})

test('a cancelled scheduler continuation cannot drain a restarted scan', async () => {
  const { index, vault, snapshots } = fixture(1)
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'scheduler')
  const turns: (() => void)[] = []
  Object.defineProperty(globalThis, 'scheduler', {
    configurable: true,
    value: {
      yield() {
        const turn = Promise.withResolvers<void>()
        turns.push(turn.resolve)
        return turn.promise
      },
    },
  })
  try {
    index.start()
    index.stop()
    index.start()
    turns.shift()!()
    await vi.runAllTimersAsync()
    expect(vault.reads).toEqual([])
    turns.shift()!()
    await vi.runAllTimersAsync()
    expect(texts(snapshots.at(-1))).toEqual(['Task 0'])
    expect(vault.reads).toHaveLength(1)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'scheduler', previous)
    else Reflect.deleteProperty(globalThis, 'scheduler')
  }
})

test('a cold scan overlaps a bounded number of reads and still publishes everything once, in order', async () => {
  const { vault, index, snapshots } = fixture(30)
  const state = trackConcurrency(vault)
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.runAllTimersAsync()
  // The held read plus the eight reads queued behind it.
  expect(vault.reads).toHaveLength(9)
  expect(state.peak).toBe(9)
  expect(snapshots).toEqual([])

  first()
  await vi.runAllTimersAsync()
  expect(state.peak).toBe(9)
  expect(vault.reads).toHaveLength(30)
  expect(new Set(vault.reads).size).toBe(30)
  expect(texts(snapshots.at(-1))).toEqual(Array.from({ length: 30 }, (_, i) => `Task ${i}`))
})

test('discarded disk reads still count against the speculative window', async () => {
  const { vault, index, snapshots, notes } = fixture(30)
  const state = trackConcurrency(vault)
  const first = vault.holdRead(notes[0].path)
  const removed = notes.slice(1, 9)
  const release = removed.map((note) => vault.holdRead(note.path))
  index.start()
  await vi.runAllTimersAsync()
  for (const note of removed) vault.delete(note)
  first()
  await vi.runAllTimersAsync()
  expect(state.peak).toBe(9)
  expect(snapshots.at(-1)).toHaveLength(22)
  for (const resume of release) resume()
  await vi.runAllTimersAsync()
  expect(state.active).toBe(0)
})

test('an event for a note whose read is already in flight discards that read', async () => {
  const { vault, index, snapshots, notes } = fixture(12)
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.runAllTimersAsync()
  expect(vault.reads).toContain('Note 03.md')

  vault.modify(notes[3], '- [ ] Edited 3')
  first()
  await vi.runAllTimersAsync()
  expect(texts(snapshots.at(-1))?.[3]).toBe('Edited 3')
  expect(vault.reads.filter((path) => path === 'Note 03.md')).toHaveLength(2)
  expect(vault.reads.filter((path) => path === 'Note 04.md')).toHaveLength(1)
})

test('read-ahead never resurrects a note deleted or renamed while its read was in flight', async () => {
  const { vault, index, snapshots, notes } = fixture(12)
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.runAllTimersAsync()

  vault.delete(notes[3])
  vault.rename(notes[4], 'Moved/Four.md')
  vault.modify(notes[5], '- [ ] Edited 5')
  vault.rename(notes[5], 'Moved/Five.md')
  first()
  await vi.runAllTimersAsync()

  const pages = snapshots.at(-1)!
  expect(pages).toHaveLength(11)
  expect(pages.map((page) => page.path)).not.toContain('Note 03.md')
  expect(pages.find((page) => page.path === 'Moved/Four.md')?.tasks[0].text).toBe('Task 4')
  expect(pages.find((page) => page.path === 'Moved/Five.md')?.tasks[0].text).toBe('Edited 5')
  expect(pages.some((page) => page.path === 'Note 04.md' || page.path === 'Note 05.md')).toBe(false)
})

test('an unsaved editor revision beats a read-ahead that was already in flight', async () => {
  const { vault, index, snapshots, notes } = fixture(10)
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.runAllTimersAsync()
  index.edited(notes[2] as never, '- [ ] Unsaved 2')
  first()
  await vi.runAllTimersAsync()
  expect(texts(snapshots.at(-1))?.[2]).toBe('Unsaved 2')
})

test('a stopped scan does not leak read-ahead results into the restarted index', async () => {
  const { vault, index, snapshots, notes } = fixture(12)
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.runAllTimersAsync()
  index.stop()
  // No listener is attached while stopped, so only a fresh read can observe this.
  notes[3].text = '- [ ] Changed while stopped'
  index.start()
  first()
  await vi.runAllTimersAsync()
  expect(texts(snapshots.at(-1))?.[3]).toBe('Changed while stopped')
  expect(vault.reads.filter((path) => path === 'Note 03.md')).toHaveLength(2)
})

test('a failed read-ahead is retried and does not block later notes', async () => {
  const { vault, index, snapshots } = fixture(12)
  const read = vault.cachedRead.bind(vault)
  let failing = true
  vault.cachedRead = (file) => {
    if (!failing || file.path !== 'Note 02.md') return read(file)
    vault.reads.push(file.path)
    return Promise.reject(new Error('EIO'))
  }
  const first = vault.holdRead('Note 00.md')
  index.start()
  await vi.advanceTimersByTimeAsync(50)
  first()
  await vi.advanceTimersByTimeAsync(50)
  // The unreadable note is left out of the partial publish; the others are not held back.
  expect(snapshots.at(-1)).toHaveLength(11)
  expect(vault.reads.filter((path) => path === 'Note 11.md')).toHaveLength(1)

  failing = false
  await vi.runAllTimersAsync()
  expect(texts(snapshots.at(-1))).toEqual(Array.from({ length: 12 }, (_, i) => `Task ${i}`))
})

test('a burst of live edits overlaps a bounded number of reads', async () => {
  const { vault, index, snapshots, notes } = fixture(40)
  index.start()
  await vi.runAllTimersAsync()
  const reads = vault.reads.length
  const state = trackConcurrency(vault)
  const hold = vault.holdRead(notes[0].path)
  notes.forEach((note, i) => {
    vault.modify(note, `- [ ] Edited ${i}`)
  })
  await vi.runAllTimersAsync()
  expect(state.peak).toBe(9)
  hold()
  await vi.runAllTimersAsync()
  expect(vault.reads.length - reads).toBe(40)
  expect(texts(snapshots.at(-1))).toEqual(Array.from({ length: 40 }, (_, i) => `Edited ${i}`))
})
