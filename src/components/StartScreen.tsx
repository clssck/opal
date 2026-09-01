import { type Component, createSignal, For, onMount, Show } from 'solid-js'
import { RECENT_CHANGES } from '../generated/recentChanges'
import { prefetchAppShell } from '../prefetch'
import { forgetVaultOnThisDevice, openVault, switchToDemoVault } from '../store'
import {
  detectCapabilities,
  findRestorableVault,
  pickVault,
  type RestorableVault,
  restoreVault,
} from '../vault'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import './StartScreen.css'

export const StartScreen: Component = () => {
  const caps = detectCapabilities()
  const [restorable, setRestorable] = createSignal<RestorableVault | null>(null)
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal<string | null>(null)
  const [message, setMessage] = createSignal<string | null>(null)
  const [showSecurity, setShowSecurity] = createSignal(false)

  onMount(() => {
    void findRestorableVault()
      .then(setRestorable)
      .catch(() => undefined)
  })

  async function run(task: () => Promise<void>): Promise<void> {
    setBusy(true)
    setError(null)
    setMessage(null)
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
  const onReopen = () =>
    run(async () => {
      const r = restorable()
      if (!r) return
      const adapter = await restoreVault(r.handle)
      if (adapter) await openVault(adapter)
      else setError('Permission was denied. Try opening the folder again.')
    })

  return (
    <>
      {showSecurity() ? (
        <div class="start">
          <article class="start-card start-security-card" aria-labelledby="start-security-title">
            <button type="button" class="start-back" onClick={() => setShowSecurity(false)}>
              ← Back to vault selector
            </button>

            <div class="start-security-kicker">Privacy / Security</div>
            <h1 id="start-security-title">What Opal can access</h1>
            <p class="start-security-intro">
              Opal is built around browser-granted local access. These are the important boundaries
              before you choose a vault folder.
            </p>

            <div class="start-security-list">
              <section class="start-security-item">
                <h2>Local folder access</h2>
                <p>
                  For a real vault, Opal asks this browser for read/write access to the folder you
                  pick. It reads and writes files in that selected folder; the demo vault stays in
                  browser storage.
                </p>
              </section>

              <section class="start-security-item">
                <h2>Local rendering and OPFS cache</h2>
                <p>
                  Opal renders note text in the browser. For search, backlinks, graph, tags, and
                  tasks, it stores derived note content and metadata in a local SQLite index/cache
                  in this browser’s Origin Private File System.
                </p>
              </section>

              <section class="start-security-item">
                <h2>Production connection egress</h2>
                <p>
                  Production builds use CSP to block app-level connection egress, so Opal does not
                  send vault content to the app host or telemetry services from the app.
                </p>
              </section>

              <section class="start-security-item">
                <h2>System and policy caveat</h2>
                <p>
                  The browser, operating system, extensions, sync or backup tools, and corporate DLP
                  policy can still observe local file access, page loads, clipboard, or screen
                  activity.
                </p>
              </section>
            </div>

            <p class="start-security-footnote">
              “Forget access/cache” on the vault selector clears the saved folder handle and Opal’s
              local index/cache for this browser. It does not delete your vault files.
            </p>
          </article>
        </div>
      ) : (
        <div class="start">
          <div class="start-card" onPointerEnter={prefetchAppShell} onFocusIn={prefetchAppShell}>
            <div class="start-logo">◈</div>
            <h1>Opal</h1>
            <p class="start-tag">Your Obsidian vault, right in the browser.</p>

            <Show when={restorable()}>
              {(r) => (
                <div class="start-reopen">
                  <button
                    type="button"
                    class="btn btn-primary start-btn start-reopen-primary"
                    disabled={busy()}
                    onClick={onReopen}
                  >
                    Reopen “{r().name}”
                  </button>
                  <button
                    type="button"
                    class="btn start-btn start-forget"
                    disabled={busy()}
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
                    Forget access/cache
                  </button>
                </div>
              )}
            </Show>

            <Show
              when={caps.fsa}
              fallback={
                <p class="start-warn">
                  This browser can’t open local folders. Use <b>Chrome</b> or <b>Edge</b> to edit
                  your vault — or try the demo below.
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

            <div class="start-demo-actions">
              <button
                type="button"
                class="btn start-btn"
                disabled={busy() || !caps.opfs}
                onClick={() => void run(async () => switchToDemoVault())}
              >
                {DEMO_VAULT_ACTIONS.open.label}
              </button>
              <button
                type="button"
                class="btn start-btn start-demo-reset"
                disabled={busy() || !caps.opfs}
                onClick={() => void run(async () => switchToDemoVault({ reset: true }))}
              >
                {DEMO_VAULT_ACTIONS.reset.label}
              </button>
              <p class="start-demo-note">
                Reset recreates only Opal’s browser-storage demo. It never changes a real vault.
              </p>
            </div>
            <div class="start-meta">
              <button
                type="button"
                class="start-privacy-link"
                onClick={() => setShowSecurity(true)}
              >
                Privacy / Security
              </button>
              <details class="start-changes">
                <summary class="start-changes-summary">Recent changes</summary>
                <ul class="start-changes-list">
                  <For each={RECENT_CHANGES}>
                    {(change) => (
                      <li class="start-changes-item">
                        {change.summary}
                        <Show when={change.pullRequest}>
                          {(pullRequest) => (
                            <span class="start-changes-pr"> · PR #{pullRequest()}</span>
                          )}
                        </Show>
                      </li>
                    )}
                  </For>
                </ul>
              </details>
            </div>

            <Show when={error()}>
              <p class="start-error" role="alert">
                {error()}
              </p>
            </Show>

            <Show when={message()}>
              <p class="start-message" role="status">
                {message()}
              </p>
            </Show>
          </div>
        </div>
      )}
    </>
  )
}
