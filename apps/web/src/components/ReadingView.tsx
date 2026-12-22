import {
  type CalendarState,
  captureCalendarState,
  mountCalendars,
} from '@opal/core/dataview/calendar'
import { DataviewTable, focusedDataviewHeader } from '@opal/core/dataview/table'
import { isCanvasPath } from '@opal/core/modules'
import {
  type Component,
  createDeferred,
  createEffect,
  createMemo,
  onCleanup,
  onSettled,
  untrack,
} from 'solid-js'
import { DataviewTaskControls, isDataviewTaskControl } from '../dataview/taskControls'
import {
  DATAVIEW_FENCE_RE,
  decorateRenderedTasks,
  hasInlineDataviewCandidate,
  type RenderedNote,
  renderNoteFragment,
  renderToc,
  runMarkdownPostProcessors,
} from '../markdown'
import { isYamlPath } from '../markdown/util'
import { type ScrollToLineDetail, scrollTargetsPane } from '../paneGeometry'
import {
  activeDocument,
  activePath,
  getMetadata,
  getTaskPlanner,
  openFileAtHeading,
  plannerSettings,
  setOverlay,
  state,
  vaultTree,
} from '../store'
import { attachTaskStatusMenu, hideTaskStatusMenu, taskStatusMenuTarget } from '../taskStatusMenu'
import '../dataview/table.css'
import '../markdown/taskChips.css'
import './ReadingView.css'

interface PendingRender {
  result: RenderedNote
  paneScope: string
  queries: Map<string, string>
  tasks: DataviewTaskControls | undefined
  toc: boolean
  editable: boolean
  keepBlobs: () => void
}

function revokeBlobs(blobs: readonly string[]): void {
  for (const url of blobs) URL.revokeObjectURL(url)
}

// Block at or just before a source line, for outline scroll-sync.
function nearestLineElement(root: HTMLElement, line: number): HTMLElement | null {
  let best: HTMLElement | null = null
  let bestLine = -1
  for (const el of root.querySelectorAll<HTMLElement>('[data-line]')) {
    const value = Number(el.getAttribute('data-line'))
    if (Number.isNaN(value) || value > line || value <= bestLine) continue
    bestLine = value
    best = el
  }
  return best
}

// Only the status control may change an ordinary note checkbox; prevent a
// native toggle if a click bubbles here (including raw HTML lookalikes).
function handleTaskCheckbox(target: HTMLElement, event: MouseEvent): boolean {
  const box = target.closest('input.task-list-item-checkbox')
  if (!(box instanceof HTMLInputElement)) return false
  if (!isDataviewTaskControl(box)) event.preventDefault()
  return true
}

function handleInternalLink(target: HTMLElement, event: MouseEvent, groupId: string): boolean {
  const link = target.closest('a.internal-link')
  if (!(link instanceof HTMLElement)) return false
  event.preventDefault()
  const path = link.getAttribute('data-path')
  const fullTarget = link.getAttribute('data-target') ?? ''
  const hash = fullTarget.indexOf('#')
  const anchor = hash >= 0 ? fullTarget.slice(hash + 1).trim() || null : null
  if (path) void openFileAtHeading(path, anchor, groupId)
  return true
}

function handleTocLink(
  target: HTMLElement,
  event: MouseEvent,
  markdownEl: HTMLElement | undefined,
): boolean {
  const tocLink = target.closest('.toc-link')
  if (!(tocLink instanceof HTMLElement)) return false
  event.preventDefault()
  const id = tocLink.getAttribute('data-toc-target')
  const heading = id && markdownEl ? markdownEl.querySelector(`[data-toc-id="${id}"]`) : null
  if (heading instanceof HTMLElement) {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    heading.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' })
  }
  return true
}

function handleCalloutToggle(target: HTMLElement): boolean {
  const calloutTitle = target.closest('.callout.is-collapsible > .callout-title')
  if (!(calloutTitle instanceof HTMLElement)) return false
  calloutTitle.parentElement?.classList.toggle('is-collapsed')
  return true
}

// Clicking a tag opens search for it (graceful: search may or may not listen).
function handleTagClick(target: HTMLElement): void {
  const tag = target.closest('.tag[data-tag]')
  if (!(tag instanceof HTMLElement)) return
  const name = tag.getAttribute('data-tag')
  if (!name) return
  setOverlay('search', true)
  window.requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } }))
  })
}

