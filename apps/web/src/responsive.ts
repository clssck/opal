// Viewport breakpoint helpers for the shell. Runtime detection is component-local
// (AppShell owns a matchMedia signal keyed off NARROW_MAX); this module exists for
// the shared breakpoint constant and the store's future viewport-aware initial
// sidebar defaults.

// At or below this width the shell switches sidebars to overlay drawers. Matches
// the CSS `(max-width: NARROWpx)` query — max-width is inclusive, so "narrow" is
// `width <= NARROW_MAX`.
export const NARROW_MAX = 640

// Sidebars boot open on desktop and closed on narrow viewports, so a phone-width
// first paint isn't buried under two drawers and a scrim. The store will seed its
// initial ui.left / ui.right from this once the viewport-aware default lands.
export function defaultSidebarOpen(width: number): boolean {
  return width > NARROW_MAX
}

// When both overlay drawers end up open in narrow mode, single-open is enforced
// by closing whichever was already open before the change, so the just-opened
// drawer wins; if both were already open (e.g. on entering narrow with two open
// sidebars) default to closing the right. Wide mode keeps both open and never
// calls this.
export function drawerToClose(prevLeft: boolean, prevRight: boolean): 'left' | 'right' {
  return prevLeft && !prevRight ? 'left' : 'right'
}
