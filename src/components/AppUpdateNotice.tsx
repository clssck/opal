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

  const applyUpdate = async (): Promise<void> => {
    const update = state.installedServiceWorkerUpdate
    if (!update || applying()) return
    setApplying(true)
    const requested = await activateInstalledUpdateAndReload(update, {
      serviceWorkerContainer: navigator.serviceWorker,
      freezeEditing: freezeEditorMutations,
      unfreezeEditing: unfreezeEditorMutations,
      flushPendingDrafts,
      flushPendingSave: flushPendingSaveAsync,
      reload: () => window.location.reload(),
      onActivationFailure: () => {
        clearInstalledServiceWorkerUpdate()
        setApplying(false)
      },
    })
    if (!requested) setApplying(false)
  }

  return (
    <Show when={state.installedServiceWorkerUpdate}>
      <div
        class="opal-notice"
        data-opal-update-notice
        role="status"
        aria-live="polite"
        aria-busy={applying()}
      >
        <span>A new version of Opal is ready.</span>
        <div>
          <button
            type="button"
            class="opal-notice-dismiss"
            disabled={applying()}
            onClick={() => void applyUpdate()}
          >
            {applying() ? 'Updating…' : 'Reload'}
          </button>
          <button
            type="button"
            class="opal-notice-dismiss"
            disabled={applying()}
            onClick={clearInstalledServiceWorkerUpdate}
          >
            Later
          </button>
        </div>
      </div>
    </Show>
  )
}
