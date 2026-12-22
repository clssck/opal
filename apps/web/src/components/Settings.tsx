import { modules, WORD_COMPLETION_SOURCES } from '@opal/core/modules'
import { validSnippetPath } from '@opal/core/snippets'
import { PREFERENCES_HELP } from '@opal/core/preferences'
import { confirmPreferences } from '@opal/core/preferences-ui'
import type { JSX } from '@solidjs/web'
import { type Component, createSignal, flush, For, onSettled, Show, untrack } from 'solid-js'
import { Check, X } from '~/icons/lucide'
import { Button } from '~/components/ui/button'
import { overlayFocusTracker } from '~/components/ui/overlayFocus'
import { Slider } from '~/components/ui/slider'
import { ICON_THEME_OPTIONS } from '../icons/ids'
import {
  ACCENT_OPTIONS,
  FONT_MAX,
  FONT_MIN,
  FONT_OPTIONS,
  type SettingsWindowBounds,
  TAB_CLOSE_BEHAVIORS,
  TAB_WIDTH_MODES,
} from '../settings'
import {
  configureFolderTemplates,
  editSnippetsFile,
  forgetVaultOnThisDevice,
  getTaskPlanner,
  loadPreferencesFromVault,
  openSnippetsFile,
  resetSettings,
  savePreferencesToVault,
  setFlavor,
  setOverlay,
  setSetting,
  setSettingsOpen,
  setSettingsWindowBounds,
  showVaultSelector,
  type SnippetSession,
  state,
  switchToDemoVault,
} from '../store'
import { SnippetEditor } from './SnippetEditor'
import { FLAVORS, PALETTES } from '../theme/catppuccin'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import './Settings.css'

// Font family lives in three independent settings keys, all `string`. The select
// (preset stacks) and the free-text input below it write the SAME key, so the
// user can pick a system stack or type their own local family — never a web font.
type FontKey = 'fontUi' | 'fontText' | 'fontMono'

const SETTINGS_MARGIN = 12
const SETTINGS_DEFAULT_WIDTH = 560
const SETTINGS_DEFAULT_HEIGHT = 680
const SETTINGS_MIN_WIDTH = 320
const SETTINGS_MIN_HEIGHT = 300

function clampSettingsBounds(bounds: SettingsWindowBounds): SettingsWindowBounds {
  const availWidth = Math.max(1, window.innerWidth - SETTINGS_MARGIN * 2)
  const availHeight = Math.max(1, window.innerHeight - SETTINGS_MARGIN * 2)
  const minWidth = Math.min(SETTINGS_MIN_WIDTH, availWidth)
  const minHeight = Math.min(SETTINGS_MIN_HEIGHT, availHeight)
  const width = Math.round(Math.min(availWidth, Math.max(minWidth, bounds.width)))
  const height = Math.round(Math.min(availHeight, Math.max(minHeight, bounds.height)))
  const maxX = Math.max(SETTINGS_MARGIN, window.innerWidth - width - SETTINGS_MARGIN)
  const maxY = Math.max(SETTINGS_MARGIN, window.innerHeight - height - SETTINGS_MARGIN)
  return {
    x: Math.round(Math.min(maxX, Math.max(SETTINGS_MARGIN, bounds.x))),
    y: Math.round(Math.min(maxY, Math.max(SETTINGS_MARGIN, bounds.y))),
    width,
    height,
  }
}

function defaultSettingsBounds(): SettingsWindowBounds {
  const width = Math.min(SETTINGS_DEFAULT_WIDTH, window.innerWidth - SETTINGS_MARGIN * 2)
  const height = Math.min(SETTINGS_DEFAULT_HEIGHT, window.innerHeight - SETTINGS_MARGIN * 2)
  const y =
    window.innerWidth <= 520
      ? SETTINGS_MARGIN
      : Math.min(64, Math.max(SETTINGS_MARGIN, window.innerHeight - height - SETTINGS_MARGIN))
  return clampSettingsBounds({
    x: Math.max(SETTINGS_MARGIN, window.innerWidth - width - SETTINGS_MARGIN),
    y,
    width,
    height,
  })
}

const SettingsSection: Component<{ title: string; children?: JSX.Element }> = (props) => (
  <section class='settings-section'>
    <h3 class='settings-h'>{props.title}</h3>
    <div class='settings-section-content'>{props.children}</div>
  </section>
)

