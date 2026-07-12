import { type Component, lazy } from 'solid-js'

// AppShell pulls in the full editor / markdown / KaTeX / highlight.js stack, so it
// stays behind the gate to keep the StartScreen first paint minimal. The loader
// lives here (not App.tsx) so the lazy component and intent-based warming share one
// source of truth — a single AppShell loader.
const appShellLoaders = import.meta.glob<{ AppShell: Component }>('./components/AppShell.tsx')
const appShellLoader = appShellLoaders['./components/AppShell.tsx']
if (!appShellLoader) throw new Error('AppShell lazy loader missing')

export const AppShell = lazy(() => appShellLoader().then((m) => ({ default: m.AppShell })))

// Warm the AppShell chunk without mounting it. Best-effort, fired on open-intent
// (StartScreen hover/focus) so it is cached by the time the gate flips. Idempotent
// and swallows failures — the lazy() boundary re-fetches on demand.
let appShellWarmed = false
export function prefetchAppShell(): void {
  if (appShellWarmed) return
  appShellWarmed = true
  void appShellLoader().catch(() => {
    appShellWarmed = false
  })
}

// Chunks the user almost always hits right after the shell mounts: the editor
// (first note) and the three command overlays. Warm them during idle time so the
// first interaction doesn't wait on a network round-trip. Best-effort — failures
// are ignored and the lazy() boundaries re-fetch on demand. These resolve to the
// same modules AppShell lazy-loads, so warming only primes their existing chunks.
const shellChunkWarmers: ReadonlyArray<() => Promise<unknown>> = [
  () => import('./components/EditorPane'),
  () => import('./components/CommandPalette'),
  () => import('./components/QuickSwitcher'),
  () => import('./components/SearchPanel'),
]

let shellChunksWarmed = false
export function warmShellChunks(): void {
  if (shellChunksWarmed) return
  shellChunksWarmed = true
  const run = () => {
    for (const warm of shellChunkWarmers) void warm().catch(() => undefined)
  }
  // Prefer requestIdleCallback so warming never competes with the mount's own
  // work; fall back to a short timeout where it isn't available (Safari).
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 })
  else setTimeout(run, 200)
}
