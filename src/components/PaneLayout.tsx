import { SquareSplitHorizontal, SquareSplitVertical, X } from 'lucide-solid'
import {
  type Component,
  createEffect,
  createSignal,
  For,
  lazy,
  Match,
  on,
  onCleanup,
  Show,
  Suspense,
  Switch,
} from 'solid-js'
import {
  containsSplit,
  orderedPaneGroupIds,
  PANE_RESIZE_STEP,
  ratioFromKey,
  ratioFromPointer,
} from '../paneGeometry'
import {
  activeDocument,
  activePath,
  activeTab,
  closePane,
  resizePaneSplit,
  setActivePane,
  splitPane,
  state,
} from '../store'
import { basenameOf, nameOf } from '../vault/walk'
import {
  MAX_PANE_SPLIT_RATIO,
  MIN_PANE_SPLIT_RATIO,
  type PaneLayoutLeaf,
  type PaneLayoutNode,
  type PaneLayoutSplit,
} from '../workspace/types'
import { focusPaneActiveTab, TabStrip, tabDomId, tabPanelDomId } from './TabStrip'
import './PaneLayout.css'

interface PaneContentProps {
  group: string
}

// Editor / reading content are the two heavy chunks; each pane renders one based
// on the shared view mode. Loaded lazily here (they were AppShell's before the
// split) so the shell shell stays light and every pane instance shares the chunk.
const editorPaneLoaders = import.meta.glob<{ EditorPane: Component<PaneContentProps> }>(
  './EditorPane.tsx',
)
const editorPaneLoader = editorPaneLoaders['./EditorPane.tsx']
if (!editorPaneLoader) throw new Error('EditorPane lazy loader missing')
const EditorPane = lazy(() => editorPaneLoader().then((m) => ({ default: m.EditorPane })))

const readingViewLoaders = import.meta.glob<{ ReadingView: Component<PaneContentProps> }>(
  './ReadingView.tsx',
)
const readingViewLoader = readingViewLoaders['./ReadingView.tsx']
if (!readingViewLoader) throw new Error('ReadingView lazy loader missing')
const ReadingView = lazy(() => readingViewLoader().then((m) => ({ default: m.ReadingView })))

const PANE_MIN = Math.round(MIN_PANE_SPLIT_RATIO * 100)
const PANE_MAX = Math.round(MAX_PANE_SPLIT_RATIO * 100)

// Renders the persisted recursive pane layout. A leaf owns a group-scoped tab
// strip + editor/reading content; a split owns two children and an accessible
// separator that commits its ratio through resizePaneSplit. On narrow viewports
// only the active pane renders (separators hidden) with a switcher exposing the
// hidden groups. All shell chrome (sidebars, notices, overlays) stays in AppShell.
export const PaneLayout: Component<{ narrow: () => boolean }> = (props) => {
  return (
    <div class="opal-panes" classList={{ 'is-narrow': props.narrow() }}>
      <Show when={state.session} fallback={<EmptyState />}>
        <Show
          when={props.narrow()}
          fallback={<LayoutNode node={() => state.session?.workspace.layout} />}
        >
          <Show when={(state.session?.workspace.groups.length ?? 0) > 1}>
            <PaneSwitcher />
          </Show>
          <Show when={state.activePaneId} keyed>
            {(groupId) => <PaneLeaf groupId={groupId} />}
          </Show>
        </Show>
      </Show>
    </div>
  )
}

// A layout position. Switching only on `kind` keeps the component instances (and
// their editors) alive across ratio changes, tab switches, and content edits;
// they are recreated only when the position's structure actually flips
// (pane<->split), i.e. on split/close.
const LayoutNode: Component<{ node: () => PaneLayoutNode | undefined }> = (props) => {
  return (
    <Switch>
      <Match when={props.node()?.kind === 'pane'}>
        <PaneLeaf groupId={(props.node() as PaneLayoutLeaf).groupId} />
      </Match>
      <Match when={props.node()?.kind === 'split'}>
        <PaneSplit node={() => props.node() as PaneLayoutSplit} />
      </Match>
    </Switch>
  )
}

