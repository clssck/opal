import {
  DEFAULT_WRITING,
  type ModuleSettings,
  readModules,
  WORD_COMPLETION_SOURCES,
  type WritingSettings,
} from '@opal/core/modules'
import { validSnippetPath } from '@opal/core/snippets'
import { toolbarZoom } from '@opal/core/toolbar'
import * as v from 'valibot'
import { DEFAULT_ICON_THEME, ICON_THEME_IDS, type IconThemeId } from './icons/ids'
import type { CatppuccinColor } from './theme/catppuccin'

// User-tunable appearance, applied as CSS custom properties (see store.applySettings)
// and persisted locally. No remote/web fonts — only system stacks or a name the
// user types, keeping the privacy guarantee intact.

export const FONT_MIN = toolbarZoom.min
export const FONT_MAX = toolbarZoom.max

export const ACCENT_OPTIONS = [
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
] as const satisfies readonly (CatppuccinColor | 'default')[]

export type Accent = (typeof ACCENT_OPTIONS)[number]

export const TAB_WIDTH_MODES = ['dynamic', 'fixed'] as const
export type TabWidthMode = (typeof TAB_WIDTH_MODES)[number]

export const TAB_CLOSE_BEHAVIORS = ['right', 'left', 'recent'] as const
export type TabCloseBehavior = (typeof TAB_CLOSE_BEHAVIORS)[number]

export interface SettingsWindowBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface OpalSettings extends WritingSettings {
  modules: ModuleSettings
  accent: Accent
  /** File-explorer icon theme (see src/icons). */
  iconTheme: IconThemeId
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
  /** How editor tabs size themselves in the tab strip. */
  tabWidthMode: TabWidthMode
  /** Width of fixed-size tabs in CSS pixels. */
  tabWidth: number
  /** Visible-width hint before the tab strip overflows horizontally. */
  maxVisibleTabs: number
  /** Which neighboring editor becomes active after closing a tab. */
  tabCloseBehavior: TabCloseBehavior
  /** Reuse an unpinned preview tab when opening another note. */
  tabReusePreview: boolean
  /** Whether inactive editors are trimmed to tabOpenLimit. */
  tabOpenLimitEnabled: boolean
  /** Maximum open editors when the limit is enabled. */
  tabOpenLimit: number
  /** Floating Settings window bounds in CSS pixels; null = default placement. */
  settingsWindowBounds: SettingsWindowBounds | null
}

export const DEFAULT_SETTINGS: OpalSettings = {
  modules: readModules(undefined),
  accent: 'default',
  iconTheme: DEFAULT_ICON_THEME,
  ...DEFAULT_WRITING,
  fontUi: '',
  fontText: '',
  fontMono: '',
  fontSize: 15,
  lineWidth: 760,
  lineHeight: 1.7,
  headingScale: 1,
  tabWidthMode: 'dynamic',
  tabWidth: 180,
  maxVisibleTabs: 8,
  tabCloseBehavior: 'right',
  tabReusePreview: true,
  tabOpenLimitEnabled: false,
  tabOpenLimit: 20,
  settingsWindowBounds: null,
}

export const SETTINGS_STORAGE_KEY = 'opal-settings'

const SettingsWindowBoundsSchema = v.object({
  x: v.pipe(v.number(), v.finite()),
  y: v.pipe(v.number(), v.finite()),
  width: v.pipe(v.number(), v.finite(), v.minValue(1)),
  height: v.pipe(v.number(), v.finite(), v.minValue(1)),
})

