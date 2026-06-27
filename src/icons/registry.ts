import { DEFAULT_ICON_THEME, type IconThemeId } from './ids'
import { colorfulTheme, minimalTheme } from './themes/lucide'
import { materialTheme } from './themes/material'
import type { IconTheme } from './types'

export * from './ids'

const THEMES: Record<IconThemeId, IconTheme> = {
  material: materialTheme,
  minimal: minimalTheme,
  colorful: colorfulTheme,
}

// Tolerant lookup: an unknown id (stale localStorage, hand-edited settings)
// falls back to the default theme rather than yielding undefined at render time.
export function getIconTheme(id: string): IconTheme {
  return THEMES[id as IconThemeId] ?? THEMES[DEFAULT_ICON_THEME]
}
