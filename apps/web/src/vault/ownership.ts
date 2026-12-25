export interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

declare global {
  interface PromiseConstructor {
    withResolvers<T>(): Deferred<T>
  }
}

export function createDeferred<T>(): Deferred<T> {
  return Promise.withResolvers<T>()
}

export interface VaultOwnership {
  start(): void
  whenActive(): Promise<void>
  isActive(): boolean
  /** Includes restoration and recovery before the editor becomes active. */
  holdsLock(): boolean
  dispose(): void
}

interface VaultOwnershipHooks {
  onAcquire: (signal: AbortSignal) => Promise<void>
  onRelease: () => Promise<void>
  onChange?: (active: boolean) => void
}

type OwnershipMessage = { t: 'request' }

export function createVaultOwnership(vaultId: string, hooks: VaultOwnershipHooks): VaultOwnership {
  const lockName = `opal-own:${vaultId}`
  const channel = new BroadcastChannel(lockName)
  const activeWaiters = new Set<Deferred<void>>()

  let started = false
  let disposed = false
  let active = false
  let holding = false
  let acquireAbort: AbortController | null = null
  let acquiring: Promise<void> | null = null
  let heldUntilRelease: Deferred<void> | null = null
  let releasing: Promise<void> | null = null

  const isVisible = (): boolean => document.visibilityState === 'visible'

  const setActive = (next: boolean): void => {
    if (active === next) return
    active = next
    hooks.onChange?.(next)
    if (!next) return
    for (const waiter of activeWaiters) waiter.resolve()
    activeWaiters.clear()
  }

  const releaseOwner = (): Promise<void> => {
    if (!holding || !heldUntilRelease || !active) return Promise.resolve()
    if (releasing !== null) return releasing

    acquireAbort?.abort(new DOMException('Vault ownership released', 'AbortError'))
    const release = heldUntilRelease
    const run = (async () => {
      await hooks.onRelease()
      setActive(false)
      release.resolve()
    })()
    const cleanup = run.finally(() => {
      if (releasing === cleanup) releasing = null
    })
    releasing = cleanup
    return cleanup
  }

  const acquire = (): Promise<void> => {
    if (disposed || active) return Promise.resolve()
    if (!isVisible()) return Promise.resolve()
    if (acquiring !== null) return acquiring

    const acquired = createDeferred<void>()
    const controller = new AbortController()
    acquireAbort = controller
    channel.postMessage({ t: 'request' } satisfies OwnershipMessage)

    const lockRequest = navigator.locks.request(
      lockName,
      { mode: 'exclusive', signal: controller.signal },
      async () => {
        if (disposed) {
          acquired.resolve()
          return
        }

        const release = createDeferred<void>()
        heldUntilRelease = release
        holding = true
        try {
          await hooks.onAcquire(controller.signal)
          if (!disposed) setActive(true)
          acquired.resolve()
          await release.promise
        } catch (err) {
          if (!active) acquired.reject(err)
          throw err
        } finally {
          holding = false
          if (heldUntilRelease === release) heldUntilRelease = null
          setActive(false)
        }
      },
    )

    void lockRequest
      .catch((err) => {
        if (disposed) acquired.resolve()
        else if (!active) acquired.reject(err)
      })
      .finally(() => {
        if (acquireAbort === controller) acquireAbort = null
      })

    const pending = acquired.promise.finally(() => {
      if (acquiring === pending) acquiring = null
    })
    acquiring = pending
    return pending
  }

  const requestIfVisible = (): void => {
    if (isVisible()) void acquire().catch(() => undefined)
  }

  const onChannelMessage = (event: MessageEvent<unknown>): void => {
    const data = event.data
    if (!isOwnershipMessage(data)) return
    // A competing tab can request the lock while onAcquire is restoring
    // the workspace. Its one request must not be lost during that await.
    if (holding && !active && acquiring) {
      acquireAbort?.abort(new DOMException('Vault ownership requested', 'AbortError'))
      void acquiring.then(releaseOwner).catch(() => undefined)
    } else void releaseOwner().catch(() => undefined)
  }

  return {
    start(): void {
      if (started || disposed) return
      started = true
      channel.onmessage = onChannelMessage
      document.addEventListener('visibilitychange', requestIfVisible)
      window.addEventListener('focus', requestIfVisible)
      requestIfVisible()
    },

    whenActive(): Promise<void> {
      if (active) return Promise.resolve()
      if (isVisible()) return acquire()

      const waiter = createDeferred<void>()
      activeWaiters.add(waiter)
      return waiter.promise.finally(() => activeWaiters.delete(waiter))
    },

    isActive(): boolean {
      return active
    },

    holdsLock(): boolean {
      return holding && !disposed
    },

    dispose(): void {
      if (disposed) return
      disposed = true
      document.removeEventListener('visibilitychange', requestIfVisible)
      window.removeEventListener('focus', requestIfVisible)
      acquireAbort?.abort(new DOMException('Vault ownership disposed', 'AbortError'))
      channel.close()
      for (const waiter of activeWaiters) waiter.resolve()
      activeWaiters.clear()
      heldUntilRelease?.resolve()
      setActive(false)
    },
  }
}

function isOwnershipMessage(data: unknown): data is OwnershipMessage {
  return typeof data === 'object' && data !== null && 't' in data && data.t === 'request'
}
