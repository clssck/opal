/// <reference types="bun" />
import { afterEach, expect, test, vi } from 'bun:test'
import type { Vault } from 'obsidian'
import { VaultWordIndex } from '../src/wordIndex'

class FakeFile {
  constructor(
    public path: string,
    public text: string,
  ) {}

  get extension() {
    return this.path.slice(this.path.lastIndexOf('.') + 1)
  }
}

type VaultEvent = 'create' | 'modify' | 'delete' | 'rename'
type VaultEntry = FakeFile | { path: string }
type Listener = (file: VaultEntry, oldPath: string) => void

class FakeVault {
  private readonly files = new Map<string, FakeFile>()
  private readonly listeners = new Set<{ event: VaultEvent; listener: Listener }>()
  private readonly held = new Map<string, (text: string) => Promise<string>>()
  readonly reads: string[] = []

  getMarkdownFiles() {
    return [...this.files.values()].filter((file) => file.extension.toLowerCase() === 'md')
  }

  getFileByPath(path: string) {
    return this.files.get(path) ?? null
  }

  on(event: VaultEvent, listener: Listener) {
    const ref = { event, listener }
    this.listeners.add(ref)
    return ref
  }

  offref(ref: { event: VaultEvent; listener: Listener }) {
    this.listeners.delete(ref)
  }

  cachedRead(file: FakeFile) {
    this.reads.push(file.path)
    const hold = this.held.get(file.path)
    this.held.delete(file.path)
    return hold ? hold(file.text) : Promise.resolve(file.text)
  }

  holdRead(path: string) {
    const { promise: release, resolve } = Promise.withResolvers<void>()
    this.held.set(path, (text) => release.then(() => text))
    return () => resolve()
  }

  create(path: string, text: string) {
    const file = new FakeFile(path, text)
    this.files.set(path, file)
    this.emit('create', file)
    return file
  }

  modify(file: FakeFile, text: string) {
    file.text = text
    this.emit('modify', file)
  }

  rename(file: FakeFile, path: string) {
    const oldPath = file.path
    this.move(file, path)
    this.emit('rename', file, oldPath)
  }

  delete(file: FakeFile) {
    this.files.delete(file.path)
    this.emit('delete', file)
  }

  createFolder(path: string, fileName: string, text: string) {
    const file = new FakeFile(`${path}/${fileName}`, text)
    this.files.set(file.path, file)
    this.emit('create', { path })
    return file
  }

  renameFolder(oldPath: string, path: string) {
    for (const file of this.files.values()) {
      if (file.path.startsWith(`${oldPath}/`)) {
        this.move(file, path + file.path.slice(oldPath.length))
      }
    }
    this.emit('rename', { path }, oldPath)
  }

  deleteFolder(path: string) {
    for (const file of this.files.values()) {
      if (file.path.startsWith(`${path}/`)) this.files.delete(file.path)
    }
    this.emit('delete', { path })
  }

  private move(file: FakeFile, path: string) {
    this.files.delete(file.path)
    file.path = path
    this.files.set(path, file)
  }

  private emit(event: VaultEvent, file: VaultEntry, oldPath = file.path) {
    for (const ref of this.listeners) {
      if (ref.event === event) ref.listener(file, oldPath)
    }
  }
}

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
