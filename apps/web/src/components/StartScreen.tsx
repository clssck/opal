import { type Component, createSignal, onSettled, Show } from 'solid-js'
import { RECENT_CHANGES } from '../generated/recentChanges'
import { prefetchAppShell } from '../prefetch'
import {
  forgetVaultOnThisDevice,
  openVault,
  setGateError,
  state,
  switchToDemoVault,
} from '../store'
import {
  detectCapabilities,
  findRestorableVault,
  PickerClosedError,
  pickVault,
  type RestorableVault,
  restoreVault,
} from '../vault'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import { buttonVariants } from './ui/buttonVariants'
import './StartScreen.css'

const PICKER_CLOSED_HINT =
  'No folder was opened. If Chrome refused the folder (for example, saying it contains system files), choose the vault folder itself, or move the vault to a regular folder such as Documents.'

export const StartScreen: Component = () => {
  const caps = detectCapabilities()
  const [restorable, setRestorable] = createSignal<RestorableVault | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [message, setMessage] = createSignal<string | null>(null)
  const [showSecurity, setShowSecurity] = createSignal(false)

  let inProgress = false
  onSettled(() => {
    let disposed = false
    void findRestorableVault()
      .then((vault) => {
        if (!disposed) setRestorable(vault)
      })
      .catch(() => undefined)
    return () => {
      disposed = true
    }
  })

  async function run(task: () => Promise<void>): Promise<void> {
    if (inProgress) return
    inProgress = true
    setBusy(true)
    setGateError(null)
    setMessage(null)
    try {
      await task()
    } catch (err) {
      if (err instanceof PickerClosedError) setMessage(PICKER_CLOSED_HINT)
      else {
        setMessage(null)
        setGateError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      inProgress = false
      setBusy(false)
    }
  }

  const awaitingPermission = (name: string) =>
    setMessage(
      `Waiting for permission to edit “${name}”. If nothing happens, look for a prompt near the address bar.`,
    )

  const onOpen = () => run(async () => openVault(await pickVault({ onPicked: awaitingPermission })))
  const onReopen = () =>
    run(async () => {
      const r = restorable()
      if (!r) return
      if (r.needsPermission) awaitingPermission(r.name)
      const adapter = await restoreVault(r.handle)
      if (adapter) await openVault(adapter)
      else setGateError('Permission was denied. Try opening the folder again.')
    })

  return (
    <>
      {showSecurity() ? (
        <div class='start'>
          <article class='start-card start-security' aria-labelledby='start-security-title'>
            <button
              type='button'
              class={buttonVariants({ variant: 'ghost', size: 'sm', class: 'start-back' })}
              onClick={() => setShowSecurity(false)}
            >
              ← Back
            </button>

            <h1 id='start-security-title'>What Opal can access</h1>
            <p class='start-muted'>
              Opal works through access the browser grants it locally. These are the boundaries to
              know before you pick a vault folder.
            </p>

            <dl class='start-security-list'>
              <dt>Local folder access</dt>
              <dd>
                For a real vault, Opal asks this browser for read/write access to the folder you
                pick and only touches files inside it. The demo vault stays in browser storage.
              </dd>

              <dt>Local rendering and cache</dt>
              <dd>
                Notes render in the browser. Search, backlinks, graph, tags, and tasks use a local
                SQLite index in this browser’s Origin Private File System.
              </dd>

              <dt>No network egress</dt>
              <dd>
                Production builds use a Content Security Policy that blocks app-level connections,
                so vault content is never sent to the app host or to telemetry.
              </dd>

              <dt>What still sees activity</dt>
              <dd>
                The browser, operating system, extensions, sync or backup tools, and corporate DLP
                policy can still observe file access, page loads, clipboard, or screen activity.
              </dd>
            </dl>

            <p class='start-muted'>
              “Forget” on the start screen clears the saved folder handle and Opal’s local index for
              this browser. It never deletes vault files.
            </p>
          </article>
        </div>
      ) : (
        <div class='start'>
          <main class='start-card' onPointerEnter={prefetchAppShell} onFocusIn={prefetchAppShell}>
            <header class='start-brand'>
              <svg class='start-mark' viewBox='0 0 24 24' aria-hidden='true'>
                <path d='M12 2.5 21.5 12 12 21.5 2.5 12Z' />
                <path d='M12 8 16 12 12 16 8 12Z' class='start-mark-core' />
              </svg>
              <h1>Opal</h1>
            </header>
            <p class='start-muted'>
              Edit an Obsidian vault in the browser. Notes stay on this device.
            </p>

            <div class='start-actions'>
              <Show when={restorable()}>
                {(r) => (
                  <div class='start-row'>
                    <button
                      type='button'
                      class={buttonVariants({ size: 'lg', class: 'start-grow' })}
                      disabled={busy()}
                      onClick={() => void onReopen()}
                    >
                      Reopen “{r().name}”
                    </button>
                    <button
                      type='button'
                      class={buttonVariants({ variant: 'ghost', size: 'lg' })}
                      disabled={busy()}
                      title='Clear saved folder access and local caches; vault files are untouched'
                      aria-label={`Forget saved vault access and local Opal caches for ${r().name}`}
                      onClick={() =>
                        void run(async () => {
                          await forgetVaultOnThisDevice()
                          setRestorable(null)
                          setMessage(
                            'Saved folder access and all local Opal search/index caches were cleared.',
                          )
                        })
                      }
                    >
                      Forget
                    </button>
                  </div>
                )}
              </Show>

              <Show
                when={caps.fsa}
                fallback={
                  <p class='start-warn'>
                    This browser can’t open local folders. Use Chrome or Edge to edit your vault, or
                    try the demo.
                  </p>
                }
              >
                <button
                  type='button'
                  class={buttonVariants({
                    variant: restorable() ? 'secondary' : 'default',
                    size: 'lg',
                  })}
                  disabled={busy()}
                  onClick={() => void onOpen()}
                >
                  Open vault…
                </button>
              </Show>

              <div class='start-row'>
                <button
                  type='button'
                  class={buttonVariants({ variant: 'secondary', size: 'lg', class: 'start-grow' })}
                  disabled={busy() || !caps.opfs}
                  onClick={() => void run(async () => switchToDemoVault())}
                >
                  {DEMO_VAULT_ACTIONS.open.label}
                </button>
                <button
                  type='button'
                  class={buttonVariants({ variant: 'ghost', size: 'lg' })}
                  disabled={busy() || !caps.opfs}
                  title='Recreate the browser-storage demo from scratch; a real vault is never changed'
                  aria-label={DEMO_VAULT_ACTIONS.reset.label}
                  onClick={() => void run(async () => switchToDemoVault({ reset: true }))}
                >
                  Reset
                </button>
              </div>
            </div>

            <Show when={state.gateError}>
              <p class='start-error' role='alert'>
                {state.gateError}
              </p>
            </Show>

            <Show when={message()}>
              <p class='start-muted' role='status'>
                {message()}
              </p>
            </Show>

            <footer class='start-meta'>
              <details class='start-changes'>
                <summary>Recent changes</summary>
                <ul>
                  {RECENT_CHANGES.map((change) => (
                    <li>
                      {change.summary}
                      {change.pullRequest && <span class='start-pr'> #{change.pullRequest}</span>}
                    </li>
                  ))}
                </ul>
              </details>
              <button type='button' class='start-link' onClick={() => setShowSecurity(true)}>
                Privacy & security
              </button>
            </footer>
          </main>
        </div>
      )}
    </>
  )
}