const PaneSplit: Component<{ node: () => PaneLayoutSplit }> = (props) => {
  let containerEl: HTMLDivElement | undefined
  const orientation = () => props.node().orientation
  const [live, setLive] = createSignal(props.node().ratio)
  let dragging = false
  let commitTimer: number | undefined
  // Last split id seen while mounted; used for the on-unmount flush, since the
  // node accessor can point at a collapsed layout during teardown.
  let lastSplitId = props.node().id

  // Track the persisted ratio unless a pointer drag is in flight (then the local
  // live value is authoritative until pointerup commits it).
  createEffect(() => {
    const node = props.node()
    lastSplitId = node.id
    // Don't clobber an in-flight keyboard nudge: a debounced commit is pending
    // (commitTimer set), and an unrelated session replace (e.g. an editor view
    // capture) must not snap the ratio back before the 200ms commit lands.
    if (!dragging && commitTimer === undefined) setLive(node.ratio)
  })

  // Commit only while this split still exists — a debounced keyboard nudge or an
  // unmount flush that lands after the split collapsed (its child pane closed)
  // must be dropped, not sent to resizePaneSplit (which would reject an unknown id).
  const commit = (ratio: number): void => {
    const session = state.session
    if (!session || !containsSplit(session.workspace.layout, lastSplitId)) return
    resizePaneSplit(lastSplitId, ratio)
  }
  const scheduleCommit = (): void => {
    clearTimeout(commitTimer)
    commitTimer = window.setTimeout(() => {
      commitTimer = undefined
      commit(live())
    }, 200)
  }
  const flushCommit = (): void => {
    if (commitTimer === undefined) return
    clearTimeout(commitTimer)
    commitTimer = undefined
    commit(live())
  }

  // Pointer drags update a pending ratio, throttled to one rAF, and commit once
  // on pointerup — matching the sidebar separators, so a drag never thrashes the
  // session store.
  const startDrag = (event: PointerEvent): void => {
    const rect = containerEl?.getBoundingClientRect()
    if (!rect) return
    event.preventDefault()
    dragging = true
    containerEl?.classList.add('is-dragging')
    let pending = live()
    let rafId: number | undefined
    const move = (ev: PointerEvent): void => {
      pending = ratioFromPointer(orientation(), { x: ev.clientX, y: ev.clientY }, rect)
      if (rafId !== undefined) return
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        setLive(pending)
      })
    }
    const up = (ev: PointerEvent): void => {
      pending = ratioFromPointer(orientation(), { x: ev.clientX, y: ev.clientY }, rect)
      if (rafId !== undefined) {
        cancelAnimationFrame(rafId)
        rafId = undefined
      }
      setLive(pending)
      dragging = false
      containerEl?.classList.remove('is-dragging')
      commit(pending)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  }

  const onKey = (event: KeyboardEvent): void => {
    const next = ratioFromKey(event.key, orientation(), live(), PANE_RESIZE_STEP)
    if (next === null) return
    event.preventDefault()
    setLive(next)
    scheduleCommit()
  }

  onCleanup(() => {
    if (commitTimer === undefined) return
    clearTimeout(commitTimer)
    commitTimer = undefined
    commit(live())
  })

  return (
    <div class="opal-split" data-orientation={orientation()} ref={containerEl}>
      <div class="opal-split-child" style={{ flex: `${live()}` }}>
        <LayoutNode node={() => props.node().first} />
      </div>
      <hr
        class="opal-split-separator"
        aria-orientation={orientation() === 'horizontal' ? 'vertical' : 'horizontal'}
        aria-label="Resize split panes"
        aria-valuenow={Math.round(live() * 100)}
        aria-valuemin={PANE_MIN}
        aria-valuemax={PANE_MAX}
        tabindex={0}
        onPointerDown={startDrag}
        onKeyDown={onKey}
        onBlur={flushCommit}
      />
      <div class="opal-split-child" style={{ flex: `${1 - live()}` }}>
        <LayoutNode node={() => props.node().second} />
      </div>
    </div>
  )
}

