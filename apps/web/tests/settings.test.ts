import { describe, expect, it } from 'vitest'
import { ICON_THEME_IDS } from '../src/icons/ids'
import {
  ACCENT_OPTIONS,
  DEFAULT_SETTINGS,
  type OpalSettings,
  parseStoredSettings,
  TAB_CLOSE_BEHAVIORS,
  TAB_WIDTH_MODES,
} from '../src/settings'

type NumericSetting =
  | 'fontSize'
  | 'lineWidth'
  | 'lineHeight'
  | 'headingScale'
  | 'tabWidth'
  | 'maxVisibleTabs'
  | 'tabOpenLimit'
type StringSetting = 'snippetsPath' | 'fontUi' | 'fontText' | 'fontMono'

const validStoredSettings: OpalSettings = {
  modules: {
    canvas: true,
    folders: false,
    diagrams: false,
    tables: false,
    toolbar: false,
    dataview: false,
    tasks: false,
    toc: false,
  },
  accent: 'lavender',
  iconTheme: 'vscode-icons',
  snippetsPath: 'config/snippets.yaml',
  wordCompletion: 'note',
  fontUi: 'ui-sans-serif',
  fontText: 'Georgia, serif',
  fontMono: 'ui-monospace',
  fontSize: 18,
  lineWidth: 900,
  lineHeight: 1.8,
  headingScale: 1.15,
  tabWidthMode: 'fixed',
  tabWidth: 220,
  maxVisibleTabs: 12,
  tabCloseBehavior: 'recent',
  tabReusePreview: false,
  tabOpenLimitEnabled: true,
  tabOpenLimit: 32,
  settingsWindowBounds: { x: 40, y: 48, width: 520, height: 460 },
}

