import { type Component, createSignal, onMount, Show } from 'solid-js'
import { openVault } from '../store'
import {
  detectCapabilities,
  findRestorableVault,
  openDemoVault,
  pickVault,
  type RestorableVault,
  restoreVault,
} from '../vault'
import './StartScreen.css'

export const StartScreen: Component = () => {
  const caps = detectCapabilities()
  const [restorable, setRestorable] = createSignal<RestorableVault | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)

  onMount(() => {
    void findRestorableVault()
      .then(setRestorable)
      .catch(() => undefined)
  })

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return // picker cancelled
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const onOpen = () => run(async () => openVault(await pickVault()))
  const onDemo = () => run(async () => openVault(await openDemoVault()))
  const onReopen = () =>
    run(async () => {
      const r = restorable()
      if (!r) return
      const adapter = await restoreVault(r.handle)
      if (adapter) await openVault(adapter)
      else setError('Permission was denied. Try opening the folder again.')
    })

  return (
    <div class="start">
      <div class="start-card">
        <div class="start-logo">◈</div>
        <h1>Opal</h1>
        <p class="start-tag">Your Obsidian vault, right in the browser.</p>

        <Show when={restorable()}>
          {(r) => (
            <button
              type="button"
              class="btn btn-primary start-btn"
              disabled={busy()}
              onClick={onReopen}
            >
              Reopen “{r().name}”
            </button>
          )}
        </Show>

        <Show
          when={caps.fsa}
          fallback={
            <p class="start-warn">
              This browser can’t open local folders. Use <b>Chrome</b> or <b>Edge</b> to edit your
              vault — or try the demo below.
            </p>
          }
        >
          <button
            type="button"
            class="btn btn-primary start-btn"
            disabled={busy()}
            onClick={onOpen}
          >
            Open vault…
          </button>
        </Show>

        <button type="button" class="btn start-btn" disabled={busy()} onClick={onDemo}>
          Try a demo vault
        </button>

        <Show when={error()}>
          <p class="start-error">{error()}</p>
        </Show>

        <p class="start-privacy">100% local · nothing ever leaves this device</p>
      </div>
    </div>
  )
}
