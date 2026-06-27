import { type Component, createEffect, on, Show } from 'solid-js'
import { setLeftWidth, setRightWidth, setSidebarWidthVar, state } from '../store'
import { CommandPalette } from './CommandPalette'
import { CreateDialog } from './CreateDialog'
import { EditorPane } from './EditorPane'
import { Explorer } from './Explorer'
import { GraphView } from './GraphView'
import { QuickSwitcher } from './QuickSwitcher'
import { ReadingView } from './ReadingView'
import { RightSidebar } from './RightSidebar'
import { SearchPanel } from './SearchPanel'
import { Settings } from './Settings'
import { StatusBar } from './StatusBar'
import { Topbar } from './Topbar'
import './AppShell.css'

export const AppShell: Component = () => {
  let mainEl: HTMLElement | undefined
  let bodyEl: HTMLDivElement | undefined
  let shellEl: HTMLDivElement | undefined

  // Subtle fade when the open note or view mode changes — re-triggered by
  // dropping then re-adding the one-shot class on the next frame. Instant under
  // prefers-reduced-motion (global media query zeroes the duration).
  createEffect(
    on(
      () => [state.activeFile, state.mode],
      () => {
        const el = mainEl
        if (!el) return
        el.classList.remove('opal-fade')
        requestAnimationFrame(() => el.classList.add('opal-fade'))
      },
      { defer: true },
    ),
  )

  // Drag a handle to resize the adjacent sidebar live. Window listeners (not
  // pointer capture) keep the drag alive past the 5px handle; move events only
  // update a pending width, then one rAF writes the CSS var. Solid state and
  // localStorage are committed once on pointerup.
  const startResize = (e: PointerEvent, side: 'left' | 'right') => {
    const rect = bodyEl?.getBoundingClientRect()
    if (!rect) return
    e.preventDefault()

    const targetPx = (clientX: number) =>
      side === 'left' ? clientX - rect.left : rect.right - clientX
    let pendingPx = side === 'left' ? state.leftWidth : state.rightWidth
    let didMove = false
    let rafId: number | undefined

    const move = (ev: PointerEvent) => {
      didMove = true
      pendingPx = targetPx(ev.clientX)
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        pendingPx = setSidebarWidthVar(side, pendingPx)
      })
    }
    const up = (ev: PointerEvent) => {
      if (didMove) pendingPx = targetPx(ev.clientX)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      if (side === 'left') setLeftWidth(pendingPx)
      else setRightWidth(pendingPx)
      shellEl?.classList.remove('is-resizing')
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }

    shellEl?.classList.add('is-resizing')
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  return (
    <div class="opal-shell" ref={shellEl}>
      <Topbar />
      <div class="opal-body" ref={bodyEl}>
        <Show when={state.ui.left}>
          <aside class="opal-left">
            <Explorer />
          </aside>
          <div class="resize-handle" onPointerDown={(e) => startResize(e, 'left')} />
        </Show>
        <main class="opal-main" ref={mainEl}>
          <Show when={state.doc} fallback={<EmptyState />}>
            <Show when={state.mode === 'read'} fallback={<EditorPane />}>
              <ReadingView />
            </Show>
          </Show>
        </main>
        <Show when={state.ui.right}>
          <div class="resize-handle" onPointerDown={(e) => startResize(e, 'right')} />
          <aside class="opal-right">
            <RightSidebar />
          </aside>
        </Show>
      </div>
      <StatusBar />
      <Show when={state.ui.palette}>
        <CommandPalette />
      </Show>
      <Show when={state.ui.switcher}>
        <QuickSwitcher />
      </Show>
      <Show when={state.ui.search}>
        <SearchPanel />
      </Show>
      <Show when={state.ui.graph}>
        <GraphView />
      </Show>
      <Show when={state.ui.settings}>
        <Settings />
      </Show>
      <Show when={state.creator} keyed>
        {(creator) => <CreateDialog kind={creator.kind} folder={creator.folder} />}
      </Show>
    </div>
  )
}

const EmptyState: Component = () => (
  <div class="opal-empty">
    <div>
      <h2>No note open</h2>
      <p>
        Pick a note on the left, or press <kbd>Ctrl/⌘</kbd> + <kbd>O</kbd>.
      </p>
    </div>
  </div>
)
