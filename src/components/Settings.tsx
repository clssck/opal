import { X } from 'lucide-solid'
import { type Component, createSignal, For, type JSX, onCleanup, onMount, Show } from 'solid-js'
import { Button } from '~/components/ui/button'
import { Slider } from '~/components/ui/slider'
import { ICON_THEME_OPTIONS } from '../icons/ids'
import {
  ACCENT_OPTIONS,
  FONT_OPTIONS,
  type SettingsWindowBounds,
  TAB_CLOSE_BEHAVIORS,
  TAB_WIDTH_MODES,
} from '../settings'
import {
  forgetVaultOnThisDevice,
  openSnippetsFile,
  resetSettings,
  setFlavor,
  setSetting,
  setSettingsOpen,
  setSettingsWindowBounds,
  showVaultSelector,
  state,
  switchToDemoVault,
} from '../store'
import { FLAVORS, PALETTES } from '../theme/catppuccin'
import { DEMO_VAULT_ACTIONS } from '../vault/demo'
import './Settings.css'

// Font family lives in three independent settings keys, all `string`. The select
// (preset stacks) and the free-text input below it write the SAME key, so the
// user can pick a system stack or type their own local family — never a web font.
type FontKey = 'fontUi' | 'fontText' | 'fontMono'

const SETTINGS_MARGIN = 12
const SETTINGS_DEFAULT_WIDTH = 720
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

const SettingsSection: Component<{
  title: string
  description?: string
  class?: string
  children?: JSX.Element
}> = (props) => (
  <section class={`settings-section${props.class ? ` ${props.class}` : ''}`}>
    <div class="settings-section-header">
      <h3 class="settings-h">{props.title}</h3>
      <Show when={props.description}>
        <p class="settings-description">{props.description}</p>
      </Show>
    </div>
    <div class="settings-section-content">{props.children}</div>
  </section>
)

const FontRow: Component<{ label: string; field: FontKey }> = (props) => (
  <div class="settings-row settings-row-stack">
    <span class="settings-label">{props.label}</span>
    <div class="settings-control settings-font">
      <select
        class="settings-select"
        aria-label={props.label}
        value={state.settings[props.field]}
        onChange={(e) => setSetting(props.field, e.currentTarget.value)}
      >
        <For each={FONT_OPTIONS}>{(opt) => <option value={opt.value}>{opt.label}</option>}</For>
      </select>
      <input
        class="settings-text"
        aria-label={`${props.label} custom font family`}
        type="text"
        spellcheck={false}
        autocomplete="off"
        placeholder="Custom family (system / local only)"
        value={state.settings[props.field]}
        onInput={(e) => setSetting(props.field, e.currentTarget.value)}
      />
    </div>
  </div>
)

