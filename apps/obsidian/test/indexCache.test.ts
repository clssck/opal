/// <reference types="bun" />
import { afterEach, beforeEach, expect, test, vi } from 'bun:test'
import type { App } from 'obsidian'
import { createIndexCache } from '../src/indexCache'

// Plugin code schedules through `window`, which Bun does not define.
beforeEach(() => {
  vi.stubGlobal('window', globalThis)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

function device(id: unknown = null) {
  const local = new Map([['opal-index-id', id]])
  return {
    loadLocalStorage: (key: string) => local.get(key),
    saveLocalStorage: (key: string, value: unknown) => local.set(key, value),
  } as unknown as App
}

// Bun has no IndexedDB. Control just the open request to exercise failure paths
// that are difficult to reproduce with a healthy browser profile.
function opening() {
  vi.useFakeTimers()
  const names: string[] = []
  const abort = vi.fn()
  const close = vi.fn()
  const request: {
    transaction: { abort(): void }
    result: { close(): void }
    onblocked?: () => void
    onerror?: () => void
    onsuccess?: () => void
    onupgradeneeded?: () => void
  } = { transaction: { abort }, result: { close } }
  vi.stubGlobal('IDBKeyRange', class {})
  vi.stubGlobal('indexedDB', {
    open(name: string) {
      names.push(name)
      return request
    },
  })
  return { names, request, abort, close }
}

test('a malformed device ID cannot address another vault and its replacement survives reload', () => {
  const { names, request } = opening()
  const first = device('shared')
  const second = device('shared')
  for (const app of [first, second, first]) {
    const cache = createIndexCache(app)
    void cache?.pages.load(() => true)
    request.onerror?.()
    cache?.close()
  }
  expect(names[0]).toMatch(/^opal-index-[0-9a-f-]{36}$/)
  expect(names[0]).not.toBe(names[1])
  expect(names[0]).toBe(names[2])
})

test.each(['indexedDB', 'IDBKeyRange'])(
  'a missing %s only invalidates a prior cache if a change was missed',
  async (api) => {
    const id = 'aabbccdd-aaaa-4bbb-8ccc-123456789abc'
    const app = device(id)
    opening()
    vi.stubGlobal(api, undefined)
    const cache = createIndexCache(app)!
    await cache.pages.load(() => true)
    expect(app.loadLocalStorage('opal-index-reset')).toBeUndefined()
    cache.pages.remove('one.md')
    await cache.pages.flush()
    expect(app.loadLocalStorage('opal-index-reset')).toBe(id)
    cache.close()
  },
)

test('a cold scan resumes after one batch while flush waits for the rest', async () => {
  const { request } = opening()
  const pending: { oncomplete?: () => void }[] = []
  const saved: string[] = []
  Object.assign(request.result, {
    transaction() {
      const tx = {
        oncomplete: undefined,
        objectStore: () => ({ put: (row: { path: string }) => saved.push(row.path) }),
      }
      pending.push(tx)
      return tx
    },
  })
  const cache = createIndexCache(device())!
  const paths = Array.from({ length: 2304 }, (_, i) => `${i}.md`)
  for (const path of paths) cache.pages.put({ path, mtime: 1, ctime: 1, size: 2, data: 'a' })
  let resumed = false
  let flushed = false
  void cache.pages.backpressure?.then(() => {
    resumed = true
  })
  const done = cache.pages.flush().then(() => {
    flushed = true
  })
  request.onsuccess?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(resumed).toBe(false)
  pending.shift()!.oncomplete!()
  await vi.advanceTimersByTimeAsync(0)
  expect(resumed).toBe(true)
  expect(flushed).toBe(false)
  while (pending.length) {
    pending.shift()!.oncomplete!()
    await vi.advanceTimersByTimeAsync(0)
  }
  await done
  expect(saved).toEqual(paths)
  cache.close()
})

test.each(['complete', 'abort'])(
  'clearing both stores waits for transaction %s and stops queued saves',
  async (outcome) => {
    const app = device()
    const { request } = opening()
    const cleared: string[] = []
    const tx = {
      objectStore: (name: string) => ({ clear: () => cleared.push(name) }),
      oncomplete: () => {},
      onabort: () => {},
    }
    const transaction = vi.fn(() => tx)
    Object.assign(request.result, { transaction })
    const cache = createIndexCache(app)!
    const row = { path: 'note.md', mtime: 1, ctime: 1, size: 2, data: 'a' }
    cache.pages.put(row)
    cache.words.put(row)
    const result = cache.clear()
    request.onsuccess?.()
    await vi.advanceTimersByTimeAsync(0)
    expect(cleared).toEqual(['pages', 'words'])
    expect(transaction).toHaveBeenCalledWith(['pages', 'words'], 'readwrite')
    if (outcome === 'complete') tx.oncomplete()
    else tx.onabort()
    expect(await result).toBe(outcome === 'complete')
    expect(app.loadLocalStorage('opal-index-reset')).toBe(
      outcome === 'complete' ? undefined : app.loadLocalStorage('opal-index-id'),
    )
    cache.pages.put(row)
    cache.words.put(row)
    cache.close()
    await vi.runAllTimersAsync()
    expect(transaction).toHaveBeenCalledTimes(1)
  },
)

test('a slow host startup does not consume the cache open deadline', async () => {
  const { names, request, close } = opening()
  const cache = createIndexCache(device())!
  await vi.advanceTimersByTimeAsync(10000)
  expect(names).toEqual([])
  const loading = cache.pages.load(() => true)
  await vi.advanceTimersByTimeAsync(1500)
  request.onsuccess?.()
  await loading
  expect(close).not.toHaveBeenCalled()
  cache.close()
  await vi.runAllTimersAsync()
  expect(close).toHaveBeenCalledTimes(1)
})

test.each(['blocked', 'error', 'timeout', 'unload'])(
  'a %s during open releases both indexes and cannot recreate stores later',
  async (reason) => {
    const { names, request, abort, close } = opening()
    const cache = createIndexCache(device())!
    const accept = vi.fn(() => true)
    cache.pages.put({ path: 'a.md', mtime: 1, ctime: 1, size: 2, data: 'a' })
    const loading = Promise.all([cache.pages.load(accept), cache.words.load(accept)])
    if (reason === 'blocked') request.onblocked?.()
    if (reason === 'error') request.onerror?.()
    if (reason === 'timeout') await vi.advanceTimersByTimeAsync(6000)
    if (reason === 'unload') {
      cache.close()
      request.onupgradeneeded?.()
    }
    await loading
    if (reason !== 'unload') request.onupgradeneeded?.()
    request.onsuccess?.()
    cache.close()
    cache.words.remove('a.md')
    await cache.words.flush()
    expect(names).toHaveLength(1)
    expect(accept).not.toHaveBeenCalled()
    expect(abort).toHaveBeenCalled()
    expect(close).toHaveBeenCalled()
  },
)
