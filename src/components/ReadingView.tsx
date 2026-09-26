import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  onCleanup,
  onMount,
  untrack,
} from 'solid-js'
import {
  DATAVIEW_FENCE_RE,
  decorateRenderedTasks,
  type RenderedNote,
  type RenderNoteSource,
  renderNoteHtml,
  renderToc,
  runMarkdownPostProcessors,
} from '../markdown'
import { type ScrollToLineDetail, scrollTargetsPane } from '../paneGeometry'
import {
  activeDocument,
  activePath,
  getMetadata,
  openFileAtHeading,
  setOverlay,
  state,
  vaultTree,
} from '../store'
import { attachTaskStatusMenu, hideTaskStatusMenu } from '../taskStatusMenu'
import './ReadingView.css'

interface RenderSource extends RenderNoteSource {
  version: number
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

// Task boxes are status-palette anchors; prevent a native checkbox toggle if a
// click bubbles here, but never cycle source state from the delegated handler.
function handleTaskCheckbox(target: HTMLElement, event: MouseEvent): boolean {
  const box = target.closest('input.task-list-item-checkbox')
  if (!(box instanceof HTMLInputElement)) return false
  event.preventDefault()
  return true
}

function handleInternalLink(target: HTMLElement, event: MouseEvent): boolean {
  const link = target.closest('a.internal-link')
  if (!(link instanceof HTMLElement)) return false
  event.preventDefault()
  const path = link.getAttribute('data-path')
  const fullTarget = link.getAttribute('data-target') ?? ''
  const hash = fullTarget.indexOf('#')
  const anchor = hash >= 0 ? fullTarget.slice(hash + 1).trim() || null : null
  if (path) void openFileAtHeading(path, anchor)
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
  requestAnimationFrame(() => {
    window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } }))
  })
}

// Full Obsidian-flavored markdown: wikilinks, callouts, tags, interactive tasks,
// math, footnotes, highlighted code, image embeds, and a frontmatter table.
export const ReadingView: Component<{ group?: string }> = (props) => {
  const group = () => props.group ?? state.activePaneId
  let scroller: HTMLDivElement | undefined
  let markdownEl: HTMLDivElement | undefined
  // Object URLs currently live in the DOM (or pending from in-flight renders).
  let created: string[] = []
  let lastPath: string | null = null

  const hasDataview = createMemo(() =>
    DATAVIEW_FENCE_RE.test(activeDocument(group())?.content ?? ''),
  )

  // Re-render for tree changes only once discovery settles (and after later file
  // operations). Mid-scan snapshots would re-run markdown, KaTeX, and highlighting
  // for every discovery batch; links resolve against the settled tree instead.
  const settledTree = createMemo(() =>
    state.discovery.phase === 'scanning' ? untrack(vaultTree) : vaultTree(),
  )

  const source = (): RenderSource => ({
    content: activeDocument(group())?.content ?? '',
    path: activePath(group()) ?? '',
    tree: settledTree(),
    version: hasDataview() ? state.indexVersion : 0,
  })

  const renderNote = async (src: RenderSource): Promise<RenderedNote> => {
    const metadata = getMetadata()
    const needsPages = DATAVIEW_FENCE_RE.test(src.content)
    const pages = needsPages && metadata ? metadata.pages().catch(() => []) : []
    const result = await renderNoteHtml(src, pages)
    created.push(...result.blobs)
    return result
  }

  const [rendered] = createResource(source, renderNote)

  // Apply the rendered HTML imperatively so we can run post-processors after
  // innerHTML, manage blob lifetimes, and reset scroll only on a real file change.
  createEffect(() => {
    const result = rendered()
    const el = markdownEl
    if (!el || !result) return
    hideTaskStatusMenu()
    el.innerHTML = result.html
    decorateRenderedTasks(el, result.path, result.content, {
      interactive: true,
      onTaskBox: (box, item) => {
        attachTaskStatusMenu(box, { path: result.path, line: item.line, status: item.status })
      },
    })
    runMarkdownPostProcessors(el, result.path)
    renderToc(el)
    // New DOM is live: revoke every previously-created URL it doesn't use.
    for (const url of created) {
      if (!result.blobs.includes(url)) URL.revokeObjectURL(url)
    }
    created = result.blobs.slice()
    if (result.path !== lastPath) {
      if (scroller) scroller.scrollTop = 0
      lastPath = result.path
    }
  })

  const onClick = (event: MouseEvent): void => {
    const target = event.target
    if (!(target instanceof HTMLElement)) return
    if (handleTaskCheckbox(target, event)) return
    if (handleInternalLink(target, event)) return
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

  onMount(() => {
    markdownEl?.addEventListener('click', onClick)
    window.addEventListener('opal:scroll-to-line', onScrollToLine)
  })

  onCleanup(() => {
    hideTaskStatusMenu()
    markdownEl?.removeEventListener('click', onClick)
    window.removeEventListener('opal:scroll-to-line', onScrollToLine)
    for (const url of created) URL.revokeObjectURL(url)
    created = []
  })

  return (
    <div class="reading" ref={scroller}>
      {/* innerHTML is set imperatively after DOMPurify sanitization. */}
      <div class="markdown" ref={markdownEl} />
    </div>
  )
}