const OpalSettingsSchema = v.object({
  modules: v.optional(v.pipe(v.unknown(), v.transform(readModules)), DEFAULT_SETTINGS.modules),
  accent: v.optional(
    v.fallback(v.picklist(ACCENT_OPTIONS), DEFAULT_SETTINGS.accent),
    DEFAULT_SETTINGS.accent,
  ),
  iconTheme: v.optional(
    v.fallback(v.picklist(ICON_THEME_IDS), DEFAULT_SETTINGS.iconTheme),
    DEFAULT_SETTINGS.iconTheme,
  ),
  snippetsPath: v.optional(
    // An unusable stored path disables snippets instead of reading or creating a stray file.
    v.fallback(
      v.pipe(
        v.string(),
        v.transform((path) => (validSnippetPath(path.trim()) ? path.trim() : '')),
      ),
      DEFAULT_SETTINGS.snippetsPath,
    ),
    DEFAULT_SETTINGS.snippetsPath,
  ),
  wordCompletion: v.optional(
    v.fallback(v.picklist(WORD_COMPLETION_SOURCES), DEFAULT_SETTINGS.wordCompletion),
    DEFAULT_SETTINGS.wordCompletion,
  ),
  fontUi: v.optional(v.fallback(v.string(), DEFAULT_SETTINGS.fontUi), DEFAULT_SETTINGS.fontUi),
  fontText: v.optional(
    v.fallback(v.string(), DEFAULT_SETTINGS.fontText),
    DEFAULT_SETTINGS.fontText,
  ),
  fontMono: v.optional(
    v.fallback(v.string(), DEFAULT_SETTINGS.fontMono),
    DEFAULT_SETTINGS.fontMono,
  ),
  fontSize: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.integer(), v.minValue(FONT_MIN), v.maxValue(FONT_MAX)),
      DEFAULT_SETTINGS.fontSize,
    ),
    DEFAULT_SETTINGS.fontSize,
  ),
  lineWidth: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.integer(), v.minValue(560), v.maxValue(1100)),
      DEFAULT_SETTINGS.lineWidth,
    ),
    DEFAULT_SETTINGS.lineWidth,
  ),
  lineHeight: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.minValue(1.3), v.maxValue(2.2)),
      DEFAULT_SETTINGS.lineHeight,
    ),
    DEFAULT_SETTINGS.lineHeight,
  ),
  headingScale: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.minValue(0.85), v.maxValue(1.4)),
      DEFAULT_SETTINGS.headingScale,
    ),
    DEFAULT_SETTINGS.headingScale,
  ),
  tabWidthMode: v.optional(
    v.fallback(v.picklist(TAB_WIDTH_MODES), DEFAULT_SETTINGS.tabWidthMode),
    DEFAULT_SETTINGS.tabWidthMode,
  ),
  tabWidth: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.integer(), v.minValue(96), v.maxValue(260)),
      DEFAULT_SETTINGS.tabWidth,
    ),
    DEFAULT_SETTINGS.tabWidth,
  ),
  maxVisibleTabs: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.integer(), v.minValue(1), v.maxValue(30)),
      DEFAULT_SETTINGS.maxVisibleTabs,
    ),
    DEFAULT_SETTINGS.maxVisibleTabs,
  ),
  tabCloseBehavior: v.optional(
    v.fallback(v.picklist(TAB_CLOSE_BEHAVIORS), DEFAULT_SETTINGS.tabCloseBehavior),
    DEFAULT_SETTINGS.tabCloseBehavior,
  ),
  tabReusePreview: v.optional(
    v.fallback(v.boolean(), DEFAULT_SETTINGS.tabReusePreview),
    DEFAULT_SETTINGS.tabReusePreview,
  ),
  tabOpenLimitEnabled: v.optional(
    v.fallback(v.boolean(), DEFAULT_SETTINGS.tabOpenLimitEnabled),
    DEFAULT_SETTINGS.tabOpenLimitEnabled,
  ),
  tabOpenLimit: v.optional(
    v.fallback(
      v.pipe(v.number(), v.finite(), v.integer(), v.minValue(1), v.maxValue(60)),
      DEFAULT_SETTINGS.tabOpenLimit,
    ),
    DEFAULT_SETTINGS.tabOpenLimit,
  ),
  settingsWindowBounds: v.optional(
    v.fallback(v.nullable(SettingsWindowBoundsSchema), DEFAULT_SETTINGS.settingsWindowBounds),
    DEFAULT_SETTINGS.settingsWindowBounds,
  ),
})

export function parseStoredSettings(input: unknown): OpalSettings {
  const result = v.safeParse(OpalSettingsSchema, input)
  return result.success ? result.output : { ...DEFAULT_SETTINGS }
}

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
