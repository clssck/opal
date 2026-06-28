import { X } from 'lucide-solid'
import { type Component, createSignal, For, Show } from 'solid-js'
import { Button } from '~/components/ui/button'
import { Slider } from '~/components/ui/slider'
import { ICON_THEME_OPTIONS } from '../icons/ids'
import { ACCENT_OPTIONS, FONT_OPTIONS } from '../settings'
import {
  forgetVaultOnThisDevice,
  openSnippetsFile,
  resetSettings,
  setFlavor,
  setSetting,
  setSettingsOpen,
  state,
} from '../store'
import { FLAVORS, PALETTES } from '../theme/catppuccin'
import './Settings.css'

// Font family lives in three independent settings keys, all `string`. The select
// (preset stacks) and the free-text input below it write the SAME key, so the
// user can pick a system stack or type their own local family — never a web font.
type FontKey = 'fontUi' | 'fontText' | 'fontMono'

const SETTINGS_MARGIN = 12
const SETTINGS_WIDTH = 420

function initialSettingsPos(): { x: number; y: number } {
  const width = Math.min(SETTINGS_WIDTH, window.innerWidth - SETTINGS_MARGIN * 2)
  const y =
    window.innerWidth <= 520
      ? SETTINGS_MARGIN
      : Math.min(64, Math.max(SETTINGS_MARGIN, window.innerHeight - 80))
  return {
    x: Math.max(SETTINGS_MARGIN, window.innerWidth - width - SETTINGS_MARGIN),
    y,
  }
}