export const Settings: Component = () => {
  // Non-modal floating window: drag it by the header, keep it open while you
  // watch the theme/layout change live behind it.
  const [bounds, setBounds] = createSignal(
    state.settings.settingsWindowBounds
      ? clampSettingsBounds(state.settings.settingsWindowBounds)
      : defaultSettingsBounds(),
  )
  let win: HTMLDivElement | undefined
  const [privacyBusy, setPrivacyBusy] = createSignal(false)
  const [privacyError, setPrivacyError] = createSignal<string | null>(null)

  const commitBounds = (next: SettingsWindowBounds): void => {
    const clamped = clampSettingsBounds(next)
    setBounds(clamped)
    setSettingsWindowBounds(clamped)
  }

  const resetAllSettings = (): void => {
    resetSettings()
    setBounds(defaultSettingsBounds())
  }

  onMount(() => {
    const onViewportResize = () => setBounds((current) => clampSettingsBounds(current))
    window.addEventListener('resize', onViewportResize)
    onCleanup(() => window.removeEventListener('resize', onViewportResize))
  })

  const onForgetVault = async (): Promise<void> => {
    setPrivacyBusy(true)
    setPrivacyError(null)
    try {
      await forgetVaultOnThisDevice()
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : String(err))
    } finally {
      setPrivacyBusy(false)
    }
  }

  const onChooseVault = async (): Promise<void> => {
    setPrivacyBusy(true)
    setPrivacyError(null)
    try {
      await showVaultSelector()
      setSettingsOpen(false)
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : String(err))
      setPrivacyBusy(false)
    }
  }

  const onDemoVault = async (reset: boolean): Promise<void> => {
    setPrivacyBusy(true)
    setPrivacyError(null)
    try {
      await switchToDemoVault({ reset })
      setSettingsOpen(false)
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : String(err))
      setPrivacyBusy(false)
    }
  }

  const onDragStart = (e: PointerEvent) => {
    const handle = e.currentTarget
    const el = win
    if (!(handle instanceof HTMLElement) || !el) return
    e.preventDefault()

    const startX = e.clientX
    const startY = e.clientY
    const origin = bounds()
    let pending = origin
    let rafId: number | undefined

    const nextBounds = (ev: PointerEvent) => {
      pending = clampSettingsBounds({
        ...origin,
        x: origin.x + ev.clientX - startX,
        y: origin.y + ev.clientY - startY,
      })
    }
    const schedule = () => {
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        el.style.transform = `translate(${pending.x - origin.x}px, ${pending.y - origin.y}px)`
      })
    }
    const move = (ev: PointerEvent) => {
      nextBounds(ev)
      schedule()
    }
    const finish = (ev: PointerEvent) => {
      nextBounds(ev)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      commitBounds(pending)
      el.style.transform = 'none'
      el.classList.remove('is-dragging')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }

    el.classList.add('is-dragging')
    handle.setPointerCapture(e.pointerId)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  const onResizeStart = (e: PointerEvent) => {
    const handle = e.currentTarget
    const el = win
    if (!(handle instanceof HTMLElement) || !el) return
    e.preventDefault()
    e.stopPropagation()

    const startX = e.clientX
    const startY = e.clientY
    const origin = bounds()
    let pending = origin
    let rafId: number | undefined

    const nextBounds = (ev: PointerEvent) => {
      pending = clampSettingsBounds({
        ...origin,
        width: origin.width + ev.clientX - startX,
        height: origin.height + ev.clientY - startY,
      })
    }
    const schedule = () => {
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        el.style.left = `${pending.x}px`
        el.style.top = `${pending.y}px`
        el.style.width = `${pending.width}px`
        el.style.height = `${pending.height}px`
      })
    }
    const move = (ev: PointerEvent) => {
      nextBounds(ev)
      schedule()
    }
    const finish = (ev: PointerEvent) => {
      nextBounds(ev)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      commitBounds(pending)
      el.classList.remove('is-resizing')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
    }

    el.classList.add('is-resizing')
    handle.setPointerCapture(e.pointerId)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  return (
    <div
      ref={win}
      class="settings-window"
      role="dialog"
      aria-label="Settings"
      style={{
        left: `${bounds().x}px`,
        top: `${bounds().y}px`,
        width: `${bounds().width}px`,
        height: `${bounds().height}px`,
      }}
    >
      <header class="settings-header" onPointerDown={onDragStart}>
        <div class="settings-heading">
          <span class="settings-title">Settings</span>
          <span class="settings-subtitle">Tune appearance, writing, and layout preferences.</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          title="Close (Esc)"
          aria-label="Close settings"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setSettingsOpen(false)}
        >
          <X size={16} />
        </Button>
      </header>

      <div class="settings-body">
        <div class="settings-grid">
          <SettingsSection
            title="Vaults & privacy"
            class="settings-section-wide settings-privacy"
            description="Switch vaults locally without deleting or replacing their files."
          >
            <div class="settings-privacy-layout">
              <p class="settings-privacy-summary">
                The demo is a sandbox in this browser’s private storage. Opening or resetting it
                first saves the current vault, preserves a real vault’s folder access and local
                data, and never writes demo files into that folder.
              </p>
              <div class="settings-privacy-action">
                <div class="settings-vault-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={privacyBusy()}
                    onClick={() => void onChooseVault()}
                  >
                    Choose another vault…
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={privacyBusy()}
                    onClick={() => void onDemoVault(false)}
                  >
                    {DEMO_VAULT_ACTIONS.open.label}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={privacyBusy()}
                    onClick={() => void onDemoVault(true)}
                  >
                    {DEMO_VAULT_ACTIONS.reset.label}
                  </Button>
                </div>
                <p class="settings-privacy-note">
                  Reset affects only the demo. Forgetting below clears saved access and Opal caches,
                  but never vault files.
                </p>
                <Button
                  type="button"
                  variant="secondary"
                  class="settings-forget-btn"
                  disabled={privacyBusy()}
                  onClick={() => void onForgetVault()}
                >
                  {privacyBusy() ? 'Working…' : 'Forget this browser’s saved vault access/cache'}
                </Button>
                <Show when={privacyError()}>
                  <p class="settings-error" role="alert">
                    {privacyError()}
                  </p>
                </Show>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Appearance"
            description="Keep Opal’s palette in sync with your preferred accent and icon style."
          >
            <div class="settings-row">
              <span class="settings-label">Theme</span>
              <div class="settings-control settings-swatches">
                <For each={FLAVORS}>
                  {(f) => (
                    <button
                      type="button"
                      class="settings-swatch settings-swatch-flavor"
                      classList={{ active: state.flavor === f.id }}
                      title={f.label}
                      aria-pressed={state.flavor === f.id}
                      style={{
                        background: PALETTES[f.id].base,
                        'border-color': PALETTES[f.id].surface2,
                      }}
                      onClick={() => setFlavor(f.id)}
                    >
                      <span
                        class="settings-swatch-dot"
                        style={{ background: PALETTES[f.id].mauve }}
                      />
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Accent</span>
              <div class="settings-control settings-swatches">
                <For each={ACCENT_OPTIONS}>
                  {(a) => (
                    <button
                      type="button"
                      class="settings-swatch settings-swatch-accent"
                      classList={{ active: state.settings.accent === a }}
                      title={a}
                      aria-pressed={state.settings.accent === a}
                      style={{ background: a === 'default' ? 'var(--accent)' : `var(--ctp-${a})` }}
                      onClick={() => setSetting('accent', a)}
                    />
                  )}
                </For>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Icons</span>
              <div class="settings-control settings-seg">
                <For each={ICON_THEME_OPTIONS}>
                  {(t) => (
                    <button
                      type="button"
                      class="settings-seg-btn"
                      classList={{ active: state.settings.iconTheme === t.id }}
                      aria-pressed={state.settings.iconTheme === t.id}
                      onClick={() => setSetting('iconTheme', t.id)}
                    >
                      {t.label}
                    </button>
                  )}
                </For>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Writing tools"
            description="Point Opal at a local snippets file for text expansion."
          >
            <div class="settings-row settings-row-stack">
              <span class="settings-label">Snippets file</span>
              <div class="settings-control settings-font">
                <input
                  class="settings-text"
                  aria-label="Snippets file"
                  type="text"
                  spellcheck={false}
                  autocomplete="off"
                  placeholder="snippets.yaml"
                  value={state.settings.snippetsPath}
                  onInput={(e) => setSetting('snippetsPath', e.currentTarget.value)}
                />
                <span class="settings-help">
                  YAML file of "trigger: expansion" lines (e.g. btw: by the way). Triggers must be
                  letters, numbers, or underscore. The file is created on first open.
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  class="settings-snippets-btn"
                  onClick={() => void openSnippetsFile()}
                >
                  Create / open snippets file
                </Button>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Tabs"
            class="settings-section-wide"
            description="Obsidian-style tabs with VS Code-style behavior controls."
          >
            <div class="settings-row">
              <span class="settings-label">Tab width</span>
              <div class="settings-control settings-seg">
                <For each={TAB_WIDTH_MODES}>
                  {(mode) => (
                    <button
                      type="button"
                      class="settings-seg-btn"
                      classList={{ active: state.settings.tabWidthMode === mode }}
                      aria-pressed={state.settings.tabWidthMode === mode}
                      onClick={() => setSetting('tabWidthMode', mode)}
                    >
                      {mode === 'dynamic' ? 'Dynamic' : 'Fixed'}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <Show when={state.settings.tabWidthMode === 'fixed'}>
              <div class="settings-row">
                <span class="settings-label">Fixed width</span>
                <div class="settings-control settings-slider-control">
                  <Slider
                    class="settings-slider"
                    aria-label={['Fixed tab width']}
                    min={96}
                    max={260}
                    step={4}
                    value={[state.settings.tabWidth]}
                    onValueChange={({ value }) => setSetting('tabWidth', value[0])}
                  />
                  <span class="settings-val">{state.settings.tabWidth}px</span>
                </div>
              </div>
            </Show>

            <Show when={state.settings.tabWidthMode === 'dynamic'}>
              <div class="settings-row">
                <span class="settings-label">Visible tabs</span>
                <div class="settings-control settings-slider-control">
                  <Slider
                    class="settings-slider"
                    aria-label={['Maximum visible tabs before scrolling']}
                    min={1}
                    max={30}
                    step={1}
                    value={[state.settings.maxVisibleTabs]}
                    onValueChange={({ value }) => setSetting('maxVisibleTabs', value[0])}
                  />
                  <span class="settings-val">{state.settings.maxVisibleTabs}</span>
                </div>
              </div>
            </Show>

            <div class="settings-row">
              <span class="settings-label">On close</span>
              <div class="settings-control settings-seg">
                <For each={TAB_CLOSE_BEHAVIORS}>
                  {(behavior) => (
                    <button
                      type="button"
                      class="settings-seg-btn"
                      classList={{ active: state.settings.tabCloseBehavior === behavior }}
                      aria-pressed={state.settings.tabCloseBehavior === behavior}
                      onClick={() => setSetting('tabCloseBehavior', behavior)}
                    >
                      {behavior === 'right' ? 'Right' : behavior === 'left' ? 'Left' : 'Recent'}
                    </button>
                  )}
                </For>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Preview reuse</span>
              <div class="settings-control settings-seg">
                <button
                  type="button"
                  class="settings-seg-btn"
                  classList={{ active: state.settings.tabReusePreview }}
                  aria-pressed={state.settings.tabReusePreview}
                  onClick={() => setSetting('tabReusePreview', true)}
                >
                  Reuse
                </button>
                <button
                  type="button"
                  class="settings-seg-btn"
                  classList={{ active: !state.settings.tabReusePreview }}
                  aria-pressed={!state.settings.tabReusePreview}
                  onClick={() => setSetting('tabReusePreview', false)}
                >
                  New tab
                </button>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Open limit</span>
              <div class="settings-control settings-seg">
                <button
                  type="button"
                  class="settings-seg-btn"
                  classList={{ active: !state.settings.tabOpenLimitEnabled }}
                  aria-pressed={!state.settings.tabOpenLimitEnabled}
                  onClick={() => setSetting('tabOpenLimitEnabled', false)}
                >
                  Off
                </button>
                <button
                  type="button"
                  class="settings-seg-btn"
                  classList={{ active: state.settings.tabOpenLimitEnabled }}
                  aria-pressed={state.settings.tabOpenLimitEnabled}
                  onClick={() => setSetting('tabOpenLimitEnabled', true)}
                >
                  On
                </button>
              </div>
            </div>

            <Show when={state.settings.tabOpenLimitEnabled}>
              <div class="settings-row">
                <span class="settings-label">Open editors per pane</span>
                <div class="settings-control settings-slider-control">
                  <Slider
                    class="settings-slider"
                    aria-label={['Maximum open editors per pane']}
                    min={1}
                    max={60}
                    step={1}
                    value={[state.settings.tabOpenLimit]}
                    onValueChange={({ value }) => setSetting('tabOpenLimit', value[0])}
                  />
                  <span class="settings-val">{state.settings.tabOpenLimit}</span>
                </div>
              </div>
            </Show>
          </SettingsSection>

          <SettingsSection
            title="Typography"
            class="settings-section-wide"
            description="Use preset stacks or type a local font family for each surface."
          >
            <FontRow label="Interface" field="fontUi" />
            <FontRow label="Reading" field="fontText" />
            <FontRow label="Monospace" field="fontMono" />

            <div class="settings-row">
              <span class="settings-label">Font size</span>
              <div class="settings-control settings-slider-control">
                <Slider
                  class="settings-slider"
                  aria-label={['Font size']}
                  min={12}
                  max={22}
                  step={1}
                  value={[state.settings.fontSize]}
                  onValueChange={({ value }) => setSetting('fontSize', value[0])}
                />
                <span class="settings-val">{state.settings.fontSize}px</span>
              </div>
            </div>
          </SettingsSection>

          <SettingsSection
            title="Reading layout"
            class="settings-section-wide"
            description="Adjust measure, rhythm, and heading scale for the editor."
          >
            <div class="settings-row">
              <span class="settings-label">Line width</span>
              <div class="settings-control settings-slider-control">
                <Slider
                  class="settings-slider"
                  aria-label={['Line width']}
                  min={560}
                  max={1100}
                  step={10}
                  value={[state.settings.lineWidth]}
                  onValueChange={({ value }) => setSetting('lineWidth', value[0])}
                />
                <span class="settings-val">{state.settings.lineWidth}px</span>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Line height</span>
              <div class="settings-control settings-slider-control">
                <Slider
                  class="settings-slider"
                  aria-label={['Line height']}
                  min={1.3}
                  max={2.2}
                  step={0.05}
                  value={[state.settings.lineHeight]}
                  onValueChange={({ value }) => setSetting('lineHeight', value[0])}
                />
                <span class="settings-val">{state.settings.lineHeight.toFixed(2)}</span>
              </div>
            </div>

            <div class="settings-row">
              <span class="settings-label">Heading scale</span>
              <div class="settings-control settings-slider-control">
                <Slider
                  class="settings-slider"
                  aria-label={['Heading scale']}
                  min={0.85}
                  max={1.4}
                  step={0.05}
                  value={[state.settings.headingScale]}
                  onValueChange={({ value }) => setSetting('headingScale', value[0])}
                />
                <span class="settings-val">{state.settings.headingScale.toFixed(2)}×</span>
              </div>
            </div>
          </SettingsSection>
        </div>
      </div>

      <footer class="settings-footer">
        <div class="settings-footer-copy">
          <span class="settings-footer-title">Need a clean slate?</span>
          <span class="settings-footer-text">Restore default preferences and window size.</span>
        </div>
        <Button type="button" variant="secondary" onClick={resetAllSettings}>
          Reset to defaults
        </Button>
      </footer>
      <div class="settings-resize-handle" aria-hidden="true" onPointerDown={onResizeStart} />
    </div>
  )
}
