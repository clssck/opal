export interface OpenTab {
  path: string
  preview: boolean
  lastActiveAt: number
}

export type TabCloseBehavior = 'right' | 'left' | 'recent'

export interface TabLimitOptions {
  enabled: boolean
  limit: number
}

export interface OpenTabOptions {
  path: string
  preview: boolean
  reusePreview: boolean
  activePath: string | null
  activatedAt: number
  limit: TabLimitOptions
}

export interface TabMutationResult {
  tabs: OpenTab[]
  nextPath: string | null
}

export function openTab(tabs: readonly OpenTab[], options: OpenTabOptions): OpenTab[] {
  const existingIndex = tabs.findIndex((tab) => tab.path === options.path)
  const next = tabs.map((tab) => ({ ...tab }))

  if (existingIndex >= 0) {
    const existing = next[existingIndex]
    next[existingIndex] = {
      ...existing,
      preview: options.preview ? existing.preview : false,
      lastActiveAt: options.activatedAt,
    }
    return limitTabs(next, options.path, options.limit)
  }

  const opened: OpenTab = {
    path: options.path,
    preview: options.preview,
    lastActiveAt: options.activatedAt,
  }

  if (options.preview && options.reusePreview) {
    const previewIndex = next.findIndex((tab) => tab.preview)
    if (previewIndex >= 0) {
      next[previewIndex] = opened
      return limitTabs(next, options.path, options.limit)
    }
  }

  next.push(opened)
  return limitTabs(next, options.path, options.limit)
}

export function pinTab(tabs: readonly OpenTab[], path: string): OpenTab[] {
  return tabs.map((tab) => (tab.path === path ? { ...tab, preview: false } : { ...tab }))
}

export function closeTab(
  tabs: readonly OpenTab[],
  path: string,
  activePath: string | null,
  behavior: TabCloseBehavior,
): TabMutationResult {
  const index = tabs.findIndex((tab) => tab.path === path)
  if (index < 0) return { tabs: tabs.map((tab) => ({ ...tab })), nextPath: activePath }

  const nextTabs = tabs.filter((_, i) => i !== index).map((tab) => ({ ...tab }))
  if (activePath !== path) return { tabs: nextTabs, nextPath: activePath }

  return {
    tabs: nextTabs,
    nextPath: selectAfterRemoval(tabs, index, path, behavior),
  }
}

export function renameTabPaths(tabs: readonly OpenTab[], from: string, to: string): OpenTab[] {
  if (from === to) return tabs.map((tab) => ({ ...tab }))
  return dedupeTabs(
    tabs.map((tab) => ({
      ...tab,
      path: renamePath(tab.path, from, to),
    })),
  )
}

export function deleteTabPaths(
  tabs: readonly OpenTab[],
  path: string,
  activePath: string | null,
  behavior: TabCloseBehavior,
): TabMutationResult {
  const activeRemoved = activePath !== null && pathMatches(activePath, path)
  const activeIndex = activePath ? tabs.findIndex((tab) => tab.path === activePath) : -1
  const nextTabs = tabs.filter((tab) => !pathMatches(tab.path, path)).map((tab) => ({ ...tab }))

  if (!activeRemoved) return { tabs: nextTabs, nextPath: activePath }

  return {
    tabs: nextTabs,
    nextPath: selectAfterRemoval(tabs, Math.max(0, activeIndex), path, behavior, pathMatches),
  }
}

export function limitTabs(
  tabs: readonly OpenTab[],
  activePath: string | null,
  options: TabLimitOptions,
): OpenTab[] {
  const next = tabs.map((tab) => ({ ...tab }))
  if (!options.enabled) return next

  const limit = Math.max(1, Math.floor(options.limit))
  if (next.length <= limit) return next

  const removals = new Set<string>()
  const inactive = next
    .filter((tab) => tab.path !== activePath)
    .sort((a, b) => a.lastActiveAt - b.lastActiveAt || a.path.localeCompare(b.path))

  for (const tab of inactive) {
    if (next.length - removals.size <= limit) break
    removals.add(tab.path)
  }

  return next.filter((tab) => !removals.has(tab.path))
}

function renamePath(path: string, from: string, to: string): string {
  if (path === from) return to
  const prefix = `${from}/`
  return path.startsWith(prefix) ? `${to}${path.slice(from.length)}` : path
}

function pathMatches(path: string, target: string): boolean {
  return path === target || path.startsWith(`${target}/`)
}

function dedupeTabs(tabs: readonly OpenTab[]): OpenTab[] {
  const next: OpenTab[] = []
  const seen = new Map<string, number>()

  for (const tab of tabs) {
    const index = seen.get(tab.path)
    if (index === undefined) {
      seen.set(tab.path, next.length)
      next.push({ ...tab })
      continue
    }

    const existing = next[index]
    next[index] = {
      path: existing.path,
      preview: existing.preview && tab.preview,
      lastActiveAt: Math.max(existing.lastActiveAt, tab.lastActiveAt),
    }
  }

  return next
}

function selectAfterRemoval(
  tabs: readonly OpenTab[],
  removedIndex: number,
  removedPath: string,
  behavior: TabCloseBehavior,
  removed: (path: string, removedPath: string) => boolean = (path, target) => path === target,
): string | null {
  const remaining = tabs.filter((tab) => !removed(tab.path, removedPath))
  if (remaining.length === 0) return null

  if (behavior === 'recent') {
    return remaining.reduce((best, tab) => (tab.lastActiveAt > best.lastActiveAt ? tab : best)).path
  }

  if (behavior === 'left') {
    for (let i = removedIndex - 1; i >= 0; i--) {
      if (!removed(tabs[i].path, removedPath)) return tabs[i].path
    }
    for (let i = removedIndex + 1; i < tabs.length; i++) {
      if (!removed(tabs[i].path, removedPath)) return tabs[i].path
    }
    return null
  }

  for (let i = removedIndex + 1; i < tabs.length; i++) {
    if (!removed(tabs[i].path, removedPath)) return tabs[i].path
  }
  for (let i = removedIndex - 1; i >= 0; i--) {
    if (!removed(tabs[i].path, removedPath)) return tabs[i].path
  }
  return null
}
