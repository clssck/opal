import { DEFAULT_ICON_THEME, isIconThemeId, type IconThemeId } from './ids'
import { colorfulTheme, minimalTheme } from './themes/lucide'
import type { IconTheme } from './types'

export * from './ids'

type LazyIconThemeId = Extract<IconThemeId, 'material' | 'catppuccin' | 'vscode-icons'>

type ThemeLoader = () => Promise<IconTheme>

function requireThemeLoader(loaders: Record<string, ThemeLoader>, path: string): ThemeLoader {
  const loader = loaders[path]
  if (!loader) throw new Error(`Icon theme loader missing: ${path}`)
  return loader
}

const lazyThemeLoaders: Record<LazyIconThemeId, ThemeLoader> = {
  material: requireThemeLoader(
    import.meta.glob<IconTheme>('./themes/material/index.ts', { import: 'materialTheme' }),
    './themes/material/index.ts',
  ),
  catppuccin: requireThemeLoader(
    import.meta.glob<IconTheme>('./themes/catppuccin/index.ts', { import: 'catppuccinTheme' }),
    './themes/catppuccin/index.ts',
  ),
  'vscode-icons': requireThemeLoader(
    import.meta.glob<IconTheme>('./themes/vscode-icons/index.ts', { import: 'vscodeIconsTheme' }),
    './themes/vscode-icons/index.ts',
  ),
}

const syncThemes = {
  minimal: minimalTheme,
  colorful: colorfulTheme,
} satisfies Partial<Record<IconThemeId, IconTheme>>

const themeCache: Partial<Record<IconThemeId, IconTheme>> = { ...syncThemes }
const themeLoads: Partial<Record<LazyIconThemeId, Promise<IconTheme>>> = {}

function isLazyIconThemeId(id: IconThemeId): id is LazyIconThemeId {
  return id === 'material' || id === 'catppuccin' || id === 'vscode-icons'
}

// Tolerant lookup: an unknown id (stale localStorage, hand-edited settings)
// resolves to the default theme rather than yielding undefined at render time.
export function resolveIconThemeId(id: string): IconThemeId {
  return isIconThemeId(id) ? id : DEFAULT_ICON_THEME
}

export function getCachedIconTheme(id: string): IconTheme | undefined {
  return themeCache[resolveIconThemeId(id)]
}

// Synchronous resolver for render paths. SVG-backed themes populate the cache
// asynchronously, so Minimal is the lightweight visible fallback while they load.
export function getIconTheme(id: string): IconTheme {
  return getCachedIconTheme(id) ?? minimalTheme
}

export function loadIconTheme(id: string): IconTheme | Promise<IconTheme> {
  const themeId = resolveIconThemeId(id)
  const cached = themeCache[themeId]
  if (cached) return cached

  if (!isLazyIconThemeId(themeId)) return minimalTheme

  const existing = themeLoads[themeId]
  if (existing) return existing

  const load = lazyThemeLoaders[themeId]()
    .then((theme) => {
      themeCache[themeId] = theme
      return theme
    })
    .catch((error: unknown) => {
      delete themeLoads[themeId]
      throw error
    })

  themeLoads[themeId] = load
  return load
}
