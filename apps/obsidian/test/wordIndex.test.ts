/// <reference types="bun" />
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { Vault } from 'obsidian'
import { VaultWordIndex } from '../src/wordIndex'
import { FakeVault } from './fakeVault'

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const indexes: VaultWordIndex[] = []

afterEach(() => {
  for (const index of indexes.splice(0)) index.stop()
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const index = new VaultWordIndex(vault as unknown as Vault)
  indexes.push(index)
  return { vault, index }
}

test('starts in the background and ranks the available Markdown by phrase context', async () => {
  const { vault, index } = fixture()
  vault.create('ranking.md', 'weekly project review. Report report report.')
  vault.create('ignored.txt', 'requisite requisite requisite requisite')
  vault.create('slow.MD', 'remark')
  const slow = vault.holdRead('slow.MD')

  index.start()
  index.start()
  expect(vault.reads).toEqual([])
  expect(await index.complete([], 're', 5)).toEqual([])
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['ranking.md', 'slow.MD'])
  expect(await index.complete([], 're', 5)).toEqual(['report', 'review'])
  expect(await index.complete(['weekly', 'project'], 're', 1)).toEqual(['review'])
  expect(await index.complete(['weekly', 'project'], '', 1)).toEqual(['review'])
  slow()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'rema', 5)).toEqual(['remark'])
})

test('does not publish a stale read when a note is modified again before it resolves', async () => {
  const { vault, index } = fixture()
  const file = vault.create('animals.md', 'pangolin')
  index.start()
  await vi.runAllTimersAsync()
  const before = vault.holdRead(file.path)
  vault.modify(file, 'panda')
  await vi.runAllTimersAsync()
  const latest = vault.holdRead(file.path)
  vault.modify(file, 'parrot')
  vault.modify(file, 'panther')
  before()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'pa', 10)).toEqual(['pangolin'])
  latest()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'pa', 10)).toEqual(['panther'])
})

test('tracks moves across the Markdown extension and a reused path after deletion', async () => {
  const { vault, index } = fixture()
  const file = vault.create('note.md', 'zebra')
  index.start()
  await vi.runAllTimersAsync()
  vault.rename(file, 'moved/note.md')
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ze', 10)).toEqual(['zebra'])
  vault.rename(file, 'moved/note.txt')
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ze', 10)).toEqual([])
  vault.modify(file, 'zeppelin')
  vault.rename(file, 'note.md')
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ze', 10)).toEqual(['zeppelin'])

  const old = vault.holdRead(file.path)
  vault.modify(file, 'zeolite')
  await vi.runAllTimersAsync()
  vault.delete(file)
  vault.create('note.md', 'zenith')
  old()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ze', 10)).toEqual(['zenith'])
})

test('reconciles nested folder moves and deletes without rereading unaffected files', async () => {
  const { vault, index } = fixture()
  vault.create('new-sibling/keep.md', 'lavender')
  index.start()
  await vi.runAllTimersAsync()
  const file = vault.createFolder('old', 'sub/first.md', 'larkspur')
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'la', 10)).toEqual(['larkspur', 'lavender'])

  const old = vault.holdRead(file.path)
  vault.modify(file, 'labrador')
  await vi.runAllTimersAsync()
  vault.renameFolder('old', 'new')
  vault.modify(file, 'labyrinth')
  old()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'la', 10)).toEqual(['labyrinth', 'lavender'])

  vault.deleteFolder('new')
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'la', 10)).toEqual(['lavender'])
  expect(vault.reads.filter((path) => path === 'new-sibling/keep.md')).toHaveLength(1)
})

test('stop cancels scheduled work and discards a pending read across restart', async () => {
  const { vault, index } = fixture()
  const file = vault.create('nature.md', 'carnation')
  index.start()
  index.stop()
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual([])

  const slow = vault.holdRead(file.path)
  index.start()
  await vi.runAllTimersAsync()
  index.stop()
  vault.modify(file, 'camellia')
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['nature.md'])
  expect(await index.complete([], 'ca', 10)).toEqual([])

  index.start()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ca', 10)).toEqual(['camellia'])
  slow()
  await vi.runAllTimersAsync()
  expect(await index.complete([], 'ca', 10)).toEqual(['camellia'])
  index.stop()
  index.stop()
  expect(await index.complete([], 'ca', 10)).toEqual([])
})
