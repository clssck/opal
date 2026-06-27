import { DEFAULT_ICON_THEME, type IconThemeId } from './icons/ids'
import type { CatppuccinColor } from './theme/catppuccin'

// User-tunable appearance, applied as CSS custom properties (see store.applySettings)
// and persisted locally. No remote/web fonts — only system stacks or a name the
// user types, keeping the privacy guarantee intact.

export type Accent = CatppuccinColor | 'default'

export interface OpalSettings {
  accent: Accent
  /** File-explorer icon theme (see src/icons). */
  iconTheme: IconThemeId
  /** Vault-relative markdown file containing text snippet definitions. */
  snippetsPath: string
  /** CSS font-family stack; '' = use the theme default. */
  fontUi: string
  fontText: string
  fontMono: string
  /** Base UI font size in px. */
  fontSize: number
  /** Max readable line width (editor + reading view) in px. */
  lineWidth: number
  /** Reading line-height multiplier. */
  lineHeight: number
  /** Heading size ramp multiplier. */
  headingScale: number
}

export const DEFAULT_SETTINGS: OpalSettings = {
  accent: 'default',
  iconTheme: DEFAULT_ICON_THEME,
  snippetsPath: 'snippets.yaml',
  fontUi: '',
  fontText: '',
  fontMono: '',
  fontSize: 15,
  lineWidth: 760,
  lineHeight: 1.7,
  headingScale: 1,
}

export const SETTINGS_STORAGE_KEY = 'opal-settings'

export interface FontOption {
  label: string
  value: string
}

// System-font stacks only (no network). Users can also type a custom family.
export const FONT_OPTIONS: FontOption[] = [
  { label: 'System default', value: '' },
  {
    label: 'Sans (Inter)',
    value: "'Inter', ui-sans-serif, system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif",
  },
  {
    label: 'Serif',
    value: "'Iowan Old Style', Palatino, Georgia, Cambria, 'Times New Roman', serif",
  },
  { label: 'Slab serif', value: "'Roboto Slab', Rockwell, Georgia, serif" },
  {
    label: 'Rounded',
    value: "'SF Pro Rounded', 'Varela Round', ui-rounded, system-ui, sans-serif",
  },
  {
    label: 'Monospace',
    value: "ui-monospace, 'JetBrains Mono', 'SFMono-Regular', Menlo, Consolas, monospace",
  },
]

export const ACCENT_OPTIONS: Accent[] = [
  'default',
  'mauve',
  'blue',
  'sapphire',
  'sky',
  'teal',
  'green',
  'yellow',
  'peach',
  'maroon',
  'red',
  'pink',
  'flamingo',
  'lavender',
]