const FontRow: Component<{ label: string; field: FontKey }> = (props) => (
  <div class="settings-row settings-row-stack">
    <span class="settings-label">{props.label}</span>
    <div class="settings-font">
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
  const [pos, setPos] = createSignal(initialSettingsPos())
  let win: HTMLDivElement | undefined
  const [privacyBusy, setPrivacyBusy] = createSignal(false)
  const [privacyError, setPrivacyError] = createSignal<string | null>(null)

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

  const onDragStart = (e: PointerEvent) => {
    const handle = e.currentTarget
    const el = win
    if (!(handle instanceof HTMLElement) || !el) return
    e.preventDefault()

    const startX = e.clientX
    const startY = e.clientY
    const origin = pos()
    const width = el.offsetWidth
    const maxX = Math.max(8, window.innerWidth - width - 8)
    let pendingDx = 0
    let pendingDy = 0
    let rafId: number | undefined

    const nextDelta = (ev: PointerEvent) => {
      const x = Math.max(8, Math.min(maxX, origin.x + ev.clientX - startX))
      const y = Math.max(8, Math.min(window.innerHeight - 44, origin.y + ev.clientY - startY))
      pendingDx = x - origin.x
      pendingDy = y - origin.y
    }
    const schedule = () => {
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        el.style.transform = `translate(${pendingDx}px, ${pendingDy}px)`
      })
    }
    const move = (ev: PointerEvent) => {
      nextDelta(ev)
      schedule()
    }
    const up = (ev: PointerEvent) => {
      nextDelta(ev)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      setPos({ x: origin.x + pendingDx, y: origin.y + pendingDy })
      el.style.transform = 'none'
      el.classList.remove('is-dragging')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }

    el.classList.add('is-dragging')
    handle.setPointerCapture(e.pointerId)
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return (
    <div
      ref={win}
      class="settings-window"
      role="dialog"
      aria-label="Settings"
      style={{ left: `${pos().x}px`, top: `${pos().y}px` }}
    >
      <header class="settings-header" onPointerDown={onDragStart}>
        <span class="settings-title">Settings</span>
        <Button
          variant="ghost"
          size="icon"
          class="h-7 w-7"
          title="Close (Esc)"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => setSettingsOpen(false)}
        >
          <X size={16} />
        </Button>
      </header>

      <div class="settings-body">
        <section class="settings-section settings-privacy">
          <h3 class="settings-h">Privacy &amp; safety</h3>
          <p class="settings-privacy-summary">
            Saved vault access and Opal’s local search/index cache live in this browser. Use this
            action to revoke the saved folder handle and clear Opal’s local cache without deleting
            vault files.
          </p>
          <div class="settings-privacy-action">
            <Button
              type="button"
              variant="secondary"
              class="settings-forget-btn"
              disabled={privacyBusy()}
              onClick={() => void onForgetVault()}
            >
              {privacyBusy() ? 'Forgetting…' : 'Forget this browser’s saved vault access/cache'}
            </Button>
            <p class="settings-privacy-note">
              Full Privacy / Security details are on the vault selector before folder access.
            </p>
            <Show when={privacyError()}>
              <p class="settings-error" role="alert">
                {privacyError()}
              </p>
            </Show>
          </div>
        </section>

        <section class="settings-section">
          <h3 class="settings-h">Appearance</h3>

          <div class="settings-row">
            <span class="settings-label">Flavor</span>
            <div class="settings-swatches">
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
            <div class="settings-swatches">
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
            <div class="settings-seg">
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
        </section>

        <section class="settings-section">
          <h3 class="settings-h">Fonts</h3>
          <FontRow label="Interface" field="fontUi" />
          <FontRow label="Reading" field="fontText" />
          <FontRow label="Monospace" field="fontMono" />

          <div class="settings-row">
            <span class="settings-label">Font size</span>
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <Slider
                class="min-w-0 flex-1"
                aria-label="Font size"
                minValue={12}
                maxValue={22}
                step={1}
                value={[state.settings.fontSize]}
                onChange={(v) => setSetting('fontSize', v[0])}
              />
              <span class="settings-val">{state.settings.fontSize}px</span>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <h3 class="settings-h">Editor</h3>

          <div class="settings-row settings-row-stack">
            <span class="settings-label">Snippets file</span>
            <div class="settings-font">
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
              <span style={{ 'font-size': '12px', color: 'var(--text-muted)' }}>
                YAML file of "trigger: expansion" lines (e.g. btw: by the way). Triggers must be
                letters, numbers, or underscore. The file is created on first open.
              </span>
              <Button
                type="button"
                variant="secondary"
                class="mt-2 self-start"
                onClick={() => void openSnippetsFile()}
              >
                Create / open snippets file
              </Button>
            </div>
          </div>
        </section>

        <section class="settings-section">
          <h3 class="settings-h">Layout</h3>

          <div class="settings-row">
            <span class="settings-label">Line width</span>
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <Slider
                class="min-w-0 flex-1"
                aria-label="Line width"
                minValue={560}
                maxValue={1100}
                step={10}
                value={[state.settings.lineWidth]}
                onChange={(v) => setSetting('lineWidth', v[0])}
              />
              <span class="settings-val">{state.settings.lineWidth}px</span>
            </div>
          </div>

          <div class="settings-row">
            <span class="settings-label">Line height</span>
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <Slider
                class="min-w-0 flex-1"
                aria-label="Line height"
                minValue={1.3}
                maxValue={2.2}
                step={0.05}
                value={[state.settings.lineHeight]}
                onChange={(v) => setSetting('lineHeight', v[0])}
              />
              <span class="settings-val">{state.settings.lineHeight.toFixed(2)}</span>
            </div>
          </div>

          <div class="settings-row">
            <span class="settings-label">Heading scale</span>
            <div class="flex min-w-0 flex-1 items-center gap-3">
              <Slider
                class="min-w-0 flex-1"
                aria-label="Heading scale"
                minValue={0.85}
                maxValue={1.4}
                step={0.05}
                value={[state.settings.headingScale]}
                onChange={(v) => setSetting('headingScale', v[0])}
              />
              <span class="settings-val">{state.settings.headingScale.toFixed(2)}×</span>
            </div>
          </div>
        </section>
      </div>

      <footer class="settings-footer">
        <Button type="button" variant="secondary" onClick={() => resetSettings()}>
          Reset to defaults
        </Button>
      </footer>
    </div>
  )
}
