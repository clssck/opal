import { describe, expect, it } from 'vitest'
import {
  EMPTY_DISCOVERY_TREE,
  EMPTY_PURE_DISCOVERY_TREE,
  reduceDiscoveryTree,
  reduceDiscoveryTreePure,
  treeFromDiscovery,
} from '../src/tree'
import type { TFolder } from '../src/types'
import type { DiscoveryEvent } from '../src/vault/adapter'
import { discover, walkFiles } from '../src/vault/walk'
import { syntheticDiscoveryEvents } from './fixtures/discovery'
import { MemoryFileSystem } from './fixtures/filesystem'

async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
  const values: T[] = []
  for await (const value of iterable) values.push(value)
  return values
}

describe('discover', () => {
  it('emits sorted, bounded batches with every parent before its children', async () => {
    const fs = new MemoryFileSystem({
      'z10.md': 'ten',
      Beta: { 'z.md': 'z', 'a.md': 'a' },
      alpha: { 'child.md': 'child' },
      'z2.md': 'two',
    })
    const events = await collect(discover(fs.root, { batchSize: 2 }))
    expect(events[0]).toMatchObject({ type: 'root', scanned: 0 })
    expect(
      events.map((event) =>
        event.type === 'entries'
          ? [event.parentPath, event.entries.map((entry) => entry.path), event.scanned]
          : [event.type, event.scanned],
      ),
    ).toEqual([
      ['root', 0],
      ['', ['alpha', 'Beta'], 2],
      ['', ['z2.md', 'z10.md'], 4],
      ['alpha', ['alpha/child.md'], 5],
      ['Beta', ['Beta/a.md', 'Beta/z.md'], 7],
      ['complete', 7],
    ])
  })

  it('skips ignored files and whole ignored directories', async () => {
    const fs = new MemoryFileSystem({
      '.obsidian': { 'app.json': '{}' },
      node_modules: { 'package.json': '{}' },
      Notes: { '.trash.md': 'hidden', 'keep.md': 'visible' },
      '.env': 'hidden',
    })
    const entries = (await collect(discover(fs.root)))
      .filter(
        (event): event is Extract<DiscoveryEvent, { type: 'entries' }> => event.type === 'entries',
      )
      .flatMap((event) => event.entries.map((entry) => entry.path))
    expect(entries).toEqual(['Notes', 'Notes/keep.md'])
  })

  it('cooperatively aborts before the next filesystem operation', async () => {
    const fs = new MemoryFileSystem({ Notes: { 'a.md': 'a' } })
    const controller = new AbortController()
    const iterator = discover(fs.root, { signal: controller.signal })[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'root' } })
    controller.abort(new DOMException('stop', 'AbortError'))
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('truthfully bounds the per-directory deterministic sort buffer', async () => {
    const fs = new MemoryFileSystem({
      'a.md': 'a',
      'b.md': 'b',
      'c.md': 'c',
      'd.md': 'd',
    })
    const iterator = discover(fs.root, {
      batchSize: 1,
      maxBufferedEntriesPerDirectory: 3,
    })[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'root' } })
    await expect(iterator.next()).rejects.toThrow(/buffer limit of 3/)
  })

  it('projects walkFiles from the same deterministic discovery stream', async () => {
    const fs = new MemoryFileSystem({ B: { 'b.md': 'b' }, A: { 'a.md': 'a' } })
    expect((await collect(walkFiles(fs.root))).map((entry) => entry.path)).toEqual([
      'A/a.md',
      'B/b.md',
    ])
  })
})