const FontRow: Component<{ label: string; field: FontKey }> = (props) => (
  <div class='settings-row settings-row-stack'>
    <span class='settings-label'>{props.label}</span>
    <div class='settings-control settings-font'>
      <select
        class='settings-select'
        aria-label={props.label}
        value={state.settings[props.field]}
        onChange={(e) => setSetting(props.field, e.currentTarget.value)}
      >
        <For each={FONT_OPTIONS}>{(opt) => <option value={opt.value}>{opt.label}</option>}</For>
      </select>
      <input
        class='settings-text'
        aria-label={`${props.label} custom font family`}
        type='text'
        spellcheck={false}
        autocomplete='off'
        placeholder='Custom family (system / local only)'
        value={state.settings[props.field]}
        onInput={(e) => setSetting(props.field, e.currentTarget.value)}
      />
    </div>
  </div>
)

export const Settings: Component = () => {
  // Non-modal floating window: drag it by the header, keep it open while you
  // watch the theme/layout change live behind it.
  let currentBounds = untrack(() => {
    const saved = state.settings.settingsWindowBounds
    return saved ? clampSettingsBounds(saved) : defaultSettingsBounds()
  })
  const [bounds, setBounds] = createSignal(currentBounds)
  let win: HTMLDivElement | undefined
  let closeButton!: HTMLButtonElement
  let stopGesture: (() => void) | undefined
  let privacyInProgress = false
  const [privacyBusy, setPrivacyBusy] = createSignal(false)
  const [privacyError, setPrivacyError] = createSignal<string | null>(null)
  // What the Snippets file field holds while it is not a usable path. A usable path
  // is applied at once; an unusable one stays here and the saved path is kept.
  const [snippetsDraft, setSnippetsDraft] = createSignal<string | null>(null)
  const snippetsPathProblem = () => {
    const draft = snippetsDraft()
    return draft !== null && !validSnippetPath(draft.trim())
  }
  let snippetEditButton!: HTMLButtonElement
  let snippetOpening = false
  const [snippetBusy, setSnippetBusy] = createSignal(false)
  const [snippetSession, setSnippetSession] = createSignal<SnippetSession | null>(null)
  const [snippetOpenError, setSnippetOpenError] = createSignal(false)

  const editSnippets = async (): Promise<void> => {
    if (snippetOpening) return
    snippetOpening = true
    setSnippetBusy(true)
    setSnippetOpenError(false)
    try {
      const session = await editSnippetsFile()
      if (win?.isConnected) setSnippetSession(session)
    } catch {
      snippetOpening = false
      setSnippetBusy(false)
      setSnippetOpenError(true)
      flush()
      if (document.activeElement === document.body) snippetEditButton.focus()
    }
  }

  const closeSnippetEditor = (): void => {
    // Settings is non-modal; don't pull focus back from somewhere else.
    const restoreFocus =
      document.activeElement === document.body || win?.contains(document.activeElement)
    snippetOpening = false
    setSnippetBusy(false)
    setSnippetSession(null)
    flush()
    if (restoreFocus) snippetEditButton.focus()
  }
  let preferencesInProgress = false
  const [preferencesBusy, setPreferencesBusy] = createSignal(false)
  const [preferencesResult, setPreferencesResult] = createSignal<{
    ok: boolean
    text: string
  } | null>(null)

  const runPreferencesAction = async (task: () => Promise<string | null>): Promise<void> => {
    if (preferencesInProgress) return
    preferencesInProgress = true
    setPreferencesBusy(true)
    setPreferencesResult(null)
    try {
      const text = await task()
      setPreferencesResult(text === null ? null : { ok: true, text })
    } catch (err) {
      setPreferencesResult({ ok: false, text: err instanceof Error ? err.message : String(err) })
    } finally {
      preferencesInProgress = false
      setPreferencesBusy(false)
    }
  }

  const updateBounds = (next: SettingsWindowBounds): void => {
    currentBounds = next
    setBounds(next)
  }

  const resetAllSettings = (): void => {
    stopGesture?.()
    setSnippetsDraft(null)
    resetSettings()
    updateBounds(defaultSettingsBounds())
  }

  onSettled(() => {
    // A palette command may still have a deferred focus restore pending.
    const opener = overlayFocusTracker.prefer(closeButton) ?? document.activeElement
    // Crossing the narrow breakpoint remounts the editor, but not its tab.
    const pane = opener?.matches('.cm-content') ? opener.closest('[role=tabpanel]') : null
    const tab = pane?.getAttribute('aria-labelledby')
    closeButton.focus({ preventScroll: true })
    const onViewportResize = () => {
      stopGesture?.()
      updateBounds(clampSettingsBounds(currentBounds))
    }
    window.addEventListener('resize', onViewportResize)
    return () => {
      stopGesture?.()
      window.removeEventListener('resize', onViewportResize)
      // Settings is non-modal. Don't take focus back from a different pane.
      if (document.activeElement !== document.body && !win?.contains(document.activeElement)) return
      if (opener instanceof HTMLElement && opener.isConnected) {
        opener.focus({ preventScroll: true })
      } else if (pane && tab) {
        const replacement = document.getElementById(pane.id)
        if (replacement?.getAttribute('aria-labelledby') === tab)
          replacement.querySelector<HTMLElement>('.cm-content')?.focus({ preventScroll: true })
      }
    }
  })

  const runPrivacyAction = async (task: () => Promise<void>, close = false): Promise<void> => {
    if (privacyInProgress) return
    privacyInProgress = true
    setPrivacyBusy(true)
    setPrivacyError(null)
    try {
      await task()
      if (close && win?.isConnected) setSettingsOpen(false)
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : String(err))
    } finally {
      privacyInProgress = false
      setPrivacyBusy(false)
    }
  }

  const startGesture = (e: PointerEvent, resize: boolean): void => {
    const handle = e.currentTarget
    const el = win
    if (stopGesture || !(handle instanceof HTMLElement) || !el) return
    e.preventDefault()
    if (resize) e.stopPropagation()

    const { clientX: startX, clientY: startY, pointerId } = e
    const origin = currentBounds
    const gestureClass = resize ? 'is-resizing' : 'is-dragging'
    let pending = origin
    let rafId: number | undefined

    const nextBounds = (ev: PointerEvent) => {
      const dx = ev.clientX - startX
      const dy = ev.clientY - startY
      pending = clampSettingsBounds(
        resize
          ? { ...origin, width: origin.width + dx, height: origin.height + dy }
          : { ...origin, x: origin.x + dx, y: origin.y + dy },
      )
    }
    const applyResize = (next: SettingsWindowBounds) => {
      el.style.left = `${next.x}px`
      el.style.top = `${next.y}px`
      el.style.width = `${next.width}px`
      el.style.height = `${next.height}px`
    }
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      nextBounds(ev)
      if (rafId !== undefined) return
      rafId = window.requestAnimationFrame(() => {
        rafId = undefined
        if (resize) applyResize(pending)
        else el.style.transform = `translate(${pending.x - origin.x}px, ${pending.y - origin.y}px)`
      })
    }
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return
      if (ev.type === 'pointerup') nextBounds(ev)
      stop()
      updateBounds(pending)
      setSettingsWindowBounds(pending)
    }
    const stop = () => {
      stopGesture = undefined
      if (rafId !== undefined) window.cancelAnimationFrame(rafId)
      if (resize) applyResize(currentBounds)
      else el.style.removeProperty('transform')
      el.classList.remove(gestureClass)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      handle.removeEventListener('lostpointercapture', finish)
      if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId)
    }

    handle.setPointerCapture(pointerId)
    stopGesture = stop
    el.classList.add(gestureClass)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
    handle.addEventListener('lostpointercapture', finish)
  }

  return (
    <div
      ref={win}
      class='settings-window'
      role='dialog'
      aria-label='Settings'
      style={{
        left: `${bounds().x}px`,
        top: `${bounds().y}px`,
        width: `${bounds().width}px`,
        height: `${bounds().height}px`,
      }}
    >
      <header class='settings-header' onPointerDown={(e) => startGesture(e, false)}>
        <h2 class='settings-title'>Settings</h2>
        <Button
          variant='ghost'
          size='icon-sm'
          ref={closeButton}
          title='Close (Esc)'
          aria-label='Close settings'
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setSettingsOpen(false)}
        >
          <X size={16} />
        </Button>
      </header>

      <div class='settings-body'>
        <div class='settings-grid'>
          <SettingsSection title='Vault'>
            <div class='settings-actions'>
              <Button
                variant='secondary'
                disabled={privacyBusy()}
                onClick={() => void runPrivacyAction(showVaultSelector, true)}
              >
                Choose vault…
              </Button>
              <Button
                variant='secondary'
                disabled={privacyBusy()}
                onClick={() =>
                  void runPrivacyAction(() => switchToDemoVault({ reset: false }), true)
                }
              >
                {DEMO_VAULT_ACTIONS.open.label}
              </Button>
              <Button
                variant='ghost'
                disabled={privacyBusy()}
                onClick={() =>
                  void runPrivacyAction(() => switchToDemoVault({ reset: true }), true)
                }
              >
                {DEMO_VAULT_ACTIONS.reset.label}
              </Button>
            </div>
            <p class='settings-help'>
              The demo lives in this browser’s storage. Switching saves the current vault first and
              never writes demo files into a real folder.
            </p>
            <div class='settings-danger'>
              <Button
                variant='danger'
                disabled={privacyBusy()}
                onClick={() => void runPrivacyAction(forgetVaultOnThisDevice)}
              >
                {privacyBusy() ? 'Working…' : 'Forget vault access on this device'}
              </Button>
              <p class='settings-help'>
                Clears saved folder access and Opal’s local caches. Notes on disk are untouched.
              </p>
            </div>
            <Show when={privacyError()}>
              <p class='settings-error' role='alert'>
                {privacyError()}
              </p>
            </Show>
          </SettingsSection>

          <SettingsSection title='Portable preferences'>
            <p class='settings-help' id='portable-preferences-help'>
              {PREFERENCES_HELP}
            </p>
            <div class='settings-actions'>
              <Button
                variant='secondary'
                aria-describedby='portable-preferences-help'
                disabled={
                  state.status !== 'ready' ||
                  state.editorMutationFrozen ||
                  preferencesBusy() ||
                  privacyBusy()
                }
                onClick={() => void runPreferencesAction(savePreferencesToVault)}
              >
                Save to vault
              </Button>
              <Button
                variant='secondary'
                aria-describedby='portable-preferences-help'
                disabled={
                  state.status !== 'ready' ||
                  state.editorMutationFrozen ||
                  preferencesBusy() ||
                  privacyBusy()
                }
                onClick={() =>
                  void runPreferencesAction(() =>
                    loadPreferencesFromVault((preferences) =>
                      confirmPreferences(document.body, preferences),
                    ),
                  )
                }
              >
                Load from vault
              </Button>
            </div>
            <Show when={preferencesResult()}>
              {(result) => (
                <p
                  class={result().ok ? 'settings-help' : 'settings-error'}
                  role={result().ok ? 'status' : 'alert'}
                  data-preferences-result={result().ok ? 'ok' : 'error'}
                >
                  {result().text}
                </p>
              )}
            </Show>
          </SettingsSection>

          <SettingsSection title='Modules'>
            <For each={modules}>
              {(module) => (
                <label class='settings-module'>
                  <span class='settings-label' id={`module-${module.id}-name`}>
                    {module.name}
                  </span>
                  <span class='settings-help' id={`module-${module.id}-help`}>
                    {module.description}
                  </span>
                  <input
                    type='checkbox'
                    class='size-4 accent-[var(--accent)]'
                    aria-labelledby={`module-${module.id}-name`}
                    aria-describedby={`module-${module.id}-help`}
                    checked={state.settings.modules[module.id]}
                    onChange={(event) =>
                      setSetting('modules', {
                        ...state.settings.modules,
                        [module.id]: event.currentTarget.checked,
                      })
                    }
                  />
                </label>
              )}
            </For>
          </SettingsSection>

          <Show when={state.settings.modules.tasks}>
            <SettingsSection title='Tasks & Calendar'>
              <p class='settings-help'>
                Configure custom checkbox states and save your task queries in the dashboard.
              </p>
              <div class='settings-actions'>
                <Button
                  variant='secondary'
                  disabled={state.status !== 'ready' || !getTaskPlanner()}
                  onClick={() => {
                    setSettingsOpen(false)
                    setOverlay('planner', true)
                  }}
                >
                  Open dashboard
                </Button>
              </div>
            </SettingsSection>
          </Show>
          <Show when={state.settings.modules.folders}>
            <SettingsSection title='Folder templates'>
              <p class='settings-help'>
                Choose a library of Markdown templates and set which template new notes use in each
                folder. These settings apply to the current vault.
              </p>
              <div class='settings-actions'>
                <Button
                  variant='secondary'
                  disabled={state.status !== 'ready' || state.editorMutationFrozen}
                  onClick={() => void configureFolderTemplates()}
                >
                  Configure folder templates…
                </Button>
              </div>
            </SettingsSection>
          </Show>

          <SettingsSection title='Appearance'>
            <div class='settings-row'>
              <span class='settings-label'>Theme</span>
              <div class='settings-control settings-swatches'>
                <For each={FLAVORS}>
                  {(f) => (
                    <button
                      type='button'
                      class='settings-swatch settings-swatch-flavor'
                      title={f.label}
                      aria-pressed={state.flavor === f.id ? 'true' : 'false'}
                      style={{
                        background: PALETTES[f.id].base,
                        'border-color': PALETTES[f.id].surface2,
                      }}
                      onClick={() => setFlavor(f.id)}
                    >
                      <Show
                        when={state.flavor === f.id}
                        fallback={
                          <span
                            class='settings-swatch-dot'
                            style={{ background: PALETTES[f.id].mauve }}
                          />
                        }
                      >
                        <span class='settings-swatch-check' aria-hidden='true'>
                          <Check size={14} />
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Accent</span>
              <div class='settings-control settings-swatches'>
                <For each={ACCENT_OPTIONS}>
                  {(a) => (
                    <button
                      type='button'
                      class='settings-swatch settings-swatch-accent'
                      title={a}
                      aria-pressed={state.settings.accent === a ? 'true' : 'false'}
                      style={{ background: a === 'default' ? 'var(--accent)' : `var(--ctp-${a})` }}
                      onClick={() => setSetting('accent', a)}
                    >
                      <Show when={state.settings.accent === a}>
                        <span class='settings-swatch-check' aria-hidden='true'>
                          <Check size={14} />
                        </span>
                      </Show>
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Icons</span>
              <select
                class='settings-select settings-control'
                aria-label='Icon theme'
                value={state.settings.iconTheme}
                onChange={(e) => {
                  const next = ICON_THEME_OPTIONS.find((t) => t.id === e.currentTarget.value)
                  if (next) setSetting('iconTheme', next.id)
                }}
              >
                <For each={ICON_THEME_OPTIONS}>
                  {(t) => <option value={t.id}>{t.label}</option>}
                </For>
              </select>
            </div>
          </SettingsSection>

          <SettingsSection title='Writing'>
            <div class='settings-row settings-row-stack'>
              <span class='settings-label'>Word completion</span>
              <div class='settings-control settings-font'>
                <div class='settings-seg'>
                  <For each={WORD_COMPLETION_SOURCES}>
                    {(source) => (
                      <button
                        type='button'
                        class={[
                          'settings-seg-btn',
                          { active: state.settings.wordCompletion === source },
                        ]}
                        aria-pressed={state.settings.wordCompletion === source ? 'true' : 'false'}
                        onClick={() => setSetting('wordCompletion', source)}
                      >
                        {source === 'vault'
                          ? 'Whole vault'
                          : source === 'note'
                            ? 'This note'
                            : 'Off'}
                      </button>
                    )}
                  </For>
                </div>
                <span class='settings-help'>
                  Whole vault ranks words by what usually follows the previous two words in your
                  notes. Press <kbd>Ctrl</kbd>+<kbd>Space</kbd> after a space to predict the next
                  word.
                </span>
              </div>
            </div>

            <div class='settings-row settings-row-stack'>
              <span class='settings-label'>Snippets file</span>
              <div class='settings-control settings-font'>
                <input
                  class='settings-text'
                  aria-label='Snippets file'
                  aria-invalid={snippetsPathProblem() ? 'true' : undefined}
                  aria-describedby={snippetsPathProblem() ? 'snippets-file-error' : undefined}
                  type='text'
                  spellcheck={false}
                  autocomplete='off'
                  placeholder='snippets.yaml'
                  disabled={snippetBusy()}
                  value={snippetsDraft() ?? state.settings.snippetsPath}
                  onInput={(e) => {
                    const value = e.currentTarget.value
                    const path = value.trim()
                    if (validSnippetPath(path)) {
                      setSnippetsDraft(null)
                      if (path !== state.settings.snippetsPath) setSetting('snippetsPath', path)
                    } else {
                      setSnippetsDraft(value)
                    }
                  }}
                />
                <Show when={snippetsPathProblem()}>
                  <span class='settings-error' id='snippets-file-error' role='alert'>
                    Choose a vault-relative .yaml or .yml file, e.g. Writing/snippets.yaml. The
                    previous path is still in use.
                  </span>
                </Show>
                <span class='settings-help'>
                  YAML lines of <code>trigger: expansion</code>, e.g. <code>btw: by the way</code>.
                  Created on first open.
                </span>
                <div class='settings-actions'>
                  <Button
                    variant='secondary'
                    ref={snippetEditButton}
                    disabled={
                      snippetBusy() ||
                      snippetsPathProblem() ||
                      !state.settings.snippetsPath ||
                      state.status !== 'ready' ||
                      state.editorMutationFrozen
                    }
                    onClick={() => void editSnippets()}
                  >
                    Edit
                  </Button>
                  <Button
                    variant='secondary'
                    disabled={snippetBusy() || snippetsPathProblem()}
                    onClick={() => void openSnippetsFile()}
                  >
                    Open snippets file
                  </Button>
                </div>
                <Show when={snippetOpenError()}>
                  <span class='settings-error' role='alert'>
                    Could not open the snippets file.
                  </span>
                </Show>
              </div>
            </div>
            <Show when={snippetSession()}>
              {(session) => <SnippetEditor session={session()} onClose={closeSnippetEditor} />}
            </Show>
          </SettingsSection>

          <SettingsSection title='Tabs'>
            <div class='settings-row'>
              <span class='settings-label'>Tab width</span>
              <div class='settings-control settings-seg'>
                <For each={TAB_WIDTH_MODES}>
                  {(mode) => (
                    <button
                      type='button'
                      class={['settings-seg-btn', { active: state.settings.tabWidthMode === mode }]}
                      aria-pressed={state.settings.tabWidthMode === mode ? 'true' : 'false'}
                      onClick={() => setSetting('tabWidthMode', mode)}
                    >
                      {mode === 'dynamic' ? 'Dynamic' : 'Fixed'}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <Show when={state.settings.tabWidthMode === 'fixed'}>
              <div class='settings-row'>
                <span class='settings-label'>Fixed width</span>
                <div class='settings-control settings-slider-control'>
                  <Slider
                    class='settings-slider'
                    aria-label={['Fixed tab width']}
                    min={96}
                    max={260}
                    step={4}
                    value={[state.settings.tabWidth]}
                    onValueChange={({ value }) => setSetting('tabWidth', value[0])}
                  />
                  <span class='settings-val'>{state.settings.tabWidth}px</span>
                </div>
              </div>
            </Show>

            <Show when={state.settings.tabWidthMode === 'dynamic'}>
              <div class='settings-row'>
                <span class='settings-label'>Visible tabs</span>
                <div class='settings-control settings-slider-control'>
                  <Slider
                    class='settings-slider'
                    aria-label={['Maximum visible tabs before scrolling']}
                    min={1}
                    max={30}
                    step={1}
                    value={[state.settings.maxVisibleTabs]}
                    onValueChange={({ value }) => setSetting('maxVisibleTabs', value[0])}
                  />
                  <span class='settings-val'>{state.settings.maxVisibleTabs}</span>
                </div>
              </div>
            </Show>

            <div class='settings-row'>
              <span class='settings-label'>On close</span>
              <div class='settings-control settings-seg'>
                <For each={TAB_CLOSE_BEHAVIORS}>
                  {(behavior) => (
                    <button
                      type='button'
                      class={[
                        'settings-seg-btn',
                        { active: state.settings.tabCloseBehavior === behavior },
                      ]}
                      aria-pressed={state.settings.tabCloseBehavior === behavior ? 'true' : 'false'}
                      onClick={() => setSetting('tabCloseBehavior', behavior)}
                    >
                      {behavior === 'right' ? 'Right' : behavior === 'left' ? 'Left' : 'Recent'}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Preview reuse</span>
              <div class='settings-control settings-seg'>
                <button
                  type='button'
                  class={['settings-seg-btn', { active: state.settings.tabReusePreview }]}
                  aria-pressed={state.settings.tabReusePreview ? 'true' : 'false'}
                  onClick={() => setSetting('tabReusePreview', true)}
                >
                  Reuse
                </button>
                <button
                  type='button'
                  class={['settings-seg-btn', { active: !state.settings.tabReusePreview }]}
                  aria-pressed={state.settings.tabReusePreview ? 'false' : 'true'}
                  onClick={() => setSetting('tabReusePreview', false)}
                >
                  New tab
                </button>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Open limit</span>
              <div class='settings-control settings-seg'>
                <button
                  type='button'
                  class={['settings-seg-btn', { active: !state.settings.tabOpenLimitEnabled }]}
                  aria-pressed={state.settings.tabOpenLimitEnabled ? 'false' : 'true'}
                  onClick={() => setSetting('tabOpenLimitEnabled', false)}
                >
                  Off
                </button>
                <button
                  type='button'
                  class={['settings-seg-btn', { active: state.settings.tabOpenLimitEnabled }]}
                  aria-pressed={state.settings.tabOpenLimitEnabled ? 'true' : 'false'}
                  onClick={() => setSetting('tabOpenLimitEnabled', true)}
                >
                  On
                </button>
              </div>
            </div>

            <Show when={state.settings.tabOpenLimitEnabled}>
              <div class='settings-row'>
                <span class='settings-label'>Open editors per pane</span>
                <div class='settings-control settings-slider-control'>
                  <Slider
                    class='settings-slider'
                    aria-label={['Maximum open editors per pane']}
                    min={1}
                    max={60}
                    step={1}
                    value={[state.settings.tabOpenLimit]}
                    onValueChange={({ value }) => setSetting('tabOpenLimit', value[0])}
                  />
                  <span class='settings-val'>{state.settings.tabOpenLimit}</span>
                </div>
              </div>
            </Show>
          </SettingsSection>

          <SettingsSection title='Typography'>
            <FontRow label='Interface' field='fontUi' />
            <FontRow label='Reading' field='fontText' />
            <FontRow label='Monospace' field='fontMono' />

            <div class='settings-row'>
              <span class='settings-label'>Font size</span>
              <div class='settings-control settings-slider-control'>
                <Slider
                  class='settings-slider'
                  aria-label={['Font size']}
                  min={FONT_MIN}
                  max={FONT_MAX}
                  step={1}
                  value={[state.settings.fontSize]}
                  onValueChange={({ value }) => setSetting('fontSize', value[0])}
                />
                <span class='settings-val'>{state.settings.fontSize}px</span>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection title='Reading layout'>
            <div class='settings-row'>
              <span class='settings-label'>Line width</span>
              <div class='settings-control settings-slider-control'>
                <Slider
                  class='settings-slider'
                  aria-label={['Line width']}
                  min={560}
                  max={1100}
                  step={10}
                  value={[state.settings.lineWidth]}
                  onValueChange={({ value }) => setSetting('lineWidth', value[0])}
                />
                <span class='settings-val'>{state.settings.lineWidth}px</span>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Line height</span>
              <div class='settings-control settings-slider-control'>
                <Slider
                  class='settings-slider'
                  aria-label={['Line height']}
                  min={1.3}
                  max={2.2}
                  step={0.05}
                  value={[state.settings.lineHeight]}
                  onValueChange={({ value }) => setSetting('lineHeight', value[0])}
                />
                <span class='settings-val'>{state.settings.lineHeight.toFixed(2)}</span>
              </div>
            </div>

            <div class='settings-row'>
              <span class='settings-label'>Heading scale</span>
              <div class='settings-control settings-slider-control'>
                <Slider
                  class='settings-slider'
                  aria-label={['Heading scale']}
                  min={0.85}
                  max={1.4}
                  step={0.05}
                  value={[state.settings.headingScale]}
                  onValueChange={({ value }) => setSetting('headingScale', value[0])}
                />
                <span class='settings-val'>{state.settings.headingScale.toFixed(2)}×</span>
              </div>
            </div>
          </SettingsSection>
        </div>
      </div>

      <footer class='settings-footer'>
        <Button variant='ghost' onClick={resetAllSettings}>
          Reset to defaults
        </Button>
      </footer>
      <div
        class='settings-resize-handle'
        aria-hidden='true'
        onPointerDown={(e) => startGesture(e, true)}
      />
    </div>
  )
}