// Full Obsidian-flavored markdown: wikilinks, callouts, tags, interactive tasks,
// math, footnotes, highlighted code, image embeds, and a frontmatter table.
export const ReadingView: Component<{ group?: string }> = (props) => {
  const group = () => props.group ?? state.activePaneId
  let scroller: HTMLDivElement | undefined
  let markdownEl: HTMLDivElement | undefined
  let displayedBlobs: readonly string[] = []
  let disposeQueries: (() => void) | undefined
  let lastPath: string | null = null
  let lastPaneScope: string | null = null
  let tables = new Map<string, DataviewTable>()
  let displayedQueries = new Map<string, HTMLElement>()
  const queryKeys = new WeakMap<Element, string>()

  // Re-render for tree changes only once discovery settles (and after later file
  // operations). Mid-scan snapshots would re-run markdown, KaTeX, and highlighting
  // for every discovery batch; links resolve against the settled tree instead.
  const settledTree = createMemo(() =>
    state.discovery.phase === 'scanning' ? untrack(vaultTree) : vaultTree(),
  )

  // Index refreshes are handled inside mounted queries, not by re-rendering the note.
  const taskPlanner = createMemo(() => (state.settings.modules.tasks ? getTaskPlanner() : null))
  const taskStatuses = createMemo(() =>
    state.settings.modules.tasks ? plannerSettings().statuses : undefined,
  )

  // Rendering can load embeds and Dataview pages; don't hold workspace updates
  // while those reads are in flight. Keep displaying the last applied note.
  const rendered = createDeferred<PendingRender | null>(
    () => {
      const groupId = group()
      const paneScope = `${state.session?.vaultId ?? ''}\n${groupId}`
      const path = activePath(groupId) ?? ''
      if (isCanvasPath(path)) return null
      const content = activeDocument(groupId)?.content ?? ''
      const { dataview, diagrams, toc } = state.settings.modules
      const statuses = taskStatuses()
      const hasDataview =
        dataview &&
        !isYamlPath(path) &&
        (DATAVIEW_FENCE_RE.test(content) || hasInlineDataviewCandidate(content))
      const editable = !state.editorMutationFrozen
      const tasks = hasDataview ? new DataviewTaskControls(!editable) : undefined
      const controller = new AbortController()
      // Pages are only read once the index is ready, so index changes while it
      // starts or has failed cannot alter this render; they would only redraw
      // the same unavailable notice. Becoming ready re-renders via this read.
      const indexReady = hasDataview && state.metadataHealth.status === 'ready'
      const source = {
        dataview: hasDataview,
        diagrams,
        content,
        path,
        tasks: statuses ? { planner: taskPlanner(), statuses } : (false as const),
        tree: settledTree(),
        version: indexReady ? state.indexVersion : 0,
        signal: controller.signal,
      }
      const metadata = indexReady ? untrack(getMetadata) : null
      let pending: RenderedNote | undefined
      let disposed = false

      onCleanup(() => {
        disposed = true
        controller.abort(new DOMException('Reading view render superseded', 'AbortError'))
        if (pending) revokeBlobs(pending.blobs)
      })

      // Only the renderer can mint a marker accepted for this render. Raw HTML
      // in a note can use the same result classes but must not gain controls.
      const queries = new Map<string, string>()
      const markQuery = (dql: string, line: string | null) => {
        const marker = crypto.randomUUID()
        queries.set(marker, `${line}\n${dql}`)
        return marker
      }
      return renderNoteFragment(
        source,
        (mode) => (disposed ? undefined : metadata?.pages(mode)),
        hasDataview ? markQuery : undefined,
        tasks?.mark,
      ).then((result) => {
        if (disposed) {
          revokeBlobs(result.blobs)
          return null
        }
        pending = result
        return {
          result,
          paneScope,
          queries,
          tasks,
          toc,
          editable,
          keepBlobs: () => {
            pending = undefined
          },
        }
      })
    },
    { loadingValue: null },
  )

  // Mount before running post-processors, managing blob lifetimes and
  // resetting scroll only on a real file change.
  createEffect(rendered, (render) => {
    const el = markdownEl
    if (!el || !render) {
      disposeQueries?.()
      disposeQueries = undefined
      return
    }
    const { result, paneScope, queries, tasks, toc, editable, keepBlobs } = render
    const sameNote = result.path === lastPath && paneScope === lastPaneScope
    const previous = tables
    tables = new Map()
    const focused = sameNote ? focusedDataviewHeader(el) : undefined
    const focusedQuery = focused?.closest('.dv-result')
    const focusedKey = focusedQuery ? queryKeys.get(focusedQuery) : undefined
    const calendars = new Map<string, CalendarState>()
    if (sameNote) {
      for (const [key, query] of displayedQueries) {
        const previousCalendar = captureCalendarState(query)
        if (previousCalendar) calendars.set(key, previousCalendar)
      }
    }
    displayedQueries = new Map()
    const canWriteNote = () => {
      const groupId = group()
      return (
        !state.editorMutationFrozen &&
        `${state.session?.vaultId ?? ''}\n${groupId}` === paneScope &&
        activePath(groupId) === result.path &&
        activeDocument(groupId)?.content === result.content
      )
    }
    const taskOptions = result.noteTasks?.options
    const canWriteNoteTask = () =>
      canWriteNote() &&
      (taskOptions
        ? state.settings.modules.tasks && getTaskPlanner() === taskOptions.planner
        : !state.settings.modules.tasks)
    hideTaskStatusMenu()
    disposeQueries?.()
    el.replaceChildren(result.fragment)
    if (queries.size) {
      for (const query of el.querySelectorAll<HTMLElement>('.dv-result[data-dv-mount]')) {
        const key = queries.get(query.dataset.dvMount!)
        if (key === undefined) continue
        query.removeAttribute('data-dv-mount')
        displayedQueries.set(key, query)
        tasks?.mount(query, () => state.settings.modules.dataview && canWriteNote(), group())
        mountCalendars(query, calendars.get(key))
        const table = query.querySelector<HTMLTableElement>(
          ':scope > .dv-table-scroll > table.dv-table',
        )
        const previousSort = sameNote ? previous.get(key) : undefined
        if (!table) {
          if (previousSort) tables.set(key, previousSort)
          continue
        }
        const sort = previousSort ?? new DataviewTable()
        tables.set(key, sort)
        queryKeys.set(query, key)
        const button = sort.attach(table, key === focusedKey ? focused?.cellIndex : undefined)
        button?.focus({ preventScroll: true })
      }
    }
    // Keep these URLs until the displayed DOM is replaced or unmounted.
    keepBlobs()
    revokeBlobs(displayedBlobs)
    displayedBlobs = result.blobs
    decorateRenderedTasks(el, result.noteTasks, {
      interactive: editable,
      onTaskBox: (box, item) => {
        attachTaskStatusMenu(box, () =>
          canWriteNoteTask()
            ? taskStatusMenuTarget(result.path, item.line, item.status, item.source, item.marker)
            : null,
        )
      },
    })
    runMarkdownPostProcessors(el, result.path)
    if (toc) renderToc(el)
    disposeQueries = result.noteTasks?.mountQueries(el, false, canWriteNoteTask)
    if (result.path !== lastPath) {
      if (scroller) scroller.scrollTop = 0
      lastPath = result.path
    }
    lastPaneScope = paneScope
  })

  const onClick = (event: MouseEvent): void => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (handleTaskCheckbox(target, event)) return
    if (handleInternalLink(target, event, group())) return
    if (handleTocLink(target, event, markdownEl)) return
    if (handleCalloutToggle(target)) return
    handleTagClick(target)
  }

  const onScrollToLine = (event: Event): void => {
    // CustomEvent detail carries a 0-based source line; the global event map isn't augmented here.
    const custom = event as CustomEvent<ScrollToLineDetail>
    const detail = custom.detail
    const el = markdownEl
    if (!el || !detail || typeof detail.line !== 'number') return
    if (!scrollTargetsPane(detail, group(), activePath(group()))) return
    const targetEl = nearestLineElement(el, detail.line)
    if (!targetEl) return
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    targetEl.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' })
  }

  onSettled(() => {
    markdownEl?.addEventListener('click', onClick)
    window.addEventListener('opal:scroll-to-line', onScrollToLine)
    return () => {
      hideTaskStatusMenu()
      disposeQueries?.()
      markdownEl?.removeEventListener('click', onClick)
      window.removeEventListener('opal:scroll-to-line', onScrollToLine)
      revokeBlobs(displayedBlobs)
    }
  })

  return (
    <div
      class='reading'
      ref={(el) => {
        scroller = el
      }}
    >
      {/* innerHTML is set imperatively after DOMPurify sanitization. */}
      <div
        class='markdown'
        ref={(el) => {
          markdownEl = el
        }}
      />
    </div>
  )
}
