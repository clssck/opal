import { type Component, createSignal, Show } from 'solid-js'
import { activateInstalledUpdateAndReload } from '../pwa/runtime'
import {
  clearInstalledServiceWorkerUpdate,
  flushPendingDrafts,
  flushPendingSaveAsync,
  freezeEditorMutations,
  state,
  unfreezeEditorMutations,
} from '../store'

export const AppUpdateNotice: Component = () => {
  const [applying, setApplying] = createSignal(false)
  let inProgress = false
  let dismissedWorker: ServiceWorker | undefined

  const release = (): void => {
    inProgress = false
    setApplying(false)
  }

  const applyUpdate = async (): Promise<void> => {
    const update = state.installedServiceWorkerUpdate
    if (!update || inProgress || update.worker === dismissedWorker) return
    inProgress = true
    setApplying(true)
    const requested = await activateInstalledUpdateAndReload(update, {
      serviceWorkerContainer: navigator.serviceWorker,
      freezeEditing: freezeEditorMutations,
      unfreezeEditing: unfreezeEditorMutations,
      flushPendingDrafts,
      flushPendingSave: flushPendingSaveAsync,
      reload: () => window.location.reload(),
      onActivationFailure: () => {
        if (state.installedServiceWorkerUpdate?.worker === update.worker) {
          clearInstalledServiceWorkerUpdate()
        }
        release()
      },
    })
    if (!requested) release()
  }

  return (
    <Show when={state.installedServiceWorkerUpdate}>
      <div
        class='opal-notice'
        data-opal-update-notice
        role='status'
        aria-live='polite'
        aria-busy={applying() ? 'true' : 'false'}
      >
        <span>A new version of Opal is ready.</span>
        <div>
          <button
            type='button'
            class='opal-notice-dismiss'
            disabled={applying()}
            onClick={() => void applyUpdate()}
          >
            {applying() ? 'Updating…' : 'Reload'}
          </button>
          <button
            type='button'
            class='opal-notice-dismiss'
            disabled={applying()}
            onClick={() => {
              if (inProgress) return
              dismissedWorker = state.installedServiceWorkerUpdate?.worker
              clearInstalledServiceWorkerUpdate()
            }}
          >
            Later
          </button>
        </div>
      </div>
    </Show>
  )
}
