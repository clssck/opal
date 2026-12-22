import { frontmatterTags, parseFrontmatter } from '@opal/core/metadata'
import { localDay } from '@opal/core/planner/model'
import type { TaskItem } from '@opal/core/tasks'
import type { DataviewPages } from '../dataview'
import { DataviewEmbeds } from '../dataview/embeds'
import type { TaskMarker } from '../dataview/render'
import { getMarkdownPostProcessors } from '../plugins/api'
import { getAdapter } from '../store'
import { resolveIndexForTree } from '../tree'
import type { TFolder } from '../types'
import { highlightCodeBlock } from './codeBlock'
import { loadEmbeddedImages } from './embeds'
import { type NoteTaskOptions, NoteTasks } from './noteTasks'
import { type DataviewMarker, renderNoteDocument, sanitizeToFragment } from './renderer'
import { TASK_CHIP_FIELDS, taskChip } from './taskChips'
import { isYamlPath } from './util'

export interface RenderNoteSource {
  content: string
  path: string
  tree: TFolder | null
  diagrams?: boolean
  dataview?: boolean
  /** Omit the planner for literal query fences; false also limits note boxes to standard markers. */
  tasks?: NoteTaskOptions | false
  /** Optional reactive marker for callers that need to invalidate a cached render. */
  version?: number
  /** Reading-view renders abort image work when a newer source supersedes them. */
  signal?: AbortSignal
}

export interface RenderedNote {
  /** Sanitized nodes. Mounting moves them, so each render is mounted once. */
  fragment: DocumentFragment
  /** Object URLs in the rendered note, owned by the caller until superseded. */
  blobs: string[]
  path: string
  content: string
  noteTasks?: NoteTasks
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

// Frontmatter `tags:` rendered as clickable pills at the top of the note,
// mirroring Obsidian's Properties header. Same markup as inline tags.
function frontmatterTagPills(tags: string[]): HTMLDivElement {
  const row = document.createElement('div')
  row.className = 'frontmatter-tags'
  for (const tag of tags) {
    const pill = document.createElement('span')
    pill.className = 'tag'
    pill.dataset.tag = tag
    pill.textContent = `#${tag}`
    row.append(pill)
  }
  return row
}

// Keep the sanitizer's nodes intact through embed hydration and mounting.
// ReadingView and PDF export decorate tasks differently after mounting.
export async function renderNoteFragment(
  source: RenderNoteSource,
  pages: DataviewPages = [],
  markDataview?: DataviewMarker,
  markTask?: TaskMarker,
): Promise<RenderedNote> {
  // YAML files are standalone code documents, not Markdown notes: render before
  // frontmatter stripping or embed/dataview/page processing can reinterpret them.
  if (isYamlPath(source.path)) {
    return {
      fragment: sanitizeToFragment(highlightCodeBlock(source.content, 'yaml')),
      blobs: [],
      path: source.path,
      content: source.content,
    }
  }

  const { data, body, lineOffset } = parseFrontmatter(source.content)
  const noteTasks = new NoteTasks(source.path, source.content, source.tasks, data ?? {})
  const resolve = resolveIndexForTree(source.tree)
  const adapter = source.dataview === false ? null : getAdapter()
  const embeds =
    source.dataview === false
      ? undefined
      : new DataviewEmbeds(adapter, resolve, source.path, source.signal)
  const { images, blobs } = await loadEmbeddedImages(body, resolve, source.path, source.signal)
  try {
    const fragment = await renderNoteDocument(
      body,
      { resolve, fromPath: source.path, images, lineOffset, markEmbed: embeds?.mark },
      source.diagrams,
      source.dataview === false ? undefined : pages,
      markDataview,
      markTask,
      noteTasks,
    )
    const tags = frontmatterTags(data)
    if (tags.length) fragment.prepend(frontmatterTagPills(tags))
    if (embeds?.pending) {
      await embeds.mount(fragment, () => adapter === getAdapter())
      blobs.push(...embeds.blobs)
    }
    return { fragment, blobs, path: source.path, content: source.content, noteTasks }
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

// Move the task's own inline content into a .task-text span so completion
// strike-through never bleeds into nested sub-tasks.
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
  box.after(textSpan)
  return textSpan
}

// Append styled date/priority chips after the task's text span; no-op when the
// task carries no metadata.
function appendTaskMeta(textSpan: HTMLSpanElement, item: TaskItem): void {
  let meta: HTMLSpanElement | undefined
  const doc = textSpan.ownerDocument
  for (const key of TASK_CHIP_FIELDS) {
    const value = item[key]
    if (!value || value === 'none') continue
    meta ??= doc.createElement('span')
    meta.append(taskChip(doc, key, value))
  }
  if (!meta) return
  meta.className = 'task-meta'
  textSpan.after(meta)
}

// Only parser-authenticated checkbox markup can gain menu behavior or date chips.
export function decorateRenderedTasks(
  root: HTMLElement,
  noteTasks: NoteTasks | undefined,
  options: DecorateRenderedTasksOptions = {},
): void {
  if (!noteTasks?.items.size) return
  const today = options.today ?? localDay()
  const interactive = options.interactive ?? options.onTaskBox !== undefined
  root.querySelectorAll<HTMLElement>('li.task-list-item[data-opal-box]').forEach((li) => {
    const line = Number(li.dataset.line)
    if (li.dataset.opalBox !== noteTasks.markBox(line)) return
    li.removeAttribute('data-opal-box')
    const item = noteTasks.items.get(line)
    if (!item) return
    const box = li.querySelector<HTMLInputElement>(
      ':scope > input.task-list-item-checkbox, :scope > p > input.task-list-item-checkbox',
    )
    if (!box) return
    box.setAttribute('data-task-line', String(item.line))
    box.setAttribute('data-task-status', item.status)
    if (item.marker && !/^[ xX/-]$/.test(item.marker)) box.dataset.taskMarker = item.marker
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
