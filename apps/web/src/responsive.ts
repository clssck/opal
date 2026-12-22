import { LEFT_BOUNDS, RIGHT_BOUNDS } from './resize'
import type { VaultSessionPreferences } from './workspace/types'

export const NARROW_MAX = 640
const MIN_WORKSPACE = 480
const HANDLE = 5

export function sidebarBounds(side: 'left' | 'right', width: number, otherDockedWidth: number) {
  const limits = side === 'left' ? LEFT_BOUNDS : RIGHT_BOUNDS
  const room = width - MIN_WORKSPACE - HANDLE - (otherDockedWidth ? otherDockedWidth + HANDLE : 0)
  return { min: limits.min, max: Math.max(limits.min, Math.min(room, limits.max)) }
}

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
