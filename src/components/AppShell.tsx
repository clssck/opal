import type { Component } from 'solid-js'
import { createEffect, createSignal, lazy, onCleanup, onMount, Show, Suspense } from 'solid-js'
import { warmShellChunks } from '../prefetch'
import { LEFT_BOUNDS, pointerWidth, RESIZE_STEP, RIGHT_BOUNDS, widthFromKey } from '../resize'
import { drawerToClose, NARROW_MAX } from '../responsive'
import {
  dismissNotice,
  setLeftWidth,
  setRightWidth,
  setSidebarWidthVar,
  state,
  syncSidebarVisibilityForViewport,
  toggleLeft,
  toggleRight,
} from '../store'
import { AppUpdateNotice } from './AppUpdateNotice'
import { Explorer } from './Explorer'
import { PaneLayout } from './PaneLayout'
import { RightSidebar } from './RightSidebar'
import { ScaleStatus } from './ScaleStatus'
import { StatusBar } from './StatusBar'
import { Topbar } from './Topbar'
import './AppShell.css'

type LazyModule<
  K extends string,
  P extends Record<string, unknown> = Record<string, never>,
> = Record<K, Component<P>>

type ModuleLoader<M> = () => Promise<M>

function requireLoader<M>(loaders: Record<string, ModuleLoader<M>>, path: string): ModuleLoader<M> {
  const loader = loaders[path]
  if (!loader) throw new Error(`Lazy loader missing: ${path}`)
  return loader
}

const graphViewLoader = requireLoader(
  import.meta.glob<LazyModule<'GraphView'>>('./GraphView.tsx'),
  './GraphView.tsx',
)
const commandPaletteLoader = requireLoader(
  import.meta.glob<LazyModule<'CommandPalette'>>('./CommandPalette.tsx'),
  './CommandPalette.tsx',
)
const quickSwitcherLoader = requireLoader(
  import.meta.glob<LazyModule<'QuickSwitcher'>>('./QuickSwitcher.tsx'),
  './QuickSwitcher.tsx',
)
const searchPanelLoader = requireLoader(
  import.meta.glob<LazyModule<'SearchPanel'>>('./SearchPanel.tsx'),
  './SearchPanel.tsx',
)
const settingsLoader = requireLoader(
  import.meta.glob<LazyModule<'Settings'>>('./Settings.tsx'),
  './Settings.tsx',
)
const createDialogLoader = requireLoader(
  import.meta.glob<LazyModule<'CreateDialog', { kind: 'note' | 'folder'; folder: string }>>(
    './CreateDialog.tsx',
  ),
  './CreateDialog.tsx',
)

const GraphView = lazy(() => graphViewLoader().then((m) => ({ default: m.GraphView })))
const CommandPalette = lazy(() =>
  commandPaletteLoader().then((m) => ({ default: m.CommandPalette })),
)
const QuickSwitcher = lazy(() => quickSwitcherLoader().then((m) => ({ default: m.QuickSwitcher })))
const SearchPanel = lazy(() => searchPanelLoader().then((m) => ({ default: m.SearchPanel })))
const Settings = lazy(() => settingsLoader().then((m) => ({ default: m.Settings })))
const CreateDialog = lazy(() => createDialogLoader().then((m) => ({ default: m.CreateDialog })))

