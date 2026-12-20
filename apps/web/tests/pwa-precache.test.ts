import { describe, expect, it, vi } from 'vitest'
import { buildPrecacheManifest } from '../pwa/precache'
import { createServiceWorkerSource } from '../pwa/service-worker-source'

const assets = [
  { url: 'index.html', revision: 'index-a' },
  { url: 'assets/app-a1b2c3d4.js', revision: 'app-a' },
  { url: 'icons\\opal-192.png', revision: 'icon-a' },
  { url: './', revision: 'index-a' },
]

describe('PWA precache manifest', () => {
  it('normalizes and sorts the same final assets deterministically', () => {
    const forward = buildPrecacheManifest(assets)
    const reversed = buildPrecacheManifest([...assets].reverse())

    expect(forward).toEqual(reversed)
    expect(forward.entries).toEqual([
      './',
      './assets/app-a1b2c3d4.js',
      './icons/opal-192.png',
      './index.html',
    ])
    expect(forward.version).toMatch(/^v1-[a-f\d]{16}$/)
  })

  it('changes the cache version when any final asset revision changes', () => {
    const initial = buildPrecacheManifest(assets)
    const changed = buildPrecacheManifest(
      assets.map((asset) =>
        asset.url === 'assets/app-a1b2c3d4.js' ? { ...asset, revision: 'app-b' } : asset,
      ),
    )

    expect(changed.entries).toEqual(initial.entries)
    expect(changed.version).not.toBe(initial.version)
  })

  it('rejects external, query-bearing, and traversal entries', () => {
    expect(() =>
      buildPrecacheManifest([{ url: 'https://cdn.test/app.js', revision: 'x' }]),
    ).toThrow()
    expect(() => buildPrecacheManifest([{ url: '../private.txt', revision: 'x' }])).toThrow()
    expect(() => buildPrecacheManifest([{ url: 'app.js?secret=1', revision: 'x' }])).toThrow()
  })
})

describe('generated service worker cache ownership', () => {
  it('isolates activation cleanup for two registration scopes on one origin', async () => {
    const source = createServiceWorkerSource({
      version: 'v1-test',
      entries: ['./', './index.html'],
    })
    const cacheNames = [
      'opal-pwa-%2Fopal-a%2F-precache-v1-old',
      'opal-pwa-%2Fopal-b%2F-precache-v1-old',
    ]
    const runScope = async (scope: string): Promise<{ opened: string[]; deleted: string[] }> => {
      const listeners = new Map<
        string,
        (event: { waitUntil(value: Promise<unknown>): void }) => void
      >()
      const opened: string[] = []
      const deleted: string[] = []
      const caches = {
        open: vi.fn(async (name: string) => {
          opened.push(name)
          return {
            addAll: async () => undefined,
            match: async () => undefined,
            put: async () => undefined,
          }
        }),
        match: vi.fn(async () => undefined),
        keys: vi.fn(async () => cacheNames),
        delete: vi.fn(async (name: string) => {
          deleted.push(name)
          return true
        }),
      }
      const self = {
        registration: { scope },
        location: { origin: 'https://opal.test' },
        clients: { claim: async () => undefined },
        skipWaiting: vi.fn(),
        addEventListener: (
          type: string,
          listener: (event: { waitUntil(value: Promise<unknown>): void }) => void,
        ) => {
          listeners.set(type, listener)
        },
      }
      const executeWorker = new Function('self', 'caches', 'URL', source)
      executeWorker(self, caches, URL)

      let installOperation: Promise<unknown> | undefined
      listeners.get('install')?.({
        waitUntil: (value) => {
          installOperation = value
        },
      })
      expect(installOperation).toBeDefined()
      await installOperation

      let activateOperation: Promise<unknown> | undefined
      listeners.get('activate')?.({
        waitUntil: (value) => {
          activateOperation = value
        },
      })
      expect(activateOperation).toBeDefined()
      await activateOperation
      return { opened, deleted }
    }

    const [scopeA, scopeB] = await Promise.all([
      runScope('https://opal.test/opal-a/'),
      runScope('https://opal.test/opal-b/'),
    ])
    expect(scopeA).toEqual({
      opened: ['opal-pwa-%2Fopal-a%2F-precache-v1-test'],
      deleted: ['opal-pwa-%2Fopal-a%2F-precache-v1-old'],
    })
    expect(scopeB).toEqual({
      opened: ['opal-pwa-%2Fopal-b%2F-precache-v1-test'],
      deleted: ['opal-pwa-%2Fopal-b%2F-precache-v1-old'],
    })
  })
})
