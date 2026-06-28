import DOMPurify from 'dompurify'
import {
  type Component,
  createEffect,
  createMemo,
  createResource,
  onCleanup,
  onMount,
} from 'solid-js'
import { type DvPage, renderError, runQuery } from '../dataview'
import { escapeHtml, loadEmbeddedImages, parseTasks, renderDocument } from '../markdown'
import { frontmatterTags, parseFrontmatter } from '../metadata/parse'
import type { TaskItem, TaskPriority } from '../metadata/types'
import { getMarkdownPostProcessors } from '../plugins/api'
import { getMetadata, openFileAtHeading, setOverlay, state } from '../store'
import { attachTaskStatusMenu, hideTaskStatusMenu } from '../taskStatusMenu'
import { resolveIndexForTree } from '../tree'
import type { TFolder } from '../types'
import './ReadingView.css'

interface RenderSource {
  content: string
  path: string
  tree: TFolder | null
  version: number
}

interface RenderResult {
  html: string
  /** Object URLs embedded in `html`, owned by the component until superseded. */
  blobs: string[]
  path: string
  content: string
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

// Catppuccin-styled chips for the Obsidian-Tasks priority emoji.
const PRIORITY_ICON: Record<TaskPriority, string> = {
  highest: '🔺',
  high: '⏫',
  medium: '🔼',
  low: '🔽',
  lowest: '⏬',
  none: '',
}

// The raw emoji-metadata runs to remove from a task's rendered text (chips
// replace them): dated emoji, the recurring rule, and the priority markers.
const TASK_EMOJI = /[📅✅⏳🛫➕]\s*\d{4}-\d{2}-\d{2}|🔁\s*[^📅✅⏳🛫➕🔺⏫🔼🔽⏬\n]*|[🔺⏫🔼🔽⏬]/gu

interface ChipSpec {
  cls: string
  icon: string
  label: string
}

function taskChips(item: TaskItem): ChipSpec[] {
  const chips: ChipSpec[] = []
  if (item.priority !== 'none') {
    chips.push({
      cls: `task-chip-prio task-chip-prio-${item.priority}`,
      icon: PRIORITY_ICON[item.priority],
      label: '',
    })
  }
  if (item.due) chips.push({ cls: 'task-chip-due', icon: '📅', label: item.due })
  if (item.scheduled) chips.push({ cls: 'task-chip-scheduled', icon: '⏳', label: item.scheduled })
  if (item.start) chips.push({ cls: 'task-chip-start', icon: '🛫', label: item.start })
  if (item.recurring) chips.push({ cls: 'task-chip-recur', icon: '🔁', label: item.recurring })
  if (item.created) chips.push({ cls: 'task-chip-created', icon: '➕', label: item.created })
  if (item.done) chips.push({ cls: 'task-chip-done', icon: '✅', label: item.done })
  return chips
}

// Move the task's own inline content into a .task-text span (so completion
// strike-through never bleeds into nested sub-tasks) and strip raw emoji metadata.
function buildTaskText(li: Element, box: Element): HTMLSpanElement {
  const textSpan = document.createElement('span')
  textSpan.className = 'task-text'
  for (const child of [...li.childNodes]) {
    if (child === box) continue
    if (child instanceof Element && (child.tagName === 'UL' || child.tagName === 'OL')) continue
    textSpan.appendChild(child)
  }
  const walker = document.createTreeWalker(textSpan, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const value = node.nodeValue ?? ''
    const cleaned = value.replace(TASK_EMOJI, '').replace(/[ \t]{2,}/g, ' ')
    if (cleaned !== value) node.nodeValue = cleaned
  }
  box.after(textSpan)
  return textSpan
}

// Append styled date/priority chips after the task's text span; no-op when the
// task carries no metadata.
function appendTaskMeta(textSpan: HTMLSpanElement, item: TaskItem): void {
  const chips = taskChips(item)
  if (chips.length === 0) return
  const meta = document.createElement('span')
  meta.className = 'task-meta'
  for (const spec of chips) {
    const chip = document.createElement('span')
    chip.className = `task-chip ${spec.cls}`
    const icon = document.createElement('span')
    icon.className = 'task-chip-icon'
    icon.textContent = spec.icon
    chip.appendChild(icon)
    if (spec.label) {
      const label = document.createElement('span')
      label.className = 'task-chip-label'
      label.textContent = spec.label
      chip.appendChild(label)
    }
    meta.appendChild(chip)
  }
  textSpan.after(meta)
}

// Decorate each rendered task <li>: stamp its source line on the checkbox, wrap
// the task's own inline content in a .task-text span (so completion strike-through
// never bleeds into nested sub-tasks), strip the raw emoji metadata, and append
// styled date/priority chips. Aligned to parseTasks order (== checkbox order).
function decorateTasks(root: HTMLElement, path: string, content: string): void {
  const items = parseTasks(path, content)
  let taskIndex = 0
  root.querySelectorAll('li.task-list-item').forEach((li) => {
    if (li.closest('.dv-tasklist')) return
    const item = items[taskIndex++]
    if (!item) return
    const box = li.querySelector<HTMLElement>('input.task-list-item-checkbox')
    if (!box) return
    box.setAttribute('data-task-line', String(item.line))
    box.setAttribute('data-task-status', item.status)
    if (box instanceof HTMLInputElement) {
      box.checked = item.status === 'done'
      box.disabled = false
      box.removeAttribute('disabled')
      box.setAttribute('aria-label', `Set task status: ${item.text}`)
    }
    attachTaskStatusMenu(box, { path, line: item.line, status: item.status })
    li.setAttribute('data-task-status', item.status)
    const today = new Date().toLocaleDateString('en-CA')
    const overdue =
      (item.status === 'todo' || item.status === 'doing') &&
      item.due !== undefined &&
      item.due < today
    li.classList.toggle('is-overdue', overdue)

    const textSpan = buildTaskText(li, box)
    appendTaskMeta(textSpan, item)
  })
}

// Replace a ```toc fenced block with a clickable TOC built from the note's
// rendered headings; clicks are delegated to the view's onClick handler.
function renderToc(root: HTMLElement): void {
  const blocks = root.querySelectorAll('pre > code.language-toc')
  if (blocks.length === 0) return
  const headings: HTMLElement[] = []
  root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((h, i) => {
    h.dataset.tocId = `toc-${i}`
    headings.push(h)
  })
  const minLevel = headings.length > 0 ? Math.min(...headings.map((h) => Number(h.tagName[1]))) : 1
  for (const code of blocks) {
    const pre = code.parentElement
    if (!pre) continue
    const nav = document.createElement('nav')
    nav.className = 'toc'
    if (headings.length === 0) {
      nav.classList.add('toc-empty')
      nav.textContent = 'No headings in this note'
    } else {
      for (const h of headings) {
        const link = document.createElement('a')
        link.className = 'toc-link'
        link.setAttribute('data-toc-target', h.dataset.tocId ?? '')
        link.style.paddingLeft = `${(Number(h.tagName[1]) - minLevel) * 16}px`
        link.textContent = h.textContent ?? ''
        nav.appendChild(link)
      }
    }
    pre.replaceWith(nav)
  }
}

function renderDataviewBlocks(html: string, pages: readonly DvPage[]): string {
  if (!html.includes('language-dataview')) return html
  const template = document.createElement('template')
  template.innerHTML = html
  for (const code of template.content.querySelectorAll('pre > code.language-dataview')) {
    const pre = code.parentElement
    if (!pre) continue
    const result = runQuery(code.textContent ?? '', pages)
    const safe = DOMPurify.sanitize(result.ok ? result.html : renderError(result.error), {
      ADD_TAGS: ['eq', 'eqn'],
    })
    const container = document.createElement('div')
    container.innerHTML = safe
    const fragment = document.createDocumentFragment()
    while (container.firstChild) fragment.appendChild(container.firstChild)
    pre.replaceWith(fragment)
  }
  return template.innerHTML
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

// Frontmatter `tags:` rendered as clickable pills at the top of the note, mirroring
// Obsidian's Properties header. Same markup + click handler as inline tags.
function renderFrontmatterTags(tags: string[]): string {
  if (!tags.length) return ''
  const pills = tags
    .map((t) => `<span class="tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`)
    .join('')
  return `<div class="frontmatter-tags">${pills}</div>`
}

// Matches a ```dataview (or ~~~dataview) fenced block; gates the per-render
// whole-vault pages() fetch (only dataview queries need the page set) and the
// indexVersion dependency below.
const DATAVIEW_FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*dataview[ \t]*$/im

// Full Obsidian-flavored markdown: wikilinks, callouts, tags, interactive tasks,
// math, footnotes, highlighted code, image embeds, and a frontmatter table.
export const ReadingView: Component = () => {
  let scroller: HTMLDivElement | undefined
  let markdownEl: HTMLDivElement | undefined
  // Object URLs currently live in the DOM (or pending from in-flight renders).
  let created: string[] = []
  let lastPath: string | null = null

  const hasDataview = createMemo(() => DATAVIEW_FENCE_RE.test(state.doc?.content ?? ''))

  const source = (): RenderSource => ({
    content: state.doc?.content ?? '',
    path: state.activeFile ?? '',
    tree: state.tree,
    version: hasDataview() ? state.indexVersion : 0,
  })

  const renderNote = async (src: RenderSource): Promise<RenderResult> => {
    const { data, body, lineOffset } = parseFrontmatter(src.content)
    const resolve = resolveIndexForTree(src.tree)
    const metadata = getMetadata()
    const needsPages = DATAVIEW_FENCE_RE.test(src.content)
    const pagesPromise =
      needsPages && metadata ? metadata.pages().catch(() => []) : Promise.resolve([])
    const [{ images, blobs }, pages] = await Promise.all([
      loadEmbeddedImages(body, resolve, src.path),
      pagesPromise,
    ])
    created.push(...blobs)
    const html =
      renderFrontmatterTags(frontmatterTags(data)) +
      renderDataviewBlocks(
        renderDocument(body, { resolve, fromPath: src.path, images, lineOffset }),
        pages,
      )
    return { html, blobs, path: src.path, content: src.content }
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
    decorateTasks(el, result.path, result.content)
    for (const process of getMarkdownPostProcessors()) {
      try {
        process(el, { path: result.path })
      } catch {
        // A misbehaving plugin must not blank the reading view.
      }
    }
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
    const custom = event as CustomEvent<{ line: number }>
    const detail = custom.detail
    const el = markdownEl
    if (!el || !detail || typeof detail.line !== 'number') return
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
