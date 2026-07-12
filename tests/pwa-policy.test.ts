import { describe, expect, it, vi } from 'vitest'
import { type RoutableRequest, serviceWorkerRoute } from '../src/pwa/requestPolicy'
import {
  activateInstalledUpdateAndReload,
  disposeServiceWorkerRuntimeOnPageHide,
  type InstalledServiceWorkerUpdate,
  observeInstalledServiceWorkerUpdates,
  requestInstalledUpdateActivation,
  type ServiceWorkerRuntime,
  shouldPromptForInstalledUpdate,
} from '../src/pwa/runtime'

const origin = 'https://opal.test'
const request = (overrides: Partial<RoutableRequest> = {}): RoutableRequest => ({
  method: 'GET',
  url: `${origin}/notes`,
  ...overrides,
})

describe('service worker request routing', () => {
  it('uses network-first only for same-origin HTTP navigation', () => {
    expect(serviceWorkerRoute(request({ mode: 'navigate' }), origin)).toBe(
      'navigation-network-first',
    )
    expect(
      serviceWorkerRoute(request({ url: 'https://other.test/', mode: 'navigate' }), origin),
    ).toBe('passthrough')
  })

  it('uses cache-first only for Vite-style hashed assets', () => {
    expect(
      serviceWorkerRoute(request({ url: `${origin}/sub/assets/app-Cx_9a2B7.js` }), origin),
    ).toBe('hashed-asset-cache-first')
    expect(serviceWorkerRoute(request({ url: `${origin}/assets/app.js` }), origin)).toBe(
      'same-origin-stale-while-revalidate',
    )
  })

  it('uses stale-while-revalidate for other same-origin HTTP GETs', () => {
    expect(serviceWorkerRoute(request({ url: `${origin}/manifest.webmanifest` }), origin)).toBe(
      'same-origin-stale-while-revalidate',
    )
    expect(serviceWorkerRoute(request({ url: `${origin}/icons/opal-192.png` }), origin)).toBe(
      'same-origin-stale-while-revalidate',
    )
  })

  it.each([
    ['write request', request({ method: 'POST' })],
    ['range request', request({ hasRangeHeader: true })],
    ['cross-origin request', request({ url: 'https://cdn.test/asset.js' })],
    ['blob content', request({ url: 'blob:https://opal.test/opaque-id' })],
    [
      'OPFS-style content',
      request({ url: 'filesystem:https://opal.test/persistent/vault/note.md' }),
    ],
  ])('passes through prohibited %s', (_label, input) => {
    expect(serviceWorkerRoute(input, origin)).toBe('passthrough')
  })
})

describe('service worker update prompt', () => {
  it('appears only after an update installs over an active controller', () => {
    const states: ServiceWorkerState[] = [
      'parsed',
      'installing',
      'installed',
      'activating',
      'activated',
      'redundant',
    ]

    expect(states.filter((state) => shouldPromptForInstalledUpdate(state, true))).toEqual([
      'installed',
    ])
    expect(shouldPromptForInstalledUpdate('installed', false)).toBe(false)
  })

  it('requests skip-waiting only through an explicit installed-worker handshake', () => {
    const messages: unknown[] = []
    const waitingWorker = {
      state: 'installed',
      postMessage(message: unknown) {
        messages.push(message)
      },
    } as unknown as ServiceWorker
    const registration = { waiting: waitingWorker } as ServiceWorkerRegistration

    expect(requestInstalledUpdateActivation({ registration, worker: waitingWorker })).toBe(true)
    expect(messages).toEqual([{ type: 'SKIP_WAITING' }])

    const staleWorker = {
      state: 'installed',
      postMessage(message: unknown) {
        messages.push(message)
      },
    } as unknown as ServiceWorker
    expect(requestInstalledUpdateActivation({ registration, worker: staleWorker })).toBe(false)
    expect(messages).toHaveLength(1)
  })
})

