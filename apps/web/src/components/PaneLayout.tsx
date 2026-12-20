import { isCanvasPath } from '@opal/core/modules'
import {
  SquareAxisVertical as SquareSplitHorizontal,
  SquareAxisHorizontal as SquareSplitVertical,
  X,
} from '~/icons/lucide'
import {
  type Component,
  createMemo,
  createSignal,
  Errored,
  For,
  lazy,
  Loading,
  Match,
  onSettled,
  Show,
  Switch,
} from 'solid-js'
import { isImagePath } from '../markdown/util'
import {
  containsSplit,
  orderedPaneGroupIds,
  PANE_RESIZE_STEP,
  ratioFromKey,
  ratioFromPointer,
} from '../paneGeometry'
import {
  activeDocument,
  activeTab,
  closePane,
  resizePaneSplit,
  setActivePane,
  setSettingsOpen,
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
import { ImagePreview } from './ImagePreview'
import { focusPaneActiveTab, TabStrip, tabDomId, tabPanelDomId } from './TabStrip'
import { Button } from './ui/button'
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

const canvasPaneLoaders = import.meta.glob<{
  CanvasPane: Component<PaneContentProps & { path: string }>
}>('./CanvasPane.tsx')
const canvasPaneLoader = canvasPaneLoaders['./CanvasPane.tsx']
if (!canvasPaneLoader) throw new Error('CanvasPane lazy loader missing')
const CanvasPane = lazy(() => canvasPaneLoader().then((m) => ({ default: m.CanvasPane })))

const PANE_MIN = Math.round(MIN_PANE_SPLIT_RATIO * 100)
const PANE_MAX = Math.round(MAX_PANE_SPLIT_RATIO * 100)

// Renders the persisted recursive pane layout. A leaf owns a group-scoped tab
// strip + editor/reading content; a split owns two children and an accessible
// separator that commits its ratio through resizePaneSplit. On narrow viewports
// only the active pane renders (separators hidden) with a switcher exposing the
// hidden groups. All shell chrome (sidebars, notices, overlays) stays in AppShell.
export const PaneLayout: Component<{ narrow: () => boolean }> = (props) => {
  return (
    <div class={['opal-panes', { 'is-narrow': props.narrow() }]}>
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
      <Match
        when={props.node()?.kind === 'split' ? (props.node() as PaneLayoutSplit).id : null}
        keyed
      >
        {(id) => <PaneSplit id={id} node={() => props.node() as PaneLayoutSplit} />}
      </Match>
    </Switch>
  )
}

const PaneSplit: Component<{ id: string; node: () => PaneLayoutSplit }> = (props) => {
  let containerEl: HTMLDivElement | undefined
  const orientation = () => props.node().orientation
  const [preview, setPreview] = createSignal<number | null>(null)
  const [dragging, setDragging] = createSignal(false)
  const live = () => preview() ?? props.node().ratio
  let keyboardRatio: number | null = null
  let keyboardTimer: number | undefined
  let disposeDrag: (() => number) | undefined

  // A resize can finish as the layout collapses. Commit only to the same split.
  const commit = (ratio: number): void => {
    const session = state.session
    if (!session || !containsSplit(session.workspace.layout, props.id)) return
    resizePaneSplit(props.id, ratio)
  }
  const flushKeyboard = (): void => {
    if (keyboardRatio === null) return
    window.clearTimeout(keyboardTimer)
    const ratio = keyboardRatio
    keyboardRatio = null
    commit(ratio)
    setPreview(null)
  }

  // Pointer drags paint at most once per frame and persist only the final ratio.
  const startDrag = (event: PointerEvent): void => {
    if (event.button !== 0 || disposeDrag) return
    const rect = containerEl?.getBoundingClientRect()
    const axis = orientation()
    if (!rect || (axis === 'horizontal' ? rect.width : rect.height) <= 0) return
    event.preventDefault()
    setDragging(true)
    let pending = keyboardRatio ?? props.node().ratio
    window.clearTimeout(keyboardTimer)
    keyboardRatio = null
    let frame: number | undefined
    const pointerId = event.pointerId
    const move = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      pending = ratioFromPointer(axis, { x: ev.clientX, y: ev.clientY }, rect)
      if (frame !== undefined) return
      frame = requestAnimationFrame(() => {
        frame = undefined
        setPreview(pending)
      })
    }
    const finish = (): void => {
      disposeDrag?.()
      commit(pending)
      setPreview(null)
      setDragging(false)
    }
    const up = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return
      pending = ratioFromPointer(axis, { x: ev.clientX, y: ev.clientY }, rect)
      finish()
    }
    const cancel = (ev: PointerEvent): void => {
      if (ev.pointerId === pointerId) finish()
    }
    disposeDrag = () => {
      if (frame !== undefined) cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', cancel)
      window.removeEventListener('blur', finish)
      disposeDrag = undefined
      return pending
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', cancel)
    window.addEventListener('blur', finish)
  }

  const onKey = (event: KeyboardEvent): void => {
    if (disposeDrag) return
    const next = ratioFromKey(
      event.key,
      orientation(),
      keyboardRatio ?? props.node().ratio,
      PANE_RESIZE_STEP,
    )
    if (next === null) return
    event.preventDefault()
    // Key repeats may happen before the preview signal flushes.
    keyboardRatio = next
    setPreview(next)
    window.clearTimeout(keyboardTimer)
    keyboardTimer = window.setTimeout(flushKeyboard, 200)
  }

  onSettled(() => () => {
    window.clearTimeout(keyboardTimer)
    const pending = disposeDrag?.() ?? keyboardRatio
    if (pending !== null) queueMicrotask(() => commit(pending))
  })

  return (
    <div
      class={['opal-split', { 'is-dragging': dragging() }]}
      data-orientation={orientation()}
      ref={containerEl}
    >
      <div class='opal-split-child' style={{ flex: `${live()}` }}>
        <LayoutNode node={() => props.node().first} />
      </div>
      <hr
        class='opal-split-separator'
        aria-orientation={orientation() === 'horizontal' ? 'vertical' : 'horizontal'}
        aria-label='Resize split panes'
        aria-valuenow={Math.round(live() * 100)}
        aria-valuemin={PANE_MIN}
        aria-valuemax={PANE_MAX}
        tabindex={0}
        onPointerDown={startDrag}
        onKeyDown={onKey}
        onBlur={flushKeyboard}
      />
      <div class='opal-split-child' style={{ flex: `${1 - live()}` }}>
        <LayoutNode node={() => props.node().second} />
      </div>
    </div>
  )
}