describe('discovery tree reducer', () => {
  it('publishes a partial root immediately and converges on the eager reduction', async () => {
    const fs = new MemoryFileSystem({ Notes: { 'a.md': 'a' }, 'root.md': 'root' })
    const events = await collect(discover(fs.root, { batchSize: 1 }))
    let state = EMPTY_DISCOVERY_TREE
    state = reduceDiscoveryTree(state, events[0] as DiscoveryEvent)
    expect(state).toMatchObject({ tree: { path: '', children: [] }, scanned: 0, complete: false })
    const emptyRootChildren = state.tree?.children
    state = reduceDiscoveryTree(state, events[1] as DiscoveryEvent)
    expect(state.tree?.children).not.toBe(emptyRootChildren)
    let beforeNestedBatch: TFolder | null = null
    for (const event of events.slice(2)) {
      if (event.type === 'entries' && event.parentPath === 'Notes') beforeNestedBatch = state.tree
      state = reduceDiscoveryTree(state, event)
    }
    expect(beforeNestedBatch?.children[0]).toMatchObject({ path: 'Notes', children: [] })
    expect(state.complete).toBe(true)
    expect(state.scanned).toBe(3)
    expect(state.tree?.children.map((entry) => entry.path)).toEqual(['Notes', 'root.md'])
    expect(state.tree?.children[0]).toMatchObject({
      kind: 'folder',
      children: [{ path: 'Notes/a.md', basename: 'a', ext: 'md' }],
    })
    expect(await treeFromDiscovery(discover(fs.root, { batchSize: 1 }))).toEqual(state.tree)
  })

  it('offers an immutable pure snapshot reducer for ownership-sensitive consumers', async () => {
    const fs = new MemoryFileSystem({ Notes: { 'a.md': 'a' } })
    const events = await collect(discover(fs.root))
    let state = EMPTY_PURE_DISCOVERY_TREE
    state = reduceDiscoveryTreePure(state, events[0] as DiscoveryEvent)
    const rootSnapshot = state
    state = reduceDiscoveryTreePure(state, events[1] as DiscoveryEvent)
    expect(rootSnapshot.tree?.children).toEqual([])
    for (const event of events.slice(2)) state = reduceDiscoveryTreePure(state, event)
    expect(state).toMatchObject({ scanned: 2, complete: true })
    expect(state.tree).toMatchObject({
      children: [{ path: 'Notes', children: [{ path: 'Notes/a.md' }] }],
    })
  })

  it('rejects child-before-parent, duplicate, and non-contiguous streams', () => {
    const root: DiscoveryEvent = {
      type: 'root',
      root: { kind: 'folder', path: '', name: 'vault', children: [] },
      scanned: 0,
    }
    const state = reduceDiscoveryTree(EMPTY_DISCOVERY_TREE, root)
    const handle = {} as FileSystemDirectoryHandle
    expect(() =>
      reduceDiscoveryTree(state, {
        type: 'entries',
        parentPath: 'missing',
        entries: [{ kind: 'folder', path: 'missing/child', name: 'child', handle }],
        scanned: 1,
      }),
    ).toThrow(/before parent/)
    const first = reduceDiscoveryTree(state, {
      type: 'entries',
      parentPath: '',
      entries: [{ kind: 'folder', path: 'A', name: 'A', handle }],
      scanned: 1,
    })
    expect(() =>
      reduceDiscoveryTree(first, {
        type: 'entries',
        parentPath: '',
        entries: [{ kind: 'folder', path: 'A', name: 'A', handle }],
        scanned: 2,
      }),
    ).toThrow(/duplicate/)
    expect(() =>
      reduceDiscoveryTree(first, {
        type: 'entries',
        parentPath: 'A',
        entries: [],
        scanned: 3,
      }),
    ).toThrow(/contiguous/)
  })
  it('reduces deterministic synthetic fixtures with stable counts and order', () => {
    const left = syntheticDiscoveryEvents({ folders: 3, filesPerFolder: 4, batchSize: 2 })
    const right = syntheticDiscoveryEvents({ folders: 3, filesPerFolder: 4, batchSize: 2 })
    expect(left).toEqual(right)
    let state = EMPTY_DISCOVERY_TREE
    for (const event of left) state = reduceDiscoveryTree(state, event)
    expect(state).toMatchObject({ scanned: 15, complete: true })
    expect(state.tree?.children.map((entry) => entry.path)).toEqual([
      'folder-00000',
      'folder-00001',
      'folder-00002',
    ])
  })
  it('indexes high-fanout folders for near-linear child-batch insertion', () => {
    const events = syntheticDiscoveryEvents({
      folders: 2_000,
      filesPerFolder: 2,
      batchSize: 64,
    })
    let state = EMPTY_DISCOVERY_TREE
    for (const event of events) state = reduceDiscoveryTree(state, event)
    expect(state).toMatchObject({ scanned: 6_000, complete: true })
    expect(state.folderIndex.size).toBe(2_001)
    expect(state.tree?.children[1_999]).toMatchObject({ children: [{}, {}] })
  })
})
