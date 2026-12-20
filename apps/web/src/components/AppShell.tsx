import {
  type Component,
  createEffect,
  createSignal,
  lazy,
  Loading,
  onSettled,
  Show,
} from 'solid-js'
import { warmShellChunks } from '../prefetch'
import { LEFT_BOUNDS, pointerWidth, RESIZE_STEP, RIGHT_BOUNDS, widthFromKey } from '../resize'
import { drawerToClose, NARROW_MAX } from '../responsive'
import {
  dismissNotice,
  getTaskPlanner,
  setLeftWidth,
  setOverlay,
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
// Tag clicks send the query on the next frame, before a cold lazy import could resolve.
import { SearchPanel } from './SearchPanel'
import { StatusBar } from './StatusBar'
import { Topbar } from './Topbar'
import { Button } from './ui/button'
import './AppShell.css'

const GraphView = lazy(() => import('./GraphView'), { export: 'GraphView' })
const CommandPalette = lazy(() => import('./CommandPalette'), { export: 'CommandPalette' })
const QuickSwitcher = lazy(() => import('./QuickSwitcher'), { export: 'QuickSwitcher' })
const Settings = lazy(() => import('./Settings'), { export: 'Settings' })
const CreateDialog = lazy(() => import('./CreateDialog'), { export: 'CreateDialog' })

const PlannerWorkspace: Component = () => {
  let root!: HTMLDivElement
  let close!: HTMLButtonElement
  onSettled(() => {
    close.focus()
  })
  createEffect(getTaskPlanner, (instance) => instance?.mount(root))
  return (
    <section class='opal-workspace-planner' aria-label='Tasks & Calendar'>
      <div class='opal-workspace-planner-actions'>
        <Button ref={close} variant='ghost' size='sm' onClick={() => setOverlay('planner', false)}>
          Back to notes
        </Button>
      </div>
      <div ref={root} />
    </section>
  )
}

export const AppShell: Component = () => {
  let bodyEl: HTMLDivElement | undefined
  let shellEl: HTMLDivElement | undefined

  // Live separator widths, for keyboard resize + ARIA feedback. Pointer drags
  // write the CSS var directly and only commit to the store on pointerup, so
  // these track the persisted widths (kept in sync by the setters below).
  const [leftPx, setLeftPx] = createSignal(() => state.leftWidth)
  const [rightPx, setRightPx] = createSignal(() => state.rightWidth)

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
  createEffect(
    () => ({ left: state.ui.left, right: state.ui.right, narrow: narrow() }),
    ({ left, right, narrow }, prev) => {
      if (!narrow || !left || !right) return
      if (drawerToClose(prev?.left ?? left, prev?.right ?? right) === 'left') toggleLeft()
      else toggleRight()
    },
  )

  // Freeze the shell while committing the last changes before a PWA update.
  createEffect(
    () => state.editorMutationFrozen,
    (frozen) => {
      const shell = shellEl
      if (!shell) return
      for (const child of Array.from(shell.children)) {
        if (child instanceof HTMLElement) {
          child.inert = frozen && !child.hasAttribute('data-opal-update-notice')
        }
      }
    },
  )

  onSettled(() => {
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
        state.ui.planner ||
        state.ui.settings ||
        state.creator
      )
        return
      closeDrawers()
    }
    window.addEventListener('keydown', onEscapeCapture, true)

    return () => {
      mq.removeEventListener('change', onNarrowChange)
      window.removeEventListener('keydown', onEscapeCapture, true)
      clearTimeout(leftCommit)
      clearTimeout(rightCommit)
    }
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
  return (
    <div class={{ 'opal-shell': true, 'is-narrow': narrow() }} ref={shellEl}>
      <Topbar />
      <Show when={state.notice}>
        {(notice) => (
          <div class='opal-notice' role='status'>
            <span>{notice()}</span>
            <button type='button' class='opal-notice-dismiss' onClick={dismissNotice}>
              Dismiss
            </button>
          </div>
        )}
      </Show>
      <AppUpdateNotice />
      <div class='opal-body' ref={bodyEl}>
        <Show when={state.ui.left}>
          <aside class='opal-left' id='opal-left-panel'>
            <Explorer />
          </aside>
          <hr
            class='resize-handle'
            aria-orientation='vertical'
            aria-label='Resize file explorer'
            aria-controls='opal-left-panel'
            aria-valuenow={leftPx()}
            aria-valuemin={LEFT_BOUNDS.min}
            aria-valuemax={LEFT_BOUNDS.max}
            tabindex={0}
            onPointerDown={(e) => startResize(e, 'left')}
            onKeyDown={(e) => onSeparatorKey(e, 'left')}
            onBlur={() => flushCommit('left')}
          />
        </Show>
        <div class='opal-workspace-notes' hidden={state.ui.planner}>
          <PaneLayout narrow={narrow} />
        </div>
        <Show when={state.ui.planner}>
          <PlannerWorkspace />
        </Show>
        <Show when={state.ui.right}>
          <hr
            class='resize-handle'
            aria-orientation='vertical'
            aria-label='Resize right sidebar'
            aria-controls='opal-right-panel'
            aria-valuenow={rightPx()}
            aria-valuemin={RIGHT_BOUNDS.min}
            aria-valuemax={RIGHT_BOUNDS.max}
            tabindex={0}
            onPointerDown={(e) => startResize(e, 'right')}
            onKeyDown={(e) => onSeparatorKey(e, 'right')}
            onBlur={() => flushCommit('right')}
          />
          <aside class='opal-right' id='opal-right-panel'>
            <RightSidebar />
          </aside>
        </Show>
        <Show when={drawerOpen()}>
          <button
            type='button'
            class='opal-scrim'
            aria-label='Close sidebar'
            onClick={closeDrawers}
          />
        </Show>
      </div>
      <ScaleStatus />
      <StatusBar />
      <Show when={state.ui.palette}>
        <Loading fallback={null}>
          <CommandPalette />
        </Loading>
      </Show>
      <Show when={state.ui.switcher}>
        <Loading fallback={null}>
          <QuickSwitcher />
        </Loading>
      </Show>
      <Show when={state.ui.search}>
        <Loading fallback={null}>
          <SearchPanel />
        </Loading>
      </Show>
      <Show when={state.ui.graph}>
        <Loading fallback={null}>
          <GraphView />
        </Loading>
      </Show>
      <Show when={state.ui.settings}>
        <Loading fallback={null}>
          <Settings />
        </Loading>
      </Show>
      <Show when={state.creator} keyed>
        {(creator) => (
          <Loading fallback={null}>
            <CreateDialog kind={creator.kind} folder={creator.folder} />
          </Loading>
        )}
      </Show>
    </div>
  )
}
