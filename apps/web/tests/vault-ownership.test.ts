import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDeferred, createVaultOwnership } from '../src/vault/ownership'

describe('vault ownership during restoration', () => {
  afterEach(() => vi.unstubAllGlobals())

  it.each(['request', 'dispose'])(
    'handles %s while the lock holder is restoring',
    async (action) => {
      const restored = createDeferred<void>()
      const transitions: string[] = []
      const channel = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        postMessage() {},
        close() {},
      }
      vi.stubGlobal(
        'BroadcastChannel',
        class {
          constructor() {
            return channel
          }
        },
      )
      vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible' }))
      vi.stubGlobal('window', new EventTarget())
      const unlocked = createDeferred<void>()
      vi.stubGlobal('navigator', {
        locks: {
          request: async (_name: string, _options: LockOptions, run: () => Promise<void>) => {
            await run()
            unlocked.resolve()
          },
        },
      })
      const owner = createVaultOwnership('restoring', {
        onAcquire: (signal) => {
          expect(signal.aborted).toBe(false)
          signal.addEventListener('abort', () => transitions.push('aborted'), { once: true })
          return restored.promise
        },
        onChange: (active) => transitions.push(active ? 'active' : 'inactive'),
        onRelease: async () => {
          transitions.push('flushed')
        },
      })
      owner.start()
      const ready = owner.whenActive()
      expect(owner.holdsLock()).toBe(true)
      if (action === 'request')
        channel.onmessage?.(new MessageEvent('message', { data: { t: 'request' } }))
      else owner.dispose()
      expect(transitions).toContain('aborted')
      restored.resolve()
      await ready
      await unlocked.promise
      expect(owner.holdsLock()).toBe(false)
      expect(transitions).toEqual(
        action === 'request'
          ? ['aborted', 'active', 'flushed', 'inactive']
          : ['aborted'],
      )
      owner.dispose()
    },
  )
})

describe('createDeferred', () => {
  it('resolves from the exposed resolver', async () => {
    const deferred = createDeferred<string>()

    deferred.resolve('active')

    await expect(deferred.promise).resolves.toBe('active')
  })

  it('rejects from the exposed rejecter', async () => {
    const deferred = createDeferred<void>()
    const assertion = expect(deferred.promise).rejects.toThrow('release failed')

    deferred.reject(new Error('release failed'))

    await assertion
  })
})
