/// <reference types="bun" />
import { type DvPage, evaluate, parseDql } from '@opal/core/dataview'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { TFile, Vault } from 'obsidian'
import { DataviewIndex } from '../src/dataviewIndex'
import { FakeVault } from './fakeVault'

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const indexes: DataviewIndex[] = []

afterEach(() => {
  for (const index of indexes.splice(0)) index.stop()
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const snapshots: (readonly DvPage[])[] = []
  const index = new DataviewIndex(vault as unknown as Vault, (pages) => {
    snapshots.push(pages)
  })
  indexes.push(index)
  return { vault, index, snapshots }
}

/** Makes `cachedRead` of these paths fail with EIO until the entry is removed. */
function failReads(vault: FakeVault, failing: Set<string>) {
  const read = vault.cachedRead.bind(vault)
  vault.cachedRead = (file) => {
    if (!failing.has(file.path)) return read(file)
    vault.reads.push(file.path)
    return Promise.reject(new Error('EIO'))
  }
}

const taskTexts = (pages: readonly DvPage[] | undefined) =>
  pages?.flatMap((page) => page.tasks.map((task) => task.text))

test('an edit whose read fails is retried instead of leaving the old revision published', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '- [ ] Old')
  index.start()
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))).toEqual(['Old'])

  const failing = new Set([file.path])
  failReads(vault, failing)
  vault.modify(file, '- [ ] New')
  await vi.advanceTimersByTimeAsync(50)
  expect(taskTexts(snapshots.at(-1))).toEqual(['Old'])

  failing.clear()
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))).toEqual(['New'])
})

// The failed read runs at 32 ms and retries at 132 ms. A rename queued
// within the preceding batch window must not consume the retry.
test.each([45, 100, 120, 132, 160])(
  'a rename at %i ms preserves the pending revision after a failed read',
  async (delay) => {
    const { vault, index, snapshots } = fixture()
    const file = vault.create('Note.md', '- [ ] old')
    index.start()
    await vi.runAllTimersAsync()
    const failing = new Set([file.path])
    failReads(vault, failing)
    vault.modify(file, '- [ ] new')
    await vi.advanceTimersByTimeAsync(40)
    expect(vault.reads).toEqual(['Note.md', 'Note.md'])
    failing.clear()
    await vi.advanceTimersByTimeAsync(delay - 40)
    vault.rename(file, 'Moved/Note.md')
    await vi.runAllTimersAsync()

    expect(snapshots.at(-1)?.map((page) => page.path)).toEqual(['Moved/Note.md'])
    expect(taskTexts(snapshots.at(-1))).toEqual(['new'])
    expect(vault.reads).toHaveLength(3)
  },
)

test('a retry queued before an editor update cannot replace that update with disk text', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('A.md', '- [ ] old')
  index.start()
  await vi.runAllTimersAsync()
  const failing = new Set([file.path])
  failReads(vault, failing)
  vault.modify(file, '- [ ] disk')
  await vi.advanceTimersByTimeAsync(50)
  expect(vault.reads).toEqual(['A.md', 'A.md'])
  failing.clear()
  index.edited(file as unknown as TFile, '- [ ] unsaved')
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))).toEqual(['unsaved'])
  vault.modify(file, '- [ ] saved later')
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))).toEqual(['saved later'])
})

test('a note whose first read fails appears once it can be read', async () => {
  const { vault, index, snapshots } = fixture()
  vault.create('Good.md', '- [ ] Good')
  const locked = vault.create('Locked.md', '- [ ] Locked')
  const failing = new Set([locked.path])
  failReads(vault, failing)
  index.start()
  await vi.advanceTimersByTimeAsync(50)
  failing.clear()
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))?.sort()).toEqual(['Good', 'Locked'])
})

test('a permanently unreadable note is retried a bounded number of times and keeps its last good revision', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '- [ ] Last good')
  index.start()
  await vi.runAllTimersAsync()
  failReads(vault, new Set([file.path]))
  vault.modify(file, '- [ ] Never readable')
  await vi.runAllTimersAsync()
  expect(vault.reads.filter((path) => path === file.path).length).toBeLessThanOrEqual(5)
  expect(taskTexts(snapshots.at(-1))).toEqual(['Last good'])

  // A later change starts a fresh series of attempts.
  const reads = vault.reads.length
  vault.modify(file, '- [ ] Still unreadable')
  await vi.runAllTimersAsync()
  expect(vault.reads.length).toBeGreaterThan(reads)
})

test('stopping discards an unsaved editor revision queued before the index restarts', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '- [ ] Disk')
  index.start()
  await vi.runAllTimersAsync()
  index.edited(file as unknown as TFile, '- [ ] Unsaved')
  index.stop()
  index.start()
  await vi.runAllTimersAsync()
  expect(taskTexts(snapshots.at(-1))).toEqual(['Disk'])
})

test('Dataview backlinks follow edits, source moves and deletion without rereading unchanged notes', async () => {
  const { vault, index, snapshots } = fixture()
  const alpha = vault.create('Alpha.md', 'See [[Target]]')
  vault.create('Target.md', '')
  const other = vault.create('Other.md', '')
  index.start()
  await vi.runAllTimersAsync()
  const inlinks = () => {
    const result = evaluate(
      parseDql('LIST WITHOUT ID file.path FROM [[Target]] SORT file.path'),
      snapshots.at(-1)!,
      'Target.md',
    )
    return result.kind === 'list' ? result.items : result
  }
  expect(inlinks()).toEqual(['Alpha.md'])

  vault.modify(other, 'Also [[Target]]')
  await vi.runAllTimersAsync()
  expect(inlinks()).toEqual(['Alpha.md', 'Other.md'])

  vault.modify(alpha, 'Link removed')
  await vi.runAllTimersAsync()
  expect(inlinks()).toEqual(['Other.md'])

  vault.rename(other, 'Moved/Other.md')
  await vi.runAllTimersAsync()
  expect(inlinks()).toEqual(['Moved/Other.md'])

  vault.delete(other)
  await vi.runAllTimersAsync()
  expect(inlinks()).toEqual([])
  expect(vault.reads).toEqual(['Alpha.md', 'Target.md', 'Other.md', 'Other.md', 'Alpha.md'])
})