const PaneLeaf: Component<{ groupId: string }> = (props) => {
  let contentEl: HTMLDivElement | undefined

  const isActive = () => state.activePaneId === props.groupId
  const activate = (): void => {
    if (!isActive()) setActivePane(props.groupId)
  }
  const labelledBy = () => {
    const tab = activeTab(props.groupId)
    return tab ? tabDomId(tab.id) : undefined
  }

  // One-shot fade when this pane's open note or the view mode changes — mirrors
  // the pre-split .opal-main fade, now scoped per pane. Reduced-motion zeroes it
  // globally (theme media query).
  createEffect(
    on(
      () => [activePath(props.groupId), state.mode],
      () => {
        const el = contentEl
        if (!el) return
        el.classList.remove('opal-fade')
        requestAnimationFrame(() => el.classList.add('opal-fade'))
      },
      { defer: true },
    ),
  )

  return (
    <section
      class="opal-pane"
      classList={{ 'is-active-pane': isActive() }}
      id={tabPanelDomId(props.groupId)}
      role="tabpanel"
      aria-labelledby={labelledBy()}
      tabindex={-1}
      onPointerDown={activate}
      onFocusIn={activate}
    >
      <div class="opal-pane-bar">
        <TabStrip group={props.groupId} />
        <PaneControls groupId={props.groupId} />
      </div>
      <div class="opal-pane-content" ref={contentEl}>
        <Show when={activeDocument(props.groupId)} fallback={<EmptyState />}>
          <Suspense fallback={null}>
            <Show when={state.mode === 'read'} fallback={<EditorPane group={props.groupId} />}>
              <ReadingView group={props.groupId} />
            </Show>
          </Suspense>
        </Show>
      </div>
    </section>
  )
}

const PaneControls: Component<{ groupId: string }> = (props) => {
  const isSolePane = () => (state.session?.workspace.groups.length ?? 1) <= 1
  return (
    <fieldset class="opal-pane-controls">
      <legend class="sr-only">Pane layout</legend>
      <button
        type="button"
        class="opal-pane-control"
        aria-label="Split pane horizontally"
        title="Split pane horizontally"
        onClick={() => {
          const id = splitPane(props.groupId, 'horizontal')
          if (id) focusPaneActiveTab(id)
        }}
      >
        <SquareSplitHorizontal size={15} aria-hidden="true" />
      </button>
      <button
        type="button"
        class="opal-pane-control"
        aria-label="Split pane vertically"
        title="Split pane vertically"
        onClick={() => {
          const id = splitPane(props.groupId, 'vertical')
          if (id) focusPaneActiveTab(id)
        }}
      >
        <SquareSplitVertical size={15} aria-hidden="true" />
      </button>
      <button
        type="button"
        class="opal-pane-control"
        aria-label="Close pane"
        title="Close pane"
        disabled={isSolePane()}
        onClick={() => {
          if (closePane(props.groupId)) focusPaneActiveTab(state.activePaneId)
        }}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </fieldset>
  )
}

// Narrow-viewport switcher: only one pane renders at a time, so this keeps every
// group reachable. Labels prefer the pane's active note; empty panes fall back to
// an ordinal.
const PaneSwitcher: Component = () => {
  const groupIds = () => {
    const layout = state.session?.workspace.layout
    return layout ? orderedPaneGroupIds(layout) : []
  }
  return (
    <nav class="opal-pane-switcher" aria-label="Switch pane">
      <For each={groupIds()}>
        {(groupId, index) => {
          const tab = () => activeTab(groupId)
          const label = () => {
            const current = tab()
            return current ? basenameOf(nameOf(current.path)) : `Pane ${index() + 1}`
          }
          const active = () => state.activePaneId === groupId
          return (
            <button
              type="button"
              class="opal-pane-switch"
              classList={{ active: active() }}
              aria-pressed={active()}
              onClick={() => setActivePane(groupId)}
            >
              {label()}
            </button>
          )
        }}
      </For>
    </nav>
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
