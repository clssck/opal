// Shared focus-origin ownership for Opal's exclusive modal overlays.
//
// The command palette, quick switcher, search, and create dialog are mutually
// exclusive but can hand off directly to one another: a palette command may close
// the palette and, in the same tick, open the create dialog. Each overlay wants to
// return focus to wherever the user was BEFORE the chain began (the editor, a
// ribbon button, a tag) — not to the previous overlay's already-removed input,
// which is why a naive per-instance `document.activeElement` capture ends up on
// <body> after an exclusive hand-off.
//
// This tracker keeps a single origin, reference-counted across overlays:
//   - `enter()` (on mount) cancels any pending restore — an exclusive hand-off is
//     in flight — and captures the origin only when no chain is active yet.
//   - `exit()` (on unmount) defers a restore that runs only if no other overlay is
//     open by the time it fires, so a synchronous overlay->overlay transition keeps
//     the original origin instead of restoring an intermediate element.
//
// The DOM/timer surface is injected so the state machine is unit-testable without
// a DOM (the app's tests run in a pure Node environment).

export interface OverlayFocusEnv<T> {
  /** The element focused right now (document.activeElement). */
  activeElement: () => T | null
  /** Move focus to `el` if it is still focusable; a no-op for null. */
  restore: (el: T | null) => void
  /** Defer `fn` to a macrotask; returns a handle for `cancelDefer`. */
  defer: (fn: () => void) => number
  /** Cancel a pending `defer`. */
  cancelDefer: (handle: number) => void
}

export interface OverlayFocusTracker {
  /** Call when an overlay mounts. */
  enter: () => void
  /** Call when an overlay unmounts. */
  exit: () => void
}

export function createOverlayFocusTracker<T>(env: OverlayFocusEnv<T>): OverlayFocusTracker {
  let origin: T | null = null
  let openCount = 0
  let pendingRestore: number | undefined

  const enter = (): void => {
    // A hand-off from a just-closed overlay: keep its origin, drop the restore.
    if (pendingRestore !== undefined) {
      env.cancelDefer(pendingRestore)
      pendingRestore = undefined
    }
    // Only the first overlay in a chain captures the origin.
    if (origin === null) origin = env.activeElement()
    openCount++
  }

  const exit = (): void => {
    openCount = Math.max(0, openCount - 1)
    // Defer so a synchronous overlay->overlay transition can cancel this before it
    // runs; only restore once the whole chain has actually closed.
    pendingRestore = env.defer(() => {
      pendingRestore = undefined
      if (openCount === 0) {
        env.restore(origin)
        origin = null
      }
    })
  }

  return { enter, exit }
}

const domEnv: OverlayFocusEnv<HTMLElement> = {
  activeElement: () => document.activeElement as HTMLElement | null,
  restore: (el) => el?.focus?.(),
  defer: (fn) => setTimeout(fn, 0) as unknown as number,
  cancelDefer: (handle) => clearTimeout(handle),
}

/** The default tracker shared by every OverlayDialog instance. */
export const overlayFocusTracker = createOverlayFocusTracker(domEnv)
