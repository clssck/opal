import { frontmatterTags, parseFrontmatter } from '@opal/core/metadata'
import { parseTasks, type TaskItem, type TaskPriority } from '@opal/core/tasks'
import DOMPurify from 'dompurify'
import type { DataviewPages } from '../dataview'
import { DataviewEmbeds } from '../dataview/embeds'
import type { TaskMarker } from '../dataview/render'
import { getMarkdownPostProcessors } from '../plugins/api'
import { getAdapter } from '../store'
import { resolveIndexForTree } from '../tree'
import type { TFolder } from '../types'
import { highlightCodeBlock } from './codeBlock'
import { loadEmbeddedImages } from './embeds'
import { type DataviewMarker, renderNoteDocument } from './renderer'
import { escapeHtml, isYamlPath } from './util'

export interface RenderNoteSource {
  content: string
  path: string
  tree: TFolder | null
  diagrams?: boolean
  dataview?: boolean
  /** Optional reactive marker for callers that need to invalidate a cached render. */
  version?: number
}

export interface RenderedNote {
  html: string
  /** Object URLs embedded in `html`, owned by the caller until superseded. */
  blobs: string[]
  path: string
  content: string
}

export interface DecorateRenderedTasksOptions {
  /** Reading view only: enable checkbox focus/menu affordances. */
  interactive?: boolean
  /** Reading view only: attach status UI to a prepared task checkbox. */
  onTaskBox?: (box: HTMLInputElement, item: TaskItem) => void
  /** Stable tests/exports may provide a date; default is local today. */
  today?: string
}