describe('parseStoredSettings', () => {
  it('returns defaults for non-object or corrupt persisted values', () => {
    for (const input of [null, undefined, false, 42, 'not settings', ['accent']]) {
      expect(parseStoredSettings(input)).toEqual(DEFAULT_SETTINGS)
    }
  })

  it('merges valid partial persisted settings with defaults', () => {
    const partial = {
      accent: 'blue',
      iconTheme: 'catppuccin',
      fontText: 'Georgia, serif',
      fontSize: 20,
      lineHeight: 1.9,
    }

    expect(parseStoredSettings(partial)).toEqual({
      ...DEFAULT_SETTINGS,
      ...partial,
    })
  })

  it('defaults legacy and invalid module flags independently', () => {
    expect(parseStoredSettings({ accent: 'blue' }).modules).toEqual({
      canvas: true,
      folders: true,
      diagrams: true,
      tables: true,
      toolbar: true,
      dataview: true,
      tasks: true,
      toc: true,
    })
    const parsed = parseStoredSettings({
      modules: { canvas: false, folders: 'off', toc: 'off', unknown: true },
      accent: 'blue',
    })
    expect(parsed.accent).toBe('blue')
    expect(parsed.modules).toEqual({
      canvas: false,
      folders: true,
      diagrams: true,
      tables: true,
      toolbar: true,
      dataview: true,
      tasks: true,
      toc: true,
    })
  })

  it('drops unknown persisted keys from returned settings', () => {
    const parsed = parseStoredSettings({
      accent: 'teal',
      legacySetting: true,
      nested: { enabled: true },
    })

    expect(parsed).toEqual({
      ...DEFAULT_SETTINGS,
      accent: 'teal',
    })
    expect(parsed).not.toHaveProperty('legacySetting')
    expect(parsed).not.toHaveProperty('nested')
  })

  it('accepts every valid picklist setting', () => {
    const picklistCases = [
      { setting: 'accent', values: ACCENT_OPTIONS },
      { setting: 'iconTheme', values: ICON_THEME_IDS },
      { setting: 'tabWidthMode', values: TAB_WIDTH_MODES },
      { setting: 'tabCloseBehavior', values: TAB_CLOSE_BEHAVIORS },
    ] as const

    for (const { setting, values } of picklistCases) {
      for (const value of values) {
        expect(parseStoredSettings({ [setting]: value })[setting]).toBe(value)
      }
    }
  })

  it('preserves valid persisted tab settings', () => {
    const tabSettings = {
      tabWidthMode: 'fixed',
      tabWidth: 240,
      maxVisibleTabs: 16,
      tabCloseBehavior: 'left',
      tabReusePreview: false,
      tabOpenLimitEnabled: true,
      tabOpenLimit: 48,
    } as const

    expect(parseStoredSettings(tabSettings)).toEqual({
      ...DEFAULT_SETTINGS,
      ...tabSettings,
    })
  })

  it('uses tab defaults when older persisted settings omit them', () => {
    expect(parseStoredSettings({ accent: 'pink' })).toMatchObject({
      accent: 'pink',
      tabWidthMode: DEFAULT_SETTINGS.tabWidthMode,
      tabWidth: DEFAULT_SETTINGS.tabWidth,
      maxVisibleTabs: DEFAULT_SETTINGS.maxVisibleTabs,
      tabCloseBehavior: DEFAULT_SETTINGS.tabCloseBehavior,
      tabReusePreview: DEFAULT_SETTINGS.tabReusePreview,
      tabOpenLimitEnabled: DEFAULT_SETTINGS.tabOpenLimitEnabled,
      tabOpenLimit: DEFAULT_SETTINGS.tabOpenLimit,
    })
  })

  it('preserves empty and custom string settings', () => {
    const stringSettingValues = {
      snippetsPath: ['', 'templates/custom-snippets.yaml'],
      fontUi: ['', 'Inter Variable, system-ui'],
      fontText: ['', 'Literata, serif'],
      fontMono: ['', 'JetBrains Mono, monospace'],
    } as const satisfies Record<StringSetting, readonly [string, string]>

    for (const [setting, values] of Object.entries(stringSettingValues) as Array<
      [StringSetting, readonly [string, string]]
    >) {
      for (const value of values) {
        expect(parseStoredSettings({ [setting]: value })[setting]).toBe(value)
      }
    }
  })

  it('preserves nullable settings window bounds', () => {
    const bounds = { x: 32.5, y: 48, width: 512, height: 420 }

    expect(parseStoredSettings({ settingsWindowBounds: bounds }).settingsWindowBounds).toEqual(
      bounds,
    )
    expect(parseStoredSettings({ settingsWindowBounds: null }).settingsWindowBounds).toBeNull()
  })

  it('keeps defaults for missing keys in partial invalid persisted objects', () => {
    const partialInvalidCases = [
      [{ accent: 'ultraviolet', fontMono: 'JetBrains Mono' }, { fontMono: 'JetBrains Mono' }],
      [
        { iconTheme: 'minimal', lineWidth: 900.5, headingScale: 1.2 },
        { iconTheme: 'minimal', headingScale: 1.2 },
      ],
    ] as const

    for (const [input, validOverrides] of partialInvalidCases) {
      expect(parseStoredSettings(input)).toEqual({
        ...DEFAULT_SETTINGS,
        ...validOverrides,
      })
    }
  })

  it('falls back invalid fields individually while preserving valid fields', () => {
    expect(
      parseStoredSettings({
        ...validStoredSettings,
        accent: 'ultraviolet',
        iconTheme: 'unknown-icons',
        snippetsPath: 7,
        fontUi: null,
      }),
    ).toEqual({
      ...validStoredSettings,
      accent: DEFAULT_SETTINGS.accent,
      iconTheme: DEFAULT_SETTINGS.iconTheme,
      snippetsPath: DEFAULT_SETTINGS.snippetsPath,
      fontUi: DEFAULT_SETTINGS.fontUi,
    })
  })

  it('falls back invalid tab and completion picklists and booleans individually', () => {
    expect(
      parseStoredSettings({
        ...validStoredSettings,
        tabWidthMode: 'fluid',
        tabCloseBehavior: 'middle',
        tabReusePreview: 'yes',
        tabOpenLimitEnabled: 1,
        wordCompletion: 'cloud',
      }),
    ).toEqual({
      ...validStoredSettings,
      tabWidthMode: DEFAULT_SETTINGS.tabWidthMode,
      tabCloseBehavior: DEFAULT_SETTINGS.tabCloseBehavior,
      tabReusePreview: DEFAULT_SETTINGS.tabReusePreview,
      tabOpenLimitEnabled: DEFAULT_SETTINGS.tabOpenLimitEnabled,
      wordCompletion: DEFAULT_SETTINGS.wordCompletion,
    })
  })

  it('preserves valid numeric boundary values', () => {
    const boundaryValues = {
      fontSize: 12,
      lineWidth: 1100,
      lineHeight: 1.3,
      headingScale: 1.4,
    }

    expect(parseStoredSettings(boundaryValues)).toEqual({
      ...DEFAULT_SETTINGS,
      ...boundaryValues,
    })
  })

  it('preserves both numeric boundaries for toolbar zoom and tab settings', () => {
    const boundaryCases = {
      fontSize: [11, 28],
      tabWidth: [96, 260],
      maxVisibleTabs: [1, 30],
      tabOpenLimit: [1, 60],
    } as const

    for (const [setting, values] of Object.entries(boundaryCases) as Array<
      [keyof typeof boundaryCases, readonly [number, number]]
    >) {
      for (const value of values) {
        expect(parseStoredSettings({ [setting]: value })[setting]).toBe(value)
      }
    }
  })

  it('rejects numeric values outside allowed ranges or shape', () => {
    const invalidNumericValues: Record<NumericSetting, unknown[]> = {
      fontSize: [10, 29, 18.5, Number.NaN, Number.POSITIVE_INFINITY],
      lineWidth: [559, 1101, 900.5, Number.NaN, Number.NEGATIVE_INFINITY],
      lineHeight: [1.29, 2.21, Number.NaN, Number.POSITIVE_INFINITY],
      headingScale: [0.84, 1.41, Number.NaN, Number.NEGATIVE_INFINITY],
      tabWidth: [95, 261, 180.5, Number.NaN, Number.POSITIVE_INFINITY],
      maxVisibleTabs: [0, 31, 8.5, Number.NaN, Number.NEGATIVE_INFINITY],
      tabOpenLimit: [0, 61, 20.5, Number.NaN, Number.POSITIVE_INFINITY],
    }

    for (const [setting, invalidValues] of Object.entries(invalidNumericValues) as Array<
      [NumericSetting, unknown[]]
    >) {
      for (const invalidValue of invalidValues) {
        expect(
          parseStoredSettings({
            ...validStoredSettings,
            [setting]: invalidValue,
          }),
        ).toEqual({
          ...validStoredSettings,
          [setting]: DEFAULT_SETTINGS[setting],
        })
      }
    }
  })

  it('falls back invalid settings window bounds to null', () => {
    const invalidBounds = [
      true,
      {},
      { x: 0, y: 0, width: 420 },
      { x: 0, y: 0, width: 0, height: 420 },
      { x: Number.NaN, y: 0, width: 420, height: 420 },
      { x: 0, y: 0, width: 420, height: Number.POSITIVE_INFINITY },
    ]

    for (const settingsWindowBounds of invalidBounds) {
      expect(
        parseStoredSettings({
          ...validStoredSettings,
          settingsWindowBounds,
        }).settingsWindowBounds,
      ).toBeNull()
    }
  })
})
