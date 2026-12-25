export interface InstalledServiceWorkerUpdate {
  registration: ServiceWorkerRegistration
  worker: ServiceWorker
}

export interface ServiceWorkerRuntimeOptions {
  onUpdateReady: (update: InstalledServiceWorkerUpdate) => void
  baseUrl?: string
}

export interface ServiceWorkerRuntime {
  registration: ServiceWorkerRegistration
  dispose(): void
}

export interface UpdateActivationHandshake {
  serviceWorkerContainer: ServiceWorkerContainer
  onControllerChange: () => void
}

export interface InstalledUpdateReloadOptions {
  serviceWorkerContainer: ServiceWorkerContainer
  freezeEditing(): void
  unfreezeEditing(): void
  flushPendingDrafts(): Promise<void>
  flushPendingSave(): Promise<boolean>
  reload(): void
  onActivationFailure?(): void
}

export function shouldPromptForInstalledUpdate(
  workerState: ServiceWorkerState,
  hasActiveController: boolean,
): boolean {
  return workerState === 'installed' && hasActiveController
}

export function observeInstalledServiceWorkerUpdates(
  registration: ServiceWorkerRegistration,
  serviceWorkerContainer: ServiceWorkerContainer,
  onUpdateReady: (update: InstalledServiceWorkerUpdate) => void,
): () => void {
  const observedWorkers = new Map<ServiceWorker, () => void>()
  const announcedWorkers = new WeakSet<ServiceWorker>()

  const observe = (worker: ServiceWorker | null): void => {
    if (!worker || observedWorkers.has(worker)) return

    const announceWhenInstalled = (): void => {
      if (
        shouldPromptForInstalledUpdate(worker.state, serviceWorkerContainer.controller !== null) &&
        !announcedWorkers.has(worker)
      ) {
        announcedWorkers.add(worker)
        onUpdateReady({ registration, worker })
      }
    }
    worker.addEventListener('statechange', announceWhenInstalled)
    observedWorkers.set(worker, () =>
      worker.removeEventListener('statechange', announceWhenInstalled),
    )
    announceWhenInstalled()
  }

  const observeNewWorker = (): void => observe(registration.installing)
  registration.addEventListener('updatefound', observeNewWorker)
  observe(registration.waiting)
  observe(registration.installing)

  return () => {
    registration.removeEventListener('updatefound', observeNewWorker)
    for (const stopObserving of observedWorkers.values()) stopObserving()
    observedWorkers.clear()
  }
}

export function requestInstalledUpdateActivation(
  update: InstalledServiceWorkerUpdate,
  handshake?: UpdateActivationHandshake,
): boolean {
  if (update.worker.state !== 'installed' || update.registration.waiting !== update.worker)
    return false
  if (!handshake) {
    update.worker.postMessage({ type: 'SKIP_WAITING' })
    return true
  }

  handshake.serviceWorkerContainer.addEventListener(
    'controllerchange',
    handshake.onControllerChange,
    { once: true },
  )
  try {
    update.worker.postMessage({ type: 'SKIP_WAITING' })
    return true
  } catch {
    handshake.serviceWorkerContainer.removeEventListener(
      'controllerchange',
      handshake.onControllerChange,
    )
    return false
  }
}

export async function activateInstalledUpdateAndReload(
  update: InstalledServiceWorkerUpdate,
  options: InstalledUpdateReloadOptions,
): Promise<boolean> {
  options.freezeEditing()
  let reloadStarted = false
  let activationSettled = false
  let activationFailed = false
  const reloadOnce = (): void => {
    if (reloadStarted) return
    reloadStarted = true
    options.reload()
  }
  const onControllerChange = (): void => {
    if (activationSettled) return
    activationSettled = true
    update.worker.removeEventListener('statechange', onWorkerStateChange)
    reloadOnce()
  }
  const onWorkerStateChange = (): void => {
    if (activationSettled || update.worker.state !== 'redundant') return
    activationSettled = true
    activationFailed = true
    update.worker.removeEventListener('statechange', onWorkerStateChange)
    options.serviceWorkerContainer.removeEventListener('controllerchange', onControllerChange)
    options.unfreezeEditing()
    options.onActivationFailure?.()
  }

  try {
    await options.flushPendingDrafts()
    if (!(await options.flushPendingSave())) {
      options.unfreezeEditing()
      return false
    }
    update.worker.addEventListener('statechange', onWorkerStateChange)
    const requested = requestInstalledUpdateActivation(update, {
      serviceWorkerContainer: options.serviceWorkerContainer,
      onControllerChange,
    })
    if (requested) {
      onWorkerStateChange()
      return !activationFailed
    }
    if (update.worker.state === 'activating') {
      options.serviceWorkerContainer.addEventListener('controllerchange', onControllerChange, {
        once: true,
      })
      onWorkerStateChange()
      return !activationFailed
    }
    update.worker.removeEventListener('statechange', onWorkerStateChange)
    if (
      update.worker.state === 'activated' &&
      (update.registration.active === update.worker ||
        options.serviceWorkerContainer.controller === update.worker)
    ) {
      reloadOnce()
      return true
    }
    options.unfreezeEditing()
    options.onActivationFailure?.()
    return false
  } catch {
    update.worker.removeEventListener('statechange', onWorkerStateChange)
    // A failed final flush must leave the current version fully editable.
  }

  options.unfreezeEditing()
  return false
}

export function disposeServiceWorkerRuntimeOnPageHide(
  event: Pick<PageTransitionEvent, 'persisted'>,
  runtime: ServiceWorkerRuntime | null,
): boolean {
  if (event.persisted) return false
  runtime?.dispose()
  return true
}

export async function registerOpalServiceWorker(
  options: ServiceWorkerRuntimeOptions,
  serviceWorkerContainer: ServiceWorkerContainer = navigator.serviceWorker,
): Promise<ServiceWorkerRuntime> {
  const baseUrl = options.baseUrl ?? document.baseURI
  const registration = await serviceWorkerContainer.register(new URL('sw.js', baseUrl), {
    scope: new URL('./', baseUrl).pathname,
    updateViaCache: 'none',
  })
  const stopObserving = observeInstalledServiceWorkerUpdates(
    registration,
    serviceWorkerContainer,
    options.onUpdateReady,
  )

  return {
    registration,
    dispose() {
      stopObserving()
    },
  }
}
