import type { Component } from 'solid-js'
import { createEffect, lazy, on, Show, Suspense } from 'solid-js'
import { dismissNotice, setLeftWidth, setRightWidth, setSidebarWidthVar, state } from '../store'
import { Explorer } from './Explorer'
import { RightSidebar } from './RightSidebar'
import { StatusBar } from './StatusBar'
import { TabStrip } from './TabStrip'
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

const editorPaneLoader = requireLoader(
  import.meta.glob<LazyModule<'EditorPane'>>('./EditorPane.tsx'),
  './EditorPane.tsx',
)
const readingViewLoader = requireLoader(
  import.meta.glob<LazyModule<'ReadingView'>>('./ReadingView.tsx'),
  './ReadingView.tsx',
)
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

const EditorPane = lazy(() => editorPaneLoader().then((m) => ({ default: m.EditorPane })))
const ReadingView = lazy(() => readingViewLoader().then((m) => ({ default: m.ReadingView })))
const GraphView = lazy(() => graphViewLoader().then((m) => ({ default: m.GraphView })))
const CommandPalette = lazy(() =>
  commandPaletteLoader().then((m) => ({ default: m.CommandPalette })),
)
const QuickSwitcher = lazy(() => quickSwitcherLoader().then((m) => ({ default: m.QuickSwitcher })))
const SearchPanel = lazy(() => searchPanelLoader().then((m) => ({ default: m.SearchPanel })))
const Settings = lazy(() => settingsLoader().then((m) => ({ default: m.Settings })))
const CreateDialog = lazy(() => createDialogLoader().then((m) => ({ default: m.CreateDialog })))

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
      <div class="opal-body" ref={bodyEl}>
        <Show when={state.ui.left}>
          <aside class="opal-left">
            <Explorer />
          </aside>
          <div class="resize-handle" onPointerDown={(e) => startResize(e, 'left')} />
        </Show>
        <main class="opal-main" ref={mainEl}>
          <TabStrip />
          <Show when={state.doc} fallback={<EmptyState />}>
            <Show
              when={state.mode === 'read'}
              fallback={
                <Suspense fallback={null}>
                  <EditorPane />
                </Suspense>
              }
            >
              <Suspense fallback={null}>
                <ReadingView />
              </Suspense>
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
