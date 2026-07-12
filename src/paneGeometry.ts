// Pure geometry, event-targeting, and drag-payload helpers for the split-pane
// layout — no DOM, no store. PaneLayout / TabStrip / EditorPane / ReadingView
// wire these into pointer drags, keyboard-operable split separators, native tab
// drag/drop, and per-pane scroll-to-line filtering. Kept here (mirroring
// resize.ts for the sidebar separators) so the ratio / key / drop-index /
// payload / targeting math is unit-testable and never reaches into store or DOM
// internals.

import { MAX_PANE_SPLIT_RATIO, MIN_PANE_SPLIT_RATIO, type PaneLayoutNode } from './workspace/types'

export type SplitOrientation = 'horizontal' | 'vertical'

// Keyboard nudge per Arrow press on a split separator, as a fraction of the
// split's span. 2% gives ~40 steps edge to edge — fine-grained yet usable, and
// Shift is not overloaded so it stays predictable.
export const PANE_RESIZE_STEP = 0.02

// Clamp any candidate ratio into the persisted split bounds. Guarantees a value
// the resizeSplit transition accepts (it throws outside [MIN, MAX] or on
// non-finite input), so callers can feed raw pointer/keyboard math straight in.
// A true NaN (e.g. 0/0 from a zero-extent container) collapses to a centered
// split; ±Infinity (a pointer dragged far past an edge) clamps to the bound.
export function clampSplitRatio(ratio: number): number {
  if (Number.isNaN(ratio)) return 0.5
  return Math.min(MAX_PANE_SPLIT_RATIO, Math.max(MIN_PANE_SPLIT_RATIO, ratio))
}

// Ratio of the FIRST child from a pointer position within the split's bounding
// box. A horizontal split divides along X (first child = left); a vertical
// split divides along Y (first child = top). Clamped to the split bounds.
export function ratioFromPointer(
  orientation: SplitOrientation,
  clientPos: { readonly x: number; readonly y: number },
  rect: {
    readonly left: number
    readonly top: number
    readonly width: number
    readonly height: number
  },
): number {
  const raw =
    orientation === 'horizontal'
      ? (clientPos.x - rect.left) / rect.width
      : (clientPos.y - rect.top) / rect.height
  return clampSplitRatio(raw)
}

// Next ratio from a keyboard event on a split separator, or null when the key
// is not a resize control (the caller then leaves the event untouched). The
// growing direction is orientation-relative: a horizontal split (side-by-side
// panes, a vertical separator bar) grows the first pane on ArrowRight and
// shrinks it on ArrowLeft; a vertical split (stacked panes, a horizontal bar)
// grows on ArrowDown and shrinks on ArrowUp. Home / End jump to the bounds.
export function ratioFromKey(
  key: string,
  orientation: SplitOrientation,
  current: number,
  step: number,
): number | null {
  const grow = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown'
  const shrink = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp'
  switch (key) {
    case grow:
      return clampSplitRatio(current + step)
    case shrink:
      return clampSplitRatio(current - step)
    case 'Home':
      return MIN_PANE_SPLIT_RATIO
    case 'End':
      return MAX_PANE_SPLIT_RATIO
    default:
      return null
  }
}

// Group IDs in visual reading order (depth-first, first child before second, so
// left-to-right / top-to-bottom). The narrow-viewport pane switcher lists panes
// in this order so it matches the wide split layout, and callers can pick a
// neighbour by index.
export function orderedPaneGroupIds(node: PaneLayoutNode): string[] {
  if (node.kind === 'pane') return [node.groupId]
  return [...orderedPaneGroupIds(node.first), ...orderedPaneGroupIds(node.second)]
}

// True when `splitId` names a split anywhere in the layout. Lets a PaneSplit
// confirm it still exists before flushing a pending ratio commit on unmount — a
// split that was collapsed (its child pane closed) must never be resized.
export function containsSplit(node: PaneLayoutNode, splitId: string): boolean {
  if (node.kind === 'pane') return false
  return (
    node.id === splitId || containsSplit(node.first, splitId) || containsSplit(node.second, splitId)
  )
}

export interface ScrollToLineDetail {
  line: number
  path?: string
  groupId?: string
}

// True when a scroll-to-line event should act on the pane showing
// (paneGroupId, panePath). An unset target field matches anything, so a
// fully-unset detail still reaches every pane (legacy broadcast); dispatchers set
// groupId + path to scope the scroll to exactly the pane that asked for it,
// instead of every mounted editor/reading view scrolling at once.
export function scrollTargetsPane(
  detail: { path?: string; groupId?: string },
  paneGroupId: string,
  panePath: string | null,
): boolean {
  if (detail.groupId !== undefined && detail.groupId !== paneGroupId) return false
  if (detail.path !== undefined && detail.path !== panePath) return false
  return true
}

// Insertion index for a tab dropped at `pointerPos` (along the strip's main
// axis) over a row whose tab centers are `centers`, in visual order. The tab
// lands before the first center it precedes, else at the end. Used to turn a
// drop coordinate into the `toIndex` argument for a tab move.
export function tabDropIndex(pointerPos: number, centers: readonly number[]): number {
  for (let index = 0; index < centers.length; index++) {
    if (pointerPos < centers[index]) return index
  }
  return centers.length
}

// Private MIME type for native tab drag-and-drop, so an external drag (files,
// text, other apps) can never masquerade as a tab move.
export const TAB_DRAG_MIME = 'application/x-opal-tab'

export interface TabDragPayload {
  readonly groupId: string
  readonly tabId: string
}

export function serializeTabDrag(payload: TabDragPayload): string {
  return JSON.stringify({ groupId: payload.groupId, tabId: payload.tabId })
}

// Parse a drag payload back into a tab reference, or null when the data is
// absent, malformed, or not our shape. Never throws — a foreign drop just reads
// as "no tab", so the caller falls through to its default drop handling.
export function parseTabDrag(raw: string | null | undefined): TabDragPayload | null {
  if (!raw) return null
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof value !== 'object' || value === null) return null
  const { groupId, tabId } = value as Record<string, unknown>
  if (typeof groupId !== 'string' || typeof tabId !== 'string' || !groupId || !tabId) return null
  return { groupId, tabId }
}
