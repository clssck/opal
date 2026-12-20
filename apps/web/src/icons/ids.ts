// Icon-theme identity, option list, and a runtime guard. Deliberately import-free
// (no theme/asset modules) so the store, settings, and node tests can reference
// the id type/default without pulling the SVG glob or lucide components in.

export const ICON_THEME_IDS = [
  'material',
  'minimal',
  'colorful',
  'catppuccin',
  'vscode-icons',
] as const

export type IconThemeId = (typeof ICON_THEME_IDS)[number]

export const DEFAULT_ICON_THEME: IconThemeId = 'material'

export const ICON_THEME_OPTIONS: { id: IconThemeId; label: string }[] = [
  { id: 'material', label: 'Material' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'colorful', label: 'Colorful' },
  { id: 'catppuccin', label: 'Catppuccin' },
  { id: 'vscode-icons', label: 'VS Code' },
]

export function isIconThemeId(v: unknown): v is IconThemeId {
  return typeof v === 'string' && (ICON_THEME_IDS as readonly string[]).includes(v)
}