export const AppShell: Component = () => {
  let bodyEl: HTMLDivElement | undefined
  let shellEl: HTMLDivElement | undefined

  // Live separator widths, for keyboard resize + ARIA feedback. Pointer drags
  // write the CSS var directly and only commit to the store on pointerup, so
  // these track the persisted widths (kept in sync by the setters below).
  const [leftPx, setLeftPx] = createSignal(state.leftWidth)
  const [rightPx, setRightPx] = createSignal(state.rightWidth)
  createEffect(() => setLeftPx(state.leftWidth))
  createEffect(() => setRightPx(state.rightWidth))

  // Overlay-drawer mode: at/below NARROW_MAX the sidebars float over the content
  // behind a scrim instead of squeezing it. Detection is component-local.
  const [narrow, setNarrow] = createSignal(false)
  const drawerOpen = () => narrow() && (state.ui.left || state.ui.right)
  const closeDrawers = () => {
    if (state.ui.left) toggleLeft()
    if (state.ui.right) toggleRight()
  }

  // Narrow overlay-drawer mode is single-open: opening one sidebar closes the
  // other. The store toggles are independent, so enforce the invariant here off
  // the responsive signal; wide mode keeps both sidebars open unchanged.
  let prevLeft = state.ui.left
  let prevRight = state.ui.right
  createEffect(() => {
    const left = state.ui.left
    const right = state.ui.right
    if (narrow() && left && right) {
      if (drawerToClose(prevLeft, prevRight) === 'left') toggleLeft()
      else toggleRight()
    }
    prevLeft = state.ui.left
    prevRight = state.ui.right
  })

  // While a PWA update flush is in flight (editorMutationFrozen) make the whole
  // shell inert except the update prompt (marked data-opal-update-notice), so no
  // create/delete/move interaction can race the final flush + reload. Restored
  // when the freeze lifts.
  createEffect(() => {
    const frozen = state.editorMutationFrozen
    const shell = shellEl
    if (!shell) return
    for (const child of Array.from(shell.children)) {
      if (child instanceof HTMLElement) {
        child.inert = frozen && !child.hasAttribute('data-opal-update-notice')
      }
    }
  })

  onMount(() => {
    // Warm the editor / command-overlay chunks now the shell is up (idle, best-effort).
    warmShellChunks()

    const mq = window.matchMedia(`(max-width: ${NARROW_MAX}px)`)
    const syncNarrow = (isNarrow: boolean) => {
      setNarrow(isNarrow)
      syncSidebarVisibilityForViewport(isNarrow)
    }
    syncNarrow(mq.matches)
    const onNarrowChange = (e: MediaQueryListEvent) => syncNarrow(e.matches)
    mq.addEventListener('change', onNarrowChange)

    // Escape closes an open drawer — but only once nothing higher (overlays,
    // settings, creator, all handled by App's own Escape) is showing. Capture
    // phase runs before App's bubble handler, so on a shared keypress we defer to
    // it instead of double-closing.
    const onEscapeCapture = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || !drawerOpen()) return
      if (
        state.ui.palette ||
        state.ui.switcher ||
        state.ui.search ||
        state.ui.graph ||
        state.ui.settings ||
        state.creator
      )
        return
      closeDrawers()
    }
    window.addEventListener('keydown', onEscapeCapture, true)

    onCleanup(() => {
      mq.removeEventListener('change', onNarrowChange)
      window.removeEventListener('keydown', onEscapeCapture, true)
    })
  })
  // Drag a handle to resize the adjacent sidebar live. Window listeners (not
  // pointer capture) keep the drag alive past the handle; move events only update
  // a pending width, then one rAF writes the CSS var. Solid state and localStorage
  // are committed once on pointerup.
  const startResize = (e: PointerEvent, side: 'left' | 'right') => {
    const rect = bodyEl?.getBoundingClientRect()
    if (!rect) return
    e.preventDefault()
    const bounds = side === 'left' ? LEFT_BOUNDS : RIGHT_BOUNDS

    let pendingPx = side === 'left' ? state.leftWidth : state.rightWidth
    let didMove = false
    let rafId: number | undefined

    const move = (ev: PointerEvent) => {
      didMove = true
      pendingPx = pointerWidth(side, ev.clientX, rect, bounds)
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        setSidebarWidthVar(side, pendingPx)
      })
    }
    const up = (ev: PointerEvent) => {
      if (didMove) pendingPx = pointerWidth(side, ev.clientX, rect, bounds)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      if (side === 'left') setLeftWidth(pendingPx)
      else setRightWidth(pendingPx)
      shellEl?.classList.remove('is-resizing')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }

    shellEl?.classList.add('is-resizing')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  // Keyboard-operable separators: Arrow/Home/End nudge the width live (CSS var +
  // ARIA valuenow) and commit to the store on a trailing debounce, so held keys
  // don't thrash localStorage. Blur flushes any pending commit immediately.
  let leftCommit: number | undefined
  let rightCommit: number | undefined
  const scheduleCommit = (side: 'left' | 'right') => {
    if (side === 'left') {
      clearTimeout(leftCommit)
      leftCommit = window.setTimeout(() => {
        leftCommit = undefined
        setLeftWidth(leftPx())
      }, 250)
    } else {
      clearTimeout(rightCommit)
      rightCommit = window.setTimeout(() => {
        rightCommit = undefined
        setRightWidth(rightPx())
      }, 250)
    }
  }
  const flushCommit = (side: 'left' | 'right') => {
    if (side === 'left') {
      if (leftCommit === undefined) return
      clearTimeout(leftCommit)
      leftCommit = undefined
      setLeftWidth(leftPx())
    } else {
      if (rightCommit === undefined) return
      clearTimeout(rightCommit)
      rightCommit = undefined
      setRightWidth(rightPx())
    }
  }
  const onSeparatorKey = (e: KeyboardEvent, side: 'left' | 'right') => {
    const bounds = side === 'left' ? LEFT_BOUNDS : RIGHT_BOUNDS
    const current = side === 'left' ? leftPx() : rightPx()
    const next = widthFromKey(e.key, side, current, RESIZE_STEP, bounds)
    if (next === null) return
    e.preventDefault()
    setSidebarWidthVar(side, next)
    if (side === 'left') setLeftPx(next)
    else setRightPx(next)
    scheduleCommit(side)
  }
  onCleanup(() => {
    clearTimeout(leftCommit)
    clearTimeout(rightCommit)
  })
  return (
    <div class="opal-shell" classList={{ 'is-narrow': narrow() }} ref={shellEl}>
      <Topbar />
      <Show when={state.notice}>
        {(notice) => (
          <div class="opal-notice" role="status">
            <span>{notice()}</span>
            <button type="button" class="opal-notice-dismiss" onClick={dismissNotice}>
              Dismiss
            </button>
          </div>
        )}
      </Show>
      <AppUpdateNotice />
      <div class="opal-body" ref={bodyEl}>
        <Show when={state.ui.left}>
          <aside class="opal-left" id="opal-left-panel">
            <Explorer />
          </aside>
          <hr
            class="resize-handle"
            aria-orientation="vertical"
            aria-label="Resize file explorer"
            aria-controls="opal-left-panel"
            aria-valuenow={leftPx()}
            aria-valuemin={LEFT_BOUNDS.min}
            aria-valuemax={LEFT_BOUNDS.max}
            tabindex={0}
            onPointerDown={(e) => startResize(e, 'left')}
            onKeyDown={(e) => onSeparatorKey(e, 'left')}
            onBlur={() => flushCommit('left')}
          />
        </Show>
        <PaneLayout narrow={narrow} />
        <Show when={state.ui.right}>
          <hr
            class="resize-handle"
            aria-orientation="vertical"
            aria-label="Resize right sidebar"
            aria-controls="opal-right-panel"
            aria-valuenow={rightPx()}
            aria-valuemin={RIGHT_BOUNDS.min}
            aria-valuemax={RIGHT_BOUNDS.max}
            tabindex={0}
            onPointerDown={(e) => startResize(e, 'right')}
            onKeyDown={(e) => onSeparatorKey(e, 'right')}
            onBlur={() => flushCommit('right')}
          />
          <aside class="opal-right" id="opal-right-panel">
            <RightSidebar />
          </aside>
        </Show>
        <Show when={drawerOpen()}>
          <button
            type="button"
            class="opal-scrim"
            aria-label="Close sidebar"
            onClick={closeDrawers}
          />
        </Show>
      </div>
      <ScaleStatus />
      <StatusBar />
      <Show when={state.ui.palette}>
        <Suspense fallback={null}>
          <CommandPalette />
        </Suspense>
      </Show>
      <Show when={state.ui.switcher}>
        <Suspense fallback={null}>
          <QuickSwitcher />
        </Suspense>
      </Show>
      <Show when={state.ui.search}>
        <Suspense fallback={null}>
          <SearchPanel />
        </Suspense>
      </Show>
      <Show when={state.ui.graph}>
        <Suspense fallback={null}>
          <GraphView />
        </Suspense>
      </Show>
      <Show when={state.ui.settings}>
        <Suspense fallback={null}>
          <Settings />
        </Suspense>
      </Show>
      <Show when={state.creator} keyed>
        {(creator) => (
          <Suspense fallback={null}>
            <CreateDialog kind={creator.kind} folder={creator.folder} />
          </Suspense>
        )}
      </Show>
    </div>
  )
}