// Cheap candidate check for ReadingView's reactive index dependency, including
// quoted/list fences. Only actual Markdown fence tokens can request pages.
export const DATAVIEW_FENCE_RE = /(`{3,}|~{3,})[ \t]*(?:opal-)?dataview[ \t]*$/im

export function hasInlineDataviewCandidate(content: string): boolean {
  return /`[ \t]*=/.test(content) || (content.includes('::') && /[([]/.test(content))
}

// Catppuccin-styled chips for the Obsidian-Tasks priority emoji. Export uses the
// same semantic classes but supplies its own non-themed color variables.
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

// Frontmatter `tags:` rendered as clickable pills at the top of the note,
// mirroring Obsidian's Properties header. Same markup as inline tags.
function renderFrontmatterTags(tags: string[]): string {
  if (!tags.length) return ''
  const pills = tags
    .map((t) => `<span class="tag" data-tag="${escapeHtml(t)}">#${escapeHtml(t)}</span>`)
    .join('')
  return `<div class="frontmatter-tags">${pills}</div>`
}

// Body/frontmatter -> sanitized HTML. Synchronous DOM postprocessing stays
// separate so ReadingView can wire interactive tasks while PDF export remains
// static/noisy-handler-free.
export async function renderNoteHtml(
  source: RenderNoteSource,
  pages: DataviewPages = [],
  markDataview?: DataviewMarker,
  markTask?: TaskMarker,
): Promise<RenderedNote> {
  // YAML files are standalone code documents, not Markdown notes: render before
  // frontmatter stripping or embed/dataview/page processing can reinterpret them.
  if (isYamlPath(source.path)) {
    return {
      html: DOMPurify.sanitize(highlightCodeBlock(source.content, 'yaml')),
      blobs: [],
      path: source.path,
      content: source.content,
    }
  }

  const { data, body, lineOffset } = parseFrontmatter(source.content)
  const resolve = resolveIndexForTree(source.tree)
  const adapter = source.dataview === false ? null : getAdapter()
  const embeds =
    source.dataview === false ? undefined : new DataviewEmbeds(adapter, resolve, source.path)
  const { images, blobs } = await loadEmbeddedImages(body, resolve, source.path)
  try {
    let html =
      renderFrontmatterTags(frontmatterTags(data)) +
      (await renderNoteDocument(
        body,
        { resolve, fromPath: source.path, images, lineOffset, markEmbed: embeds?.mark },
        source.diagrams,
        source.dataview === false ? undefined : pages,
        markDataview,
        markTask,
      ))
    if (embeds?.pending) {
      // Materialize the same inert HTML for Reading and PDF. Never scan HTML
      // for paths, and keep it outside the document until hydration finishes.
      const template = document.createElement('template')
      template.innerHTML = html
      await embeds.mount(template.content, () => adapter === getAdapter())
      html = template.innerHTML
      blobs.push(...embeds.blobs)
    }
    return { html, blobs, path: source.path, content: source.content }
  } catch (error) {
    embeds?.dispose()
    for (const url of blobs) URL.revokeObjectURL(url)
    throw error
  }
}

// Cross-realm-safe element check: the PDF export decorates nodes living in a
// separate iframe realm, where `node instanceof Element` from this realm is
// false. nodeType (a numeric constant) and tagName are realm-agnostic.
function isListElement(node: Node): boolean {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    ((node as Element).tagName === 'UL' || (node as Element).tagName === 'OL')
  )
}

// Move the task's own inline content into a .task-text span (so completion
// strike-through never bleeds into nested sub-tasks) and strip raw emoji metadata.
function buildTaskText(box: Element): HTMLSpanElement {
  const doc = box.ownerDocument
  const textSpan = doc.createElement('span')
  textSpan.className = 'task-text'
  // Loose list items wrap the checkbox in a paragraph. Moving that ancestor
  // inside the span would make box.after(span) insert a node into itself.
  for (const child of [...box.parentElement!.childNodes]) {
    if (child === box) continue
    if (isListElement(child)) continue
    textSpan.appendChild(child)
  }
  const walker = doc.createTreeWalker(textSpan, NodeFilter.SHOW_TEXT)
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
  const doc = textSpan.ownerDocument
  const meta = doc.createElement('span')
  meta.className = 'task-meta'
  for (const spec of chips) {
    const chip = doc.createElement('span')
    chip.className = `task-chip ${spec.cls}`
    const icon = doc.createElement('span')
    icon.className = 'task-chip-icon'
    icon.textContent = spec.icon
    chip.appendChild(icon)
    if (spec.label) {
      const label = doc.createElement('span')
      label.className = 'task-chip-label'
      label.textContent = spec.label
      chip.appendChild(label)
    }
    meta.appendChild(chip)
  }
  textSpan.after(meta)
}

// Decorate each rendered task <li>: stamp its source line/status, wrap the task's
// own inline content in a .task-text span, strip raw emoji metadata, and append
// styled date/priority chips. Static by default for export; ReadingView opts into
// interactive checkbox/menu behavior through options.
export function decorateRenderedTasks(
  root: HTMLElement,
  path: string,
  content: string,
  options: DecorateRenderedTasksOptions = {},
): void {
  const items = parseTasks(path, content)
  const today = options.today ?? new Date().toLocaleDateString('en-CA')
  const interactive = options.interactive === true || options.onTaskBox !== undefined
  let taskIndex = 0
  root.querySelectorAll('li.task-list-item').forEach((li) => {
    if (li.closest('.dv-tasklist')) return
    const item = items[taskIndex++]
    if (!item) return
    const box = li.querySelector<HTMLInputElement>('input.task-list-item-checkbox')
    if (!box) return
    box.setAttribute('data-task-line', String(item.line))
    box.setAttribute('data-task-status', item.status)
    box.toggleAttribute('checked', item.status === 'done')
    box.checked = item.status === 'done'
    box.disabled = !interactive
    if (interactive) {
      box.removeAttribute('disabled')
      box.setAttribute('aria-label', `Set task status: ${item.text}`)
      options.onTaskBox?.(box, item)
    } else {
      box.setAttribute('disabled', '')
      box.setAttribute('aria-label', item.text)
    }
    li.setAttribute('data-task-status', item.status)
    const overdue =
      (item.status === 'todo' || item.status === 'doing') &&
      item.due !== undefined &&
      item.due < today
    li.classList.toggle('is-overdue', overdue)

    const textSpan = buildTaskText(box)
    appendTaskMeta(textSpan, item)
  })
}

// Replace a ```toc fenced block with a clickable TOC built from the note's
// rendered headings. ReadingView handles clicks; PDF export rewrites resulting
// anchors into document-local hrefs later.
export function renderToc(root: HTMLElement): void {
  const blocks = root.querySelectorAll('pre > code.language-toc')
  if (blocks.length === 0) return
  const doc = root.ownerDocument
  const headings: HTMLElement[] = []
  root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6').forEach((h, i) => {
    h.dataset.tocId = `toc-${i}`
    headings.push(h)
  })
  const minLevel = headings.length > 0 ? Math.min(...headings.map((h) => Number(h.tagName[1]))) : 1
  for (const code of blocks) {
    const pre = code.parentElement
    if (!pre) continue
    const nav = doc.createElement('nav')
    nav.className = 'toc'
    if (headings.length === 0) {
      nav.classList.add('toc-empty')
      nav.textContent = 'No headings in this note'
    } else {
      for (const h of headings) {
        const link = doc.createElement('a')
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

export function runMarkdownPostProcessors(root: HTMLElement, path: string): void {
  for (const process of getMarkdownPostProcessors()) {
    try {
      process(root, { path })
    } catch {
      // A misbehaving plugin must not blank the reading view or export document.
    }
  }
}
