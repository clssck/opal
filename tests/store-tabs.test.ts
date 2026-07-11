import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileStat, TFolder } from '../src/types'
import type {
  BinaryWriteData,
  ReadBinaryResult,
  ReadResult,
  VaultAdapter,
  VaultKind,
} from '../src/vault/adapter'

vi.hoisted(() => {
  const attrs = new Map<string, string>()
  const storage = new Map<string, string>()
  const style = {
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  }

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      documentElement: {
        style,
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => attrs.set(name, value),
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  })

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
  })

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    },
  })

  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: vi.fn(() => 0),
  })
})

vi.mock('../src/vault/ownership', () => ({
  createVaultOwnership: () => ({
    start: vi.fn(),
    whenActive: () => Promise.resolve(),
    isActive: () => true,
    dispose: vi.fn(),
  }),
}))

import {
  deleteEntry,
  openFile,
  openFileAtHeading,
  openVault,
  renameEntry,
  setDocContent,
  state,
} from '../src/store'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (error: unknown) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

class DeferredVaultAdapter implements VaultAdapter {
  readonly kind: VaultKind = 'opfs'
  readonly name = 'test-vault'
  readonly vaultId = `test-${Math.random()}`
  readonly root = {} as FileSystemDirectoryHandle
  readonly files = new Map<string, { content: string; stat: FileStat }>()
  readonly writes: Array<{ path: string; content: string }> = []
  readonly readCounts = new Map<string, number>()
  private readonly deferredReads = new Set<string>()
  private readonly reads = new Map<string, Deferred<ReadResult>[]>()
  private readonly renameWaiters = new Map<string, Deferred<void>>()
  private readonly renameStarted = new Set<string>()
  private readonly removeWaiters = new Map<string, Deferred<void>>()
  private readonly removeStarted = new Set<string>()

  async list(): Promise<TFolder> {
    return {
      kind: 'folder',
      path: '',
      name: this.name,
      children: [...this.files.keys()].sort().map((path) => {
        const slash = path.lastIndexOf('/')
        const name = slash === -1 ? path : path.slice(slash + 1)
        const dot = name.lastIndexOf('.')
        return {
          kind: 'file' as const,
          path,
          name,
          basename: dot > 0 ? name.slice(0, dot) : name,
          ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : '',
          stat: this.files.get(path)?.stat ?? { size: 0, mtimeMs: 0 },
        }
      }),
    }
  }

  read(path: string): Promise<ReadResult> {
    this.readCounts.set(path, (this.readCounts.get(path) ?? 0) + 1)
    if (!this.deferredReads.has(path)) {
      const file = this.files.get(path)
      if (file) return Promise.resolve({ content: file.content, stat: file.stat })
      return Promise.reject(new Error(`Not found: ${path}`))
    }

    const next = deferred<ReadResult>()
    const queue = this.reads.get(path) ?? []
    queue.push(next)
    this.reads.set(path, queue)
    return next.promise
  }

  deferRead(path: string): void {
    this.deferredReads.add(path)
  }

  async waitForPendingRead(path: string): Promise<void> {
    for (let i = 0; i < 20; i++) {
      if ((this.reads.get(path)?.length ?? 0) > 0) return
      await Promise.resolve()
    }
    throw new Error(`Read did not start for ${path}`)
  }

  resolveRead(path: string): void {
    const next = this.reads.get(path)?.shift()
    if (!next) throw new Error(`No pending read for ${path}`)
    const file = this.files.get(path)
    next.resolve({ content: file?.content ?? `stale:${path}`, stat: file?.stat ?? statFor(path) })
  }

  async readBinary(): Promise<ReadBinaryResult> {
    throw new Error('not needed')
  }

  async stat(path: string): Promise<FileStat | null> {
    return this.files.get(path)?.stat ?? null
  }

  async write(path: string, content: string): Promise<FileStat> {
    this.writes.push({ path, content })
    const stat = statFor(path, content)
    this.files.set(path, { content, stat })
    return stat
  }

  async create(path: string, content: string): Promise<FileStat> {
    return this.write(path, content)
  }

  async createBinary(_path: string, _data: BinaryWriteData): Promise<FileStat> {
    throw new Error('not needed')
  }

  async createFolder(): Promise<void> {}

  deferRename(from: string, to: string): void {
    this.renameWaiters.set(renameKey(from, to), deferred<void>())
  }

  async waitForPendingRename(from: string, to: string): Promise<void> {
    const key = renameKey(from, to)
    if (!this.renameWaiters.has(key)) throw new Error(`Rename was not deferred: ${from} -> ${to}`)
    for (let i = 0; i < 20; i++) {
      if (this.renameStarted.has(key)) return
      await Promise.resolve()
    }
    throw new Error(`Rename did not start: ${from} -> ${to}`)
  }

  resolveRename(from: string, to: string): void {
    const wait = this.renameWaiters.get(renameKey(from, to))
    if (!wait) throw new Error(`No pending rename: ${from} -> ${to}`)
    wait.resolve()
  }

  async rename(from: string, to: string): Promise<void> {
    const key = renameKey(from, to)
    const wait = this.renameWaiters.get(key)
    if (wait) {
      this.renameStarted.add(key)
      await wait.promise
      this.renameWaiters.delete(key)
    }
    const file = this.files.get(from)
    if (file) {
      this.files.delete(from)
      this.files.set(to, file)
    }
  }

  deferRemove(path: string): void {
    this.removeWaiters.set(path, deferred<void>())
  }

