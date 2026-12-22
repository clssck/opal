import type { VaultSessionPreferences } from './workspace/types'

export const NARROW_MAX = 640
const MIN_WORKSPACE = 480
const HANDLE = 5

// Prioritize file navigation when only one sidebar fits. A hidden panel can
// still be opened as a temporary drawer without overwriting desktop preferences.
export function dockedSidebars(width: number, sidebar: VaultSessionPreferences['sidebar']) {
  const available = width <= NARROW_MAX ? 0 : width - MIN_WORKSPACE
  const leftCost = sidebar.leftWidth + HANDLE
  const left = sidebar.leftOpen && available >= leftCost
  const right =
    sidebar.rightOpen && available >= sidebar.rightWidth + HANDLE + (left ? leftCost : 0)
  return { left, right }
}