const PaneLeaf: Component<{ groupId: string }> = (props) => {
  const isActive = () => state.activePaneId === props.groupId
  const activate = (): void => {
    if (!isActive()) setActivePane(props.groupId)
  }
  const labelledBy = () => {
    const tab = activeTab(props.groupId)
    return tab ? tabDomId(tab.id) : undefined
  }
  const path = createMemo(() => activeTab(props.groupId)?.path ?? '')
  const canvas = createMemo(() => {
    const file = path()
    const group = props.groupId
    // Include the vault and pane dependencies so even identical paths remount
    // after a vault switch or when a split collapses onto a different group.
    return state.session?.vaultId && isCanvasPath(file) ? { path: file, group } : null
  })

  return (
    <section
      class={['opal-pane', { 'is-active-pane': isActive() }]}
      id={tabPanelDomId(props.groupId)}
      role='tabpanel'
      aria-labelledby={labelledBy()}
      tabindex={-1}
      onPointerDown={activate}
      onFocusIn={activate}
    >
      <div class='opal-pane-bar'>
        <TabStrip group={props.groupId} />
        <PaneControls groupId={props.groupId} />
      </div>
      <div class='opal-pane-content'>
        <Show when={activeDocument(props.groupId)} fallback={<EmptyState />}>
          <Switch>
            <Match when={canvas()} keyed>
              {(board) => (
                <Show
                  when={state.settings.modules.canvas}
                  fallback={
                    <div class='opal-empty'>
                      <div>
                        <h2>Opal Canvas is off</h2>
                        <p>Enable Canvas in Settings → Modules to open this board.</p>
                        <Button
                          variant='secondary'
                          size='sm'
                          class='mt-3'
                          onClick={() => setSettingsOpen(true)}
                        >
                          Open settings
                        </Button>
                      </div>
                    </div>
                  }
                >
                  <Errored
                    fallback={() => (
                      <div class='opal-empty' role='alert'>
                        <div>
                          <h2>Couldn’t load the canvas editor</h2>
                          <p>Reload Opal to try again.</p>
                        </div>
                      </div>
                    )}
                  >
                    <Loading
                      fallback={
                        <div class='opal-empty' role='status'>
                          Opening canvas…
                        </div>
                      }
                    >
                      <CanvasPane group={board.group} path={board.path} />
                    </Loading>
                  </Errored>
                </Show>
              )}
            </Match>
            <Match when={isImagePath(path())}>
              <ImagePreview group={props.groupId} />
            </Match>
            <Match when={activeDocument(props.groupId)}>
              <Loading fallback={null} on={state.mode}>
                <Show when={state.mode === 'read'} fallback={<EditorPane group={props.groupId} />}>
                  <ReadingView group={props.groupId} />
                </Show>
              </Loading>
            </Match>
          </Switch>
        </Show>
      </div>
    </section>
  )
}

const PaneControls: Component<{ groupId: string }> = (props) => {
  const isSolePane = () => (state.session?.workspace.groups.length ?? 1) <= 1
  return (
    <fieldset class='opal-pane-controls'>
      <legend class='sr-only'>Pane layout</legend>
      <button
        type='button'
        class='opal-pane-control'
        aria-label='Split pane horizontally'
        title='Split pane horizontally'
        onClick={() => {
          const id = splitPane(props.groupId, 'horizontal')
          if (id) focusPaneActiveTab(id)
        }}
      >
        <SquareSplitHorizontal size={15} aria-hidden='true' />
      </button>
      <button
        type='button'
        class='opal-pane-control'
        aria-label='Split pane vertically'
        title='Split pane vertically'
        onClick={() => {
          const id = splitPane(props.groupId, 'vertical')
          if (id) focusPaneActiveTab(id)
        }}
      >
        <SquareSplitVertical size={15} aria-hidden='true' />
      </button>
      <button
        type='button'
        class='opal-pane-control'
        aria-label='Close pane'
        title='Close pane'
        disabled={isSolePane()}
        onClick={() => {
          if (closePane(props.groupId)) focusPaneActiveTab(state.activePaneId)
        }}
      >
        <X size={15} aria-hidden='true' />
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
    <nav class='opal-pane-switcher' aria-label='Switch pane'>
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
              type='button'
              class={['opal-pane-switch', { active: active() }]}
              aria-pressed={active() ? 'true' : 'false'}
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
  <div class='opal-empty'>
    <div>
      <h2>No file open</h2>
      <p>
        Pick a file on the left, or press <kbd>Ctrl/⌘</kbd> + <kbd>O</kbd>.
      </p>
    </div>
  </div>
)