  async waitForPendingRemove(path: string): Promise<void> {
    if (!this.removeWaiters.has(path)) throw new Error(`Remove was not deferred: ${path}`)
    for (let i = 0; i < 20; i++) {
      if (this.removeStarted.has(path)) return
      await Promise.resolve()
    }
    throw new Error(`Remove did not start: ${path}`)
  }

  resolveRemove(path: string): void {
    const wait = this.removeWaiters.get(path)
    if (!wait) throw new Error(`No pending remove: ${path}`)
    wait.resolve()
  }

  async remove(path: string): Promise<void> {
    const wait = this.removeWaiters.get(path)
    if (wait) {
      this.removeStarted.add(path)
      await wait.promise
      this.removeWaiters.delete(path)
    }
    for (const key of [...this.files.keys()]) {
      if (key === path || key.startsWith(`${path}/`)) this.files.delete(key)
    }
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path)
  }
}

function renameKey(from: string, to: string): string {
  return `${from}\0${to}`
}

function statFor(path: string, content = path): FileStat {
  return { size: content.length, mtimeMs: path.length * 1000 + content.length }
}

async function openEmptyVault(): Promise<DeferredVaultAdapter> {
  const adapter = new DeferredVaultAdapter()
  await openVault(adapter)
  await Promise.resolve()
  return adapter
}

describe('store tab request invalidation', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renames an active read that resolves while rename is in flight', async () => {
    const adapter = await openEmptyVault()
    adapter.files.set('old.md', { content: 'old', stat: statFor('old.md', 'old') })
    adapter.deferRead('old.md')
    adapter.deferRename('old.md', 'new.md')

    const renaming = renameEntry('old.md', 'new.md')
    await adapter.waitForPendingRename('old.md', 'new.md')
    const opening = openFile('old.md')
    await adapter.waitForPendingRead('old.md')

    adapter.resolveRead('old.md')
    await opening
    expect(state.activeFile).toBe('old.md')

    adapter.resolveRename('old.md', 'new.md')
    await renaming

    expect(state.activeFile).toBe('new.md')
    expect(state.doc?.path).toBe('new.md')
    expect(state.tabs.map((tab) => tab.path)).not.toContain('old.md')
  })

  it('keeps a newer unrelated active tab active after a delayed rename finishes', async () => {
    const adapter = await openEmptyVault()
    adapter.files.set('old.md', { content: 'old', stat: statFor('old.md', 'old') })
    adapter.files.set('other.md', { content: 'other', stat: statFor('other.md', 'other') })
    adapter.deferRename('old.md', 'new.md')

    const renaming = renameEntry('old.md', 'new.md')
    await adapter.waitForPendingRename('old.md', 'new.md')
    await openFile('other.md')

    adapter.resolveRename('old.md', 'new.md')
    await renaming

    expect(state.activeFile).toBe('other.md')
    expect(state.doc?.path).toBe('other.md')
  })

  it('clears an active read that resolves while delete is in flight', async () => {
    const adapter = await openEmptyVault()
    adapter.files.set('old.md', { content: 'old', stat: statFor('old.md', 'old') })
    adapter.deferRead('old.md')
    adapter.deferRemove('old.md')

    const deleting = deleteEntry('old.md')
    await adapter.waitForPendingRemove('old.md')
    const opening = openFile('old.md')
    await adapter.waitForPendingRead('old.md')

    adapter.resolveRead('old.md')
    await opening
    expect(state.activeFile).toBe('old.md')

    adapter.resolveRemove('old.md')
    await deleting

    expect(state.activeFile).toBeNull()
    expect(state.doc).toBeNull()
    expect(state.tabs.map((tab) => tab.path)).not.toContain('old.md')
  })

  it('does not scroll the newer editor after a stale heading open resolves', async () => {
    const adapter = await openEmptyVault()
    adapter.files.set('slow.md', { content: '# Target', stat: statFor('slow.md', '# Target') })
    adapter.files.set('fast.md', { content: '# Target', stat: statFor('fast.md', '# Target') })
    adapter.deferRead('slow.md')
    vi.mocked(requestAnimationFrame).mockClear()

    const navigation = openFileAtHeading('slow.md', 'target')
    await adapter.waitForPendingRead('slow.md')
    expect(await openFile('fast.md')).toBe(true)
    const frameCallsAfterFastOpen = vi.mocked(requestAnimationFrame).mock.calls.length

    adapter.resolveRead('slow.md')
    await navigation

    expect(state.activeFile).toBe('fast.md')
    expect(requestAnimationFrame).toHaveBeenCalledTimes(frameCallsAfterFastOpen)
  })

  it('renames an active edited note without rereading or resurrecting the old path', async () => {
    const adapter = await openEmptyVault()
    adapter.files.set('old.md', { content: 'old', stat: statFor('old.md', 'old') })

    await openFile('old.md')
    setDocContent('edited')
    await renameEntry('old.md', 'new.md')

    expect(adapter.writes).toContainEqual({ path: 'old.md', content: 'edited' })
    expect(adapter.readCounts.get('new.md') ?? 0).toBe(0)
    expect(adapter.files.get('new.md')?.content).toBe('edited')
    expect(adapter.files.has('old.md')).toBe(false)
    expect(state.activeFile).toBe('new.md')
    expect(state.doc?.path).toBe('new.md')
    expect(state.doc?.content).toBe('edited')
    expect(state.doc?.dirty).toBe(false)
    expect(state.tabs.map((tab) => tab.path)).toContain('new.md')
    expect(state.tabs.map((tab) => tab.path)).not.toContain('old.md')
  })
})
