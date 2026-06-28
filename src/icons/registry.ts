import { DEFAULT_ICON_THEME, type IconThemeId } from './ids'
import { catppuccinTheme } from './themes/catppuccin'
import { colorfulTheme, minimalTheme } from './themes/lucide'
import { materialTheme } from './themes/material'
import { vscodeIconsTheme } from './themes/vscode-icons'
import type { IconTheme } from './types'

export * from './ids'

const THEMES: Record<IconThemeId, IconTheme> = {
  material: materialTheme,
  minimal: minimalTheme,
  colorful: colorfulTheme,
  catppuccin: catppuccinTheme,
  'vscode-icons': vscodeIconsTheme,
}

// Tolerant lookup: an unknown id (stale localStorage, hand-edited settings)
// falls back to the default theme rather than yielding undefined at render time.
export function getIconTheme(id: string): IconTheme {
  return THEMES[id as IconThemeId] ?? THEMES[DEFAULT_ICON_THEME]
}