describe('explicit update lifecycle', () => {
  const installedUpdate = (
    postMessage: (message: unknown) => void = () => undefined,
  ): InstalledServiceWorkerUpdate => {
    const worker = Object.assign(new EventTarget(), {
      state: 'installed' as ServiceWorkerState,
      postMessage,
    }) as unknown as ServiceWorker
    return {
      worker,
      registration: { waiting: worker } as ServiceWorkerRegistration,
    }
  }

  it('freezes before the final flush and rejects edits until controllerchange reloads once', async () => {
    const controller = new EventTarget()
    let frozen = false
    let editCount = 0
    let reloadCount = 0
    const flushOrder: string[] = []
    const tryEdit = (): void => {
      if (!frozen) editCount += 1
    }

    const requested = await activateInstalledUpdateAndReload(installedUpdate(), {
      serviceWorkerContainer: controller as ServiceWorkerContainer,
      freezeEditing: () => {
        frozen = true
      },
      unfreezeEditing: () => {
        frozen = false
      },
      flushPendingDrafts: async () => {
        expect(frozen).toBe(true)
        flushOrder.push('drafts')
        tryEdit()
        await Promise.resolve()
        tryEdit()
      },
      flushPendingSave: async () => {
        expect(flushOrder).toEqual(['drafts'])
        flushOrder.push('save')
        tryEdit()
        return true
      },
      reload: () => {
        reloadCount += 1
      },
    })

    expect(requested).toBe(true)
    tryEdit()
    expect(editCount).toBe(0)
    expect(flushOrder).toEqual(['drafts', 'save'])
    controller.dispatchEvent(new Event('controllerchange'))
    controller.dispatchEvent(new Event('controllerchange'))
    expect(reloadCount).toBe(1)
    expect(frozen).toBe(true)
  })

  it('restores editing when activation cannot be requested', async () => {
    const controller = new EventTarget()
    let frozen = false
    let reloadCount = 0
    let failureCount = 0
    const update = installedUpdate(() => {
      throw new Error('worker became redundant')
    })

    await expect(
      activateInstalledUpdateAndReload(update, {
        serviceWorkerContainer: controller as ServiceWorkerContainer,
        freezeEditing: () => {
          frozen = true
        },
        unfreezeEditing: () => {
          frozen = false
        },
        flushPendingDrafts: async () => undefined,
        flushPendingSave: async () => true,
        reload: () => {
          reloadCount += 1
        },
        onActivationFailure: () => {
          failureCount += 1
        },
      }),
    ).resolves.toBe(false)

    expect(frozen).toBe(false)
    controller.dispatchEvent(new Event('controllerchange'))
    expect(reloadCount).toBe(0)
    expect(failureCount).toBe(1)
  })

  it('reloads once after an explicitly accepted update was already activated by another tab', async () => {
    const worker = Object.assign(new EventTarget(), {
      state: 'activated' as ServiceWorkerState,
      postMessage: vi.fn(),
    }) as unknown as ServiceWorker
    const update = {
      worker,
      registration: { waiting: null, active: worker } as ServiceWorkerRegistration,
    }
    const controller = Object.assign(new EventTarget(), { controller: worker })
    let frozen = false
    let reloadCount = 0

    const requested = await activateInstalledUpdateAndReload(update, {
      serviceWorkerContainer: controller as ServiceWorkerContainer,
      freezeEditing: () => {
        frozen = true
      },
      unfreezeEditing: () => {
        frozen = false
      },
      flushPendingDrafts: async () => undefined,
      flushPendingSave: async () => true,
      reload: () => {
        reloadCount += 1
      },
    })

    expect(requested).toBe(true)
    expect(reloadCount).toBe(1)
    expect(frozen).toBe(true)
    expect(worker.postMessage).not.toHaveBeenCalled()
  })

  it('unfreezes if the requested worker fails during activation', async () => {
    const worker = Object.assign(new EventTarget(), {
      state: 'installed' as ServiceWorkerState,
      postMessage: vi.fn(),
    })
    const update = {
      worker: worker as unknown as ServiceWorker,
      registration: { waiting: worker } as unknown as ServiceWorkerRegistration,
    }
    let frozen = false
    let failureCount = 0

    await expect(
      activateInstalledUpdateAndReload(update, {
        serviceWorkerContainer: new EventTarget() as ServiceWorkerContainer,
        freezeEditing: () => {
          frozen = true
        },
        unfreezeEditing: () => {
          frozen = false
        },
        flushPendingDrafts: async () => undefined,
        flushPendingSave: async () => true,
        reload: () => {
          throw new Error('must not reload')
        },
        onActivationFailure: () => {
          failureCount += 1
        },
      }),
    ).resolves.toBe(true)

    expect(frozen).toBe(true)
    worker.state = 'redundant'
    worker.dispatchEvent(new Event('statechange'))
    expect(frozen).toBe(false)
    expect(failureCount).toBe(1)
  })

  it('restores editing when the serialized draft/save flush fails', async () => {
    let frozen = false
    const requested = await activateInstalledUpdateAndReload(installedUpdate(), {
      serviceWorkerContainer: new EventTarget() as ServiceWorkerContainer,
      freezeEditing: () => {
        frozen = true
      },
      unfreezeEditing: () => {
        frozen = false
      },
      flushPendingDrafts: async () => undefined,
      flushPendingSave: async () => false,
      reload: () => {
        throw new Error('must not reload')
      },
    })

    expect(requested).toBe(false)
    expect(frozen).toBe(false)
  })
})

describe('service worker page lifecycle', () => {
  it('keeps update observation alive across a BFCache pagehide', () => {
    const registration = Object.assign(new EventTarget(), {
      active: null as ServiceWorker | null,
      installing: null as ServiceWorker | null,
      waiting: null as ServiceWorker | null,
    })
    const serviceWorkerContainer = Object.assign(new EventTarget(), {
      controller: {} as ServiceWorker,
    })
    let updateCount = 0
    const stopObserving = observeInstalledServiceWorkerUpdates(
      registration as unknown as ServiceWorkerRegistration,
      serviceWorkerContainer as ServiceWorkerContainer,
      () => {
        updateCount += 1
      },
    )
    let disposeCount = 0
    const runtime = {
      registration: registration as unknown as ServiceWorkerRegistration,
      dispose: () => {
        disposeCount += 1
        stopObserving()
      },
    } satisfies ServiceWorkerRuntime

    expect(disposeServiceWorkerRuntimeOnPageHide({ persisted: true }, runtime)).toBe(false)
    registration.installing = Object.assign(new EventTarget(), {
      state: 'installed' as ServiceWorkerState,
    }) as unknown as ServiceWorker
    registration.dispatchEvent(new Event('updatefound'))
    expect(updateCount).toBe(1)
    expect(disposeCount).toBe(0)

    expect(disposeServiceWorkerRuntimeOnPageHide({ persisted: false }, runtime)).toBe(true)
    registration.installing = Object.assign(new EventTarget(), {
      state: 'installed' as ServiceWorkerState,
    }) as unknown as ServiceWorker
    registration.dispatchEvent(new Event('updatefound'))
    expect(updateCount).toBe(1)
    expect(disposeCount).toBe(1)
  })
})
