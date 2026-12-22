// Shared geometry for pointer drags, keyboard separators and saved sidebar widths.

export interface ResizeBounds {
  readonly min: number
  readonly max: number
}

export const LEFT_BOUNDS: ResizeBounds = { min: 180, max: 520 }
export const RIGHT_BOUNDS: ResizeBounds = { min: 220, max: 560 }

// Default keyboard nudge, in px, per Arrow press on a separator.
export const RESIZE_STEP = 16

export function clampWidth(px: number, bounds: ResizeBounds): number {
  return Math.max(bounds.min, Math.min(bounds.max, Math.round(px)))
}

// New panel width from a pointer at `clientX`. The left panel grows toward the
// pointer (distance from the body's left edge); the right panel grows away from
// it (distance to the body's right edge).
export function pointerWidth(
  side: 'left' | 'right',
  clientX: number,
  rect: { left: number; right: number },
  bounds: ResizeBounds,
): number {
  const raw = side === 'left' ? clientX - rect.left : rect.right - clientX
  return clampWidth(raw, bounds)
}

// New panel width from a keyboard event on a separator, or null when the key is
// not a resize control (caller then leaves the event untouched). Arrow keys step
// by `step`; the growing key is side-relative — the left separator grows on
// ArrowRight, the right separator (on the panel's inner edge) grows on ArrowLeft.
// Home / End jump to the min / max bounds.
export function widthFromKey(
  key: string,
  side: 'left' | 'right',
  current: number,
  step: number,
  bounds: ResizeBounds,
): number | null {
  const grow = side === 'left' ? 'ArrowRight' : 'ArrowLeft'
  const shrink = side === 'left' ? 'ArrowLeft' : 'ArrowRight'
  switch (key) {
    case grow:
      return clampWidth(current + step, bounds)
    case shrink:
      return clampWidth(current - step, bounds)
    case 'Home':
      return bounds.min
    case 'End':
      return bounds.max
    default:
      return null
  }
}
