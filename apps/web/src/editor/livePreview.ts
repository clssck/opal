import './livePreview.css'
import '../dataview/table.css'
import '../markdown/taskChips.css'
import { syntaxTree } from '@codemirror/language'
import {
  EditorState,
  type Extension,
  type Line,
  type Range,
  StateEffect,
  StateField,
  type Text,
} from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import type { DvPage } from '@opal/core/dataview'
import { captureCalendarState, mountCalendars } from '@opal/core/dataview/calendar'
import { DataviewTable, focusedDataviewHeader } from '@opal/core/dataview/table'
import {
  frontmatterTags,
  type InlineFieldRange,
  inlineFieldRanges,
  parseFrontmatter,
} from '@opal/core/metadata'
import type { TaskPlanner } from '@opal/core/planner'
import { localDay, statusFor } from '@opal/core/planner/model'
import { cellOffset } from '@opal/core/tables'
import { parseTaskLine, statusToChar, taskFields, type TaskStatus } from '@opal/core/tasks'
import katex from 'katex'
import {
  DATAVIEW_INFO_RE,
  inlineExpression,
  queryPageMode,
  renderInlineExpression,
  renderInlineField,
  renderQuery,
} from '../dataview'
import { DataviewEmbeds } from '../dataview/embeds'
import type { EmbedMarker } from '../dataview/render'
import { DataviewTaskControls } from '../dataview/taskControls'
import {
  hasInlineDataviewCandidate,
  renderDocument,
  sanitizeToFragment,
  stripComments,
} from '../markdown'
import { mountTaskQuery, TASKS_INFO_RE } from '../markdown/noteTasks'
import { isTaskChipKey, taskChip, type TaskChipKey } from '../markdown/taskChips'
import { extensionOf, IMAGE_MIME_TYPES, isImagePath } from '../markdown/util'
import type { MetadataClient } from '../metadata'
import { markdownLabel, markdownLinkPattern, resolveMarkdownNote } from '../metadata/markdownLink'
import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import {
  activePath,
  getAdapter,
  getMetadata,
  getTaskPlanner,
  openFileAtHeading,
  plannerSettings,
  setOverlay,
  state,
  vaultTree,
} from '../store'
import { attachTaskStatusMenu, taskStatusMenuTarget } from '../taskStatusMenu'
import { resolveIndexForTree } from '../tree'
import {
  type BlockMathRange,
  collectBlockMathRanges as collectBlockMathRangesFromDoc,
  type TextRange,
} from './blockMath'
import { docText } from './docText'
import { type CommentLine, revealedCommentLines } from './livePreviewComments'
import {
  dataviewConfigurationChanged,
  diagramsConfigurationChanged,
  tasksConfigurationChanged,
  vaultTreeChanged,
} from './setup'

type SyntaxNodeRef = Parameters<Parameters<ReturnType<typeof syntaxTree>['iterate']>[0]['enter']>[0]

export interface LivePreviewOwner {
  groupId: string
  path: string
  vaultId?: string | null
}

export type LivePreviewOwnerResolver = () => LivePreviewOwner | null

// Obsidian-style Live Preview. A ViewPlugin walks the Lezer markdown tree (plus
// a regex pass for the constructs CommonMark does not parse: [[wikilinks]],
// ==highlights==, and ~~strikethrough~~) over the VISIBLE ranges only, emitting
// decorations that hide formatting marks and style the rendered content. A line
// touched by any selection range is "active": its marks are revealed (raw) so it
// stays editable, while styling marks still apply. Decorations rebuild only on
// document / viewport / selection changes, so typing stays smooth.

// A note link shows its label on non-active lines and reveals source when edited.
class NoteLinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly target: string,
    readonly owner: LivePreviewOwner,
    readonly resolved: string | null,
  ) {
    super()
  }
  eq(other: NoteLinkWidget): boolean {
    return (
      other.label === this.label &&
      other.target === this.target &&
      other.resolved === this.resolved &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId
    )
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    const resolved = this.resolved
    span.className = resolved ? 'cm-lp-wikilink' : 'cm-lp-wikilink is-unresolved'
    span.textContent = this.label
    if (resolved) {
      span.onclick = (e) => {
        e.preventDefault()
        const hash = this.target.indexOf('#')
        void openFileAtHeading(
          resolved,
          hash >= 0 ? this.target.slice(hash + 1).trim() || null : null,
          this.owner.groupId,
        )
      }
    }
    return span
  }
}
// Resolved vault path -> a shared load promise, so concurrent widgets for the same
// image reuse one object URL (no duplicate blobs). Session-cached, never re-fetched.
const imageBlobs = new Map<string, Promise<string | null>>()

// Resolve an embed target to a vault path exactly like the reading view
// (relative + shortest-path), so live images and reading-mode images match.
function resolveImageTarget(target: string, fromPath: string): string | null {
  const tree = vaultTree()
  if (!tree) return null
  const clean = target.split('|')[0].split('#')[0].trim()
  if (!isImagePath(clean)) return null
  return resolveLink(clean, resolveIndexForTree(tree), fromPath)
}

// Resolve a wikilink target to a vault path exactly like the reading view, so a
// clicked live-preview link navigates to the same note a reading-mode link would.
function resolveWikilinkTarget(target: string, fromPath: string): string | null {
  const tree = vaultTree()
  if (!tree) return null
  return resolveLink(target, resolveIndexForTree(tree), fromPath)
}

// The adapter the cache belongs to; a change means a new vault -> drop stale blobs.
let cacheAdapter: ReturnType<typeof getAdapter> = null

function loadImageBlob(path: string, ext: string): Promise<string | null> {
  const adapter = getAdapter()
  if (adapter !== cacheAdapter) {
    resetImageCache()
    cacheAdapter = adapter
  }
  if (!adapter) return Promise.resolve(null)
  const cached = imageBlobs.get(path)
  if (cached !== undefined) return cached
  const p = adapter
    .readBinary(path)
    .then(({ data }) =>
      URL.createObjectURL(new Blob([data], { type: IMAGE_MIME_TYPES[ext] ?? '' })),
    )
    .catch(() => {
      imageBlobs.delete(path) // don't cache failures — allow a later retry
      return null
    })
  imageBlobs.set(path, p)
  return p
}

// Drop + revoke all cached image blobs. Called on vault open so a new vault's
// same-named image is never served the previous vault's stale blob.
function resetImageCache(): void {
  for (const pending of imageBlobs.values()) {
    void pending.then((url) => url && URL.revokeObjectURL(url)).catch(() => {})
  }
  imageBlobs.clear()
}

// An embedded vault image (![[pic.png]]). Loads the blob lazily and sets src on
// the persistent <img> when ready, so no decoration rebuild is needed.
class ImageWidget extends WidgetType {
  constructor(
    readonly target: string,
    readonly fromPath: string,
    readonly path: string | null,
  ) {
    super()
  }
  eq(other: ImageWidget): boolean {
    return (
      other.target === this.target && other.fromPath === this.fromPath && other.path === this.path
    )
  }
  toDOM(): HTMLElement {
    const img = document.createElement('img')
    img.className = 'cm-lp-image'
    const clean = this.target.split('|')[0].split('#')[0].trim()
    img.alt = clean
    if (this.path)
      void loadImageBlob(this.path, extensionOf(clean)).then((url) => {
        if (url) img.src = url
      })
    return img
  }
  ignoreEvent(): boolean {
    return false
  }
}

// Replaces an unordered list marker with a typographic bullet. Stateless, so a
// single shared instance is reused (eq() always true => CM keeps the DOM).
class BulletWidget extends WidgetType {
  eq(): boolean {
    return true
  }
  toDOM(): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-lp-bullet'
    span.textContent = '\u2022'
    return span
  }
}

// Keep task controls out of the editor's cursor handling, and resolve their
// current source position when the shared palette or click action runs.
const taskWidgetDetachers = new WeakMap<HTMLElement, () => void>()

class TaskWidget extends WidgetType {
  constructor(
    readonly status: TaskStatus,
    readonly owner: LivePreviewOwner,
    readonly marker: string,
    readonly source: string,
    readonly text: string,
    readonly editable: boolean,
  ) {
    super()
  }
  eq(other: TaskWidget): boolean {
    return (
      other.status === this.status &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId &&
      other.owner.vaultId === this.owner.vaultId &&
      other.marker === this.marker &&
      other.source === this.source &&
      other.editable === this.editable
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const el = view.dom.ownerDocument.createElement('button')
    el.type = 'button'
    el.className = 'cm-lp-task'
    el.dataset.status = this.status
    if (!/^[ xX/-]$/.test(this.marker)) el.dataset.taskMarker = this.marker
    el.disabled = !this.editable
    el.setAttribute('aria-label', `Set task status: ${this.text}`)
    if (!this.editable) return el
    const detach = attachTaskStatusMenu(el, () => {
      if (
        !el.isConnected ||
        !taskControlOwnerIsCurrent(this.owner) ||
        state.editorMutationFrozen ||
        view.state.readOnly ||
        !view.state.facet(EditorView.editable)
      )
        return null
      const line = view.state.doc.lineAt(view.posAtDOM(el))
      if (line.text !== this.source) return null
      return taskStatusMenuTarget(
        this.owner.path,
        line.number - 1,
        this.status,
        this.source,
        this.marker,
      )
    })
    taskWidgetDetachers.set(el, detach)
    return el
  }
  destroy(dom: HTMLElement): void {
    taskWidgetDetachers.get(dom)?.()
    taskWidgetDetachers.delete(dom)
  }
}

function taskControlOwnerIsCurrent(owner: LivePreviewOwner): boolean {
  return (
    owner.vaultId === undefined ||
    (owner.vaultId === (state.session?.vaultId ?? null) && owner.path === activePath(owner.groupId))
  )
}

class TaskChipWidget extends WidgetType {
  constructor(
    readonly key: TaskChipKey,
    readonly value: string,
  ) {
    super()
  }
  eq(other: TaskChipWidget): boolean {
    return other.key === this.key && other.value === this.value
  }
  toDOM(view: EditorView): HTMLElement {
    return taskChip(view.dom.ownerDocument, this.key, this.value)
  }
  ignoreEvent(): boolean {
    return false
  }
}

class MathWidget extends WidgetType {
  constructor(
    readonly tex: string,
    readonly displayMode: boolean,
    readonly calloutType: string | null = null,
  ) {
    super()
  }
  eq(other: MathWidget): boolean {
    return (
      other.tex === this.tex &&
      other.displayMode === this.displayMode &&
      other.calloutType === this.calloutType
    )
  }
  toDOM(): HTMLElement {
    const el = document.createElement(this.displayMode ? 'div' : 'span')
    el.className = this.displayMode ? 'cm-lp-math cm-lp-math-block' : 'cm-lp-math cm-lp-math-inline'
    if (this.calloutType) el.classList.add('cm-lp-callout', `cm-lp-callout-${this.calloutType}`)
    katex.render(this.tex, el, {
      throwOnError: false,
      displayMode: this.displayMode,
    })
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

type DataviewIndex = Pick<MetadataClient, 'pages' | 'onChange'>
type DataviewPageMode = 'fields' | 'full'

// CodeMirror can reuse DOM across equivalent WidgetType instances. Tie the
// subscription and request cancellation to the DOM, not the widget instance.
const dataviewTeardown = new WeakMap<HTMLElement, () => void>()

function watchDataviewPages(
  root: HTMLElement,
  view: EditorView,
  metadata: DataviewIndex | null,
  resolve: ResolveIndex,
  origin: string,
  render: (pages: readonly DvPage[] | null, markEmbed: EmbedMarker) => boolean,
  mode: DataviewPageMode = 'full',
): void {
  const adapter = getAdapter()
  let revision = 0
  let embeds: DataviewEmbeds | undefined
  const refresh = async (): Promise<void> => {
    const current = ++revision
    const pages = (await metadata?.pages(mode).catch(() => null)) ?? null
    if (revision !== current || adapter !== getAdapter()) return
    const next = new DataviewEmbeds(adapter, resolve, origin)
    if (!render(pages, next.mark)) return
    embeds?.dispose()
    embeds = next.pending ? next : undefined
    view.requestMeasure()
    if (embeds) {
      await next.mount(root, () => embeds === next && adapter === getAdapter())
      if (embeds === next) view.requestMeasure()
    }
  }
  const unsubscribe = metadata?.onChange(() => void refresh())
  dataviewTeardown.set(root, () => {
    ++revision
    unsubscribe?.()
    embeds?.dispose()
    embeds = undefined
  })
  void refresh()
}

function unwatchDataviewPages(root: HTMLElement): void {
  dataviewTeardown.get(root)?.()
  dataviewTeardown.delete(root)
}

function openDataviewLink(event: MouseEvent, groupId: string): void {
  const target = event.target
  const link = target instanceof Element ? target.closest('a.internal-link') : null
  if (!link) return
  event.preventDefault()
  const path = link.getAttribute('data-path')
  const targetText = link.getAttribute('data-target') ?? ''
  const hash = targetText.indexOf('#')
  const anchor = hash < 0 ? null : targetText.slice(hash + 1).trim() || null
  if (path) void openFileAtHeading(path, anchor, groupId)
}

class InlineDataviewWidget extends WidgetType {
  constructor(
    readonly source: string | InlineFieldRange,
    readonly text: string,
    readonly owner: LivePreviewOwner,
    readonly metadata: DataviewIndex | null,
    readonly resolve: ResolveIndex,
  ) {
    super()
  }
  eq(other: InlineDataviewWidget): boolean {
    return (
      other.text === this.text &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId &&
      other.owner.vaultId === this.owner.vaultId &&
      other.metadata === this.metadata &&
      other.resolve === this.resolve
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const span = document.createElement('span')
    span.className = 'cm-lp-dataview-inline'
    span.textContent = this.text
    span.addEventListener('click', (event) => openDataviewLink(event, this.owner.groupId))
    let previous: string | undefined
    const origin = this.owner.path
    watchDataviewPages(span, view, this.metadata, this.resolve, origin, (pages, markEmbed) => {
      const field = this.source
      const html =
        typeof field === 'string'
          ? renderInlineExpression(field, pages, origin, markEmbed)
          : renderInlineField(field.key, field.value, field.hidden, pages, origin, markEmbed)
      if (html === previous) return false
      span.replaceChildren(sanitizeToFragment(html))
      previous = html
      return true
    })
    return span
  }
  destroy(dom: HTMLElement): void {
    unwatchDataviewPages(dom)
  }
  ignoreEvent(event: Event): boolean {
    return event.target instanceof Element && Boolean(event.target.closest('a, .dv-embed-preview'))
  }
}

// A rendered GFM table. renderDocument() returns sanitized nodes identical to the
// reading view; the caret entering the table reveals the raw source (tableRender
// skips it). fromPath, indexVersion, and the resolve index are part of the widget
// identity so CM never reuses another note's DOM for the same table text, and so
// a recompute after an index or vault-tree change re-renders fresh link resolution.
class TableWidget extends WidgetType {
  constructor(
    readonly src: string,
    readonly fromPath: string,
    readonly groupId: string,
    readonly indexVersion: number,
    readonly resolve: ResolveIndex,
    // undefined means this table does not need Dataview at all.
    readonly metadata?: DataviewIndex | null,
  ) {
    super()
  }
  eq(other: TableWidget): boolean {
    return (
      other.src === this.src &&
      other.fromPath === this.fromPath &&
      other.groupId === this.groupId &&
      other.indexVersion === this.indexVersion &&
      other.resolve === this.resolve &&
      other.metadata === this.metadata
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    div.className = 'cm-lp-table'
    const deps = {
      resolve: this.resolve,
      fromPath: this.fromPath,
      images: new Map<string, string>(),
      lineOffset: 0,
    }
    div.append(renderDocument(this.src, deps))
    if (this.metadata !== undefined) {
      watchDataviewPages(
        div,
        view,
        this.metadata,
        this.resolve,
        this.fromPath,
        (pages, markEmbed) => {
          const next = renderDocument(this.src, { ...deps, markEmbed }, pages)
          if (
            next.childNodes.length === div.childNodes.length &&
            Array.from(next.childNodes).every((node, i) => node.isEqualNode(div.childNodes[i]))
          )
            return false
          div.replaceChildren(next)
          return true
        },
      )
    }
    div.addEventListener('click', (e) => {
      const tgt = e.target
      if (!(tgt instanceof Element) || tgt.closest('.dv-embed-preview')) return
      const link = tgt.closest('a')
      if (link && !link.matches('.internal-link')) return
      if (link) {
        openDataviewLink(e, this.groupId)
        return
      }
      const tag = tgt.closest('.tag[data-tag]')
      if (tag instanceof HTMLElement) {
        e.preventDefault()
        const name = tag.getAttribute('data-tag')
        if (name) {
          setOverlay('search', true)
          window.requestAnimationFrame(() => {
            window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } }))
          })
        }
        return
      }

      if (!state.settings.modules.tables) return
      const cell = tgt.closest('th, td')
      if (!(cell instanceof HTMLTableCellElement)) return
      const row = cell.parentElement
      if (!(row instanceof HTMLTableRowElement)) return
      // The widget is a block replacement; native coordinates map to its edge,
      // not the clicked cell. Look up its live offset (it may have moved) and
      // skip the Markdown divider before the first body row.
      const doc = view.state.doc
      const start = doc.lineAt(view.posAtDOM(div))
      const line = row.rowIndex === 0 ? start : doc.line(start.number + row.rowIndex + 1)
      const anchor = line.from + cellOffset(line.text, cell.cellIndex)
      view.dispatch({ selection: { anchor }, scrollIntoView: true, userEvent: 'select.pointer' })
      view.focus()
    })
    return div
  }

  destroy(dom: HTMLElement): void {
    unwatchDataviewPages(dom)
  }
  ignoreEvent(event: Event): boolean {
    return (
      state.settings.modules.tables ||
      (event.target instanceof Element && Boolean(event.target.closest('a, .dv-embed-preview')))
    )
  }
}

// Collapsed frontmatter shows a row of its tags (the keys people glance at most);
// clicking a pill opens search for that tag, like the reading view. Other keys stay
// hidden until the cursor enters the block.
class FrontmatterTagsWidget extends WidgetType {
  constructor(readonly tags: string) {
    super()
  }
  eq(other: FrontmatterTagsWidget): boolean {
    return other.tags === this.tags
  }
  toDOM(): HTMLElement {
    const wrap = document.createElement('div')
    wrap.className = 'cm-lp-frontmatter-tags'
    for (const name of this.tags.split('\n')) {
      const pill = document.createElement('span')
      pill.className = 'cm-lp-tag'
      pill.textContent = `#${name}`
      pill.addEventListener('mousedown', (e) => e.preventDefault())
      pill.onclick = (e) => {
        e.preventDefault()
        setOverlay('search', true)
        window.requestAnimationFrame(() => {
          window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: `#${name}` } }))
        })
      }
      wrap.appendChild(pill)
    }
    return wrap
  }
  ignoreEvent(event: Event): boolean {
    // Ignore clicks on a pill (its own handler runs search); let background clicks
    // through so the editor can focus + place a cursor to reveal the raw YAML.
    return event.target instanceof Element && !!event.target.closest('.cm-lp-tag')
  }
}

const HIDE = Decoration.replace({})
const BULLET = Decoration.replace({ widget: new BulletWidget() })
const strongMark = Decoration.mark({ class: 'cm-lp-strong' })
const emMark = Decoration.mark({ class: 'cm-lp-em' })
const strikeMark = Decoration.mark({ class: 'cm-lp-strike' })
const codeMark = Decoration.mark({ class: 'cm-lp-code' })
const highlightMark = Decoration.mark({ class: 'cm-lp-highlight' })
const tagMark = Decoration.mark({ class: 'cm-lp-tag' })
const codeLine = Decoration.line({ class: 'cm-lp-code-line' })
const codeLineTop = Decoration.line({ class: 'cm-lp-code-line cm-lp-code-top' })
const codeLineBottom = Decoration.line({ class: 'cm-lp-code-line cm-lp-code-bottom' })
const codeLineSolo = Decoration.line({ class: 'cm-lp-code-line cm-lp-code-top cm-lp-code-bottom' })
const quoteLine = Decoration.line({ class: 'cm-lp-quote' })
const taskDoneLine = Decoration.line({ class: 'cm-lp-task-done' })
const taskCancelledLine = Decoration.line({ class: 'cm-lp-task-cancelled' })
const taskOverdueLine = Decoration.line({ class: 'cm-lp-task-overdue' })
const calloutTitleMark = Decoration.mark({ class: 'cm-lp-callout-title' })
// Lezer node name -> the span style to paint over it (applied on every line).
// Strikethrough is NOT here: plain markdown() is CommonMark, so ~~..~~ is not in
// the tree and is handled by the regex pass below instead.
const inlineMarks: Record<string, Decoration> = {
  StrongEmphasis: strongMark,
  Emphasis: emMark,
  InlineCode: codeMark,
}

// Heading level -> a line decoration carrying the size/weight class.
const headingLine: Record<number, Decoration> = {
  1: Decoration.line({ class: 'cm-lp-h1' }),
  2: Decoration.line({ class: 'cm-lp-h2' }),
  3: Decoration.line({ class: 'cm-lp-h3' }),
  4: Decoration.line({ class: 'cm-lp-h4' }),
  5: Decoration.line({ class: 'cm-lp-h5' }),
  6: Decoration.line({ class: 'cm-lp-h6' }),
}

const WIKILINK = /!?\[\[([^\]\n]+)\]\]/g
// Also shield Markdown link and image destinations from tag pills.
const MD_LINK = markdownLinkPattern()
// Two-char paired delimiters the grammar misses: ==highlight==, ~~strike~~.
const HIGHLIGHT = /==([^=\n]+)==/g
const STRIKE = /~~([^~\n]+)~~/g
const delimited: { re: RegExp; mark: Decoration }[] = [
  { re: HIGHLIGHT, mark: highlightMark },
  { re: STRIKE, mark: strikeMark },
]

// #tags: a pill painted over the whole "#name" in place. Nothing is hidden, so
// the tag stays editable; same boundary + letter rules as the reading view.
const TAG = /#[\w/-]+/g

const TASK_MARK = /^[ \t]+\[([^\]\r\n])\](?=[ \t]|$)/u
const CALLOUT_RE = /^(\s*)>\s*\[!([\w-]+)\]([+-]?)\s*(.*)$/

// A pending replace (hide or widget). Collected separately from mark/line
// decorations because replace ranges may NOT overlap each other.
interface PendingReplace extends TextRange {
  deco: Decoration
}

type FrontmatterRange = { to: number; closeTo: number } | null
type SyntaxTreeSnapshot = ReturnType<typeof syntaxTree>

interface CodeFenceRange extends TextRange {
  openFrom: number
  openTo: number
  closeFrom?: number
  closeTo?: number
  preview?: { kind: 'dataview' | 'tasks' | 'mermaid'; source: string }
  hideDelimiters: boolean
}

let frontmatterRangeCache: { doc: Text; value: FrontmatterRange } | null = null
let blockMathRangesCache: {
  doc: Text
  tree: SyntaxTreeSnapshot
  value: BlockMathRange[]
} | null = null
let commentLinesCache: { doc: Text; tree: SyntaxTreeSnapshot; value: CommentLine[] } | null = null
let tableRangesCache: { doc: Text; value: TextRange[] } | null = null
let codeFenceRangesCache: {
  doc: Text
  tree: SyntaxTreeSnapshot
  value: CodeFenceRange[]
} | null = null
let uncommentedLinesCache: { doc: Text; lines: string[] | null } | null = null

function uncommentedLines(doc: Text): string[] | null {
  if (uncommentedLinesCache?.doc !== doc) {
    const source = docText(doc)
    const lines = source.includes('%%') ? stripComments(source).split('\n') : null
    uncommentedLinesCache = { doc, lines }
  }
  return uncommentedLinesCache.lines
}

// Line numbers (1-based) touched by any selection range; their marks stay raw.
function activeLines(view: EditorView): Set<number> {
  const lines = new Set<number>()
  for (const range of view.state.selection.ranges) {
    const first = view.state.doc.lineAt(range.from).number
    const last = view.state.doc.lineAt(range.to).number
    for (let n = first; n <= last; n++) lines.add(n)
  }
  return lines
}

function sameNumberSet(a: ReadonlySet<number>, b: ReadonlySet<number>): boolean {
  if (a.size !== b.size) return false
  for (const value of a) {
    if (!b.has(value)) return false
  }
  return true
}

function visibleActiveLines(view: EditorView, active: ReadonlySet<number>): Set<number> {
  const visible = new Set<number>()
  for (const range of view.visibleRanges) {
    const first = view.state.doc.lineAt(range.from).number
    const last = view.state.doc.lineAt(range.to).number
    for (let line = first; line <= last; line++) {
      if (active.has(line)) visible.add(line)
    }
  }
  return visible
}

// The leading YAML block: line 1 is exactly '---' and a later line is '---'
// (trailing blanks tolerated, mirroring parseFrontmatter). Returns the block end
// (start of the body line, so the trailing newline is included) and the closing
// line's end (for the cursor-inside test). null when there is no frontmatter.
function frontmatterRange(state: EditorState): FrontmatterRange {
  const { doc } = state
  if (frontmatterRangeCache?.doc === doc) return frontmatterRangeCache.value

  let value: FrontmatterRange = null
  if (doc.lines >= 2 && doc.line(1).text === '---') {
    for (let n = 2; n <= doc.lines; n++) {
      const line = doc.line(n)
      if (/^---[ \t]*$/.test(line.text)) {
        value = { to: n < doc.lines ? doc.line(n + 1).from : line.to, closeTo: line.to }
        break
      }
    }
  }
  frontmatterRangeCache = { doc, value }
  return value
}

let frontmatterCache: { text: string; properties: Record<string, unknown>; tags: string[] } | null =
  null

// Tags and task query defaults use the same parsed YAML. Cursor moves do not reparse it.
function frontmatterFor(state: EditorState, fm: NonNullable<FrontmatterRange>) {
  const text = state.doc.sliceString(0, fm.to)
  if (frontmatterCache?.text !== text) {
    const properties = parseFrontmatter(text).data ?? {}
    frontmatterCache = { text, properties, tags: frontmatterTags(properties) }
  }
  return frontmatterCache
}

function rangesOverlap(from: number, to: number, ranges: readonly TextRange[]): boolean {
  return ranges.some((r) => from < r.to && to > r.from)
}

function rangeInside(from: number, to: number, ranges: readonly TextRange[]): boolean {
  return ranges.some((r) => from >= r.from && to <= r.to)
}

// The block-math ranges touching [from, to] (inclusive). `ranges` is in document
// order and disjoint, so binary search finds the first candidate.
function rangesTouching(
  ranges: readonly BlockMathRange[],
  from: number,
  to: number,
): BlockMathRange[] {
  let lo = 0
  let hi = ranges.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (ranges[mid].to < from) lo = mid + 1
    else hi = mid
  }
  let end = lo
  while (end < ranges.length && ranges[end].from <= to) end++
  return ranges.slice(lo, end)
}

function lineNumberAtEnd(state: EditorState, from: number, to: number): number {
  return state.doc.lineAt(to > from ? to - 1 : from).number
}

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashCount++
  return slashCount % 2 === 1
}

function isSingleDollar(text: string, index: number): boolean {
  return (
    text[index] === '$' &&
    text[index - 1] !== '$' &&
    text[index + 1] !== '$' &&
    !isEscaped(text, index)
  )
}

function findClosingSingleDollar(text: string, from: number): number {
  for (let index = text.indexOf('$', from); index >= 0; index = text.indexOf('$', index + 1)) {
    if (isSingleDollar(text, index)) return index
  }
  return -1
}

// True when [from, to) overlaps code (fenced/indented block or inline span).
// Walks only the syntax nodes touching the range (enclosing fences included),
// so a doc change never forces a whole-tree scan.
function overlapsCodeSyntax(state: EditorState, from: number, to: number): boolean {
  let found = false
  syntaxTree(state).iterate({
    from,
    to,
    enter: (node) => {
      if (found) return false
      if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode') {
        if (node.from < to && node.to > from) found = true
        return false
      }
    },
  })
  return found
}

function collectBlockMathRanges(state: EditorState): BlockMathRange[] {
  const { doc } = state
  const tree = syntaxTree(state)
  if (blockMathRangesCache?.doc === doc && blockMathRangesCache.tree === tree) {
    return blockMathRangesCache.value
  }

  const fm = frontmatterRange(state)
  const ranges = collectBlockMathRangesFromDoc(doc, {
    isLineSkipped: (line) => fm !== null && line.from < fm.to,
    isProtected: (from, to) => overlapsCodeSyntax(state, from, to),
  })
  blockMathRangesCache = { doc, tree, value: ranges }
  return ranges
}

function selectionIntersectsRange(state: EditorState, from: number, to: number): boolean {
  return state.selection.ranges.some((range) =>
    range.from === range.to
      ? range.from >= from && range.from <= to
      : range.from < to && range.to > from,
  )
}

// Obsidian-style display text for a wikilink target: prefer an explicit |alias,
// else the basename (drop folder path and #section). Never throws on junk.
function wikilinkLabel(inner: string): string {
  const pipe = inner.indexOf('|')
  if (pipe >= 0) {
    const alias = inner.slice(pipe + 1).trim()
    if (alias) return alias
  }
  const target = pipe >= 0 ? inner.slice(0, pipe) : inner
  const hash = target.indexOf('#')
  const path = hash >= 0 ? target.slice(0, hash) : target
  const base = path.slice(path.lastIndexOf('/') + 1).trim()
  if (base) return base
  // Heading-only link like [[#Section]]: fall back to the section text.
  const section = target.slice(hash + 1).trim()
  return section || inner.trim()
}

// Regex pass over one visible range for the constructs the grammar misses.
function scanInline(
  view: EditorView,
  from: number,
  to: number,
  isActive: (pos: number) => boolean,
  replaces: PendingReplace[],
  marks: Range<Decoration>[],
  protectedRanges: TextRange[],
  owner: LivePreviewOwner | null,
): void {
  const text = view.state.doc.sliceString(from, to)
  const overlapsCode = (s: number, e: number): boolean => rangesOverlap(s, e, protectedRanges)
  const linkRanges: TextRange[] = []

  WIKILINK.lastIndex = 0
  let link: RegExpExecArray | null = WIKILINK.exec(text)
  while (link) {
    const start = from + link.index
    const end = start + link[0].length
    linkRanges.push({ from: start, to: end })
    if (!overlapsCode(start, end) && !isActive(start) && owner) {
      const inner = link[1] ?? ''
      const target = inner.split('|')[0]
      const clean = target.split('#')[0].trim()
      const widget =
        link[0].startsWith('!') && isImagePath(clean)
          ? new ImageWidget(inner, owner.path, resolveImageTarget(inner, owner.path))
          : new NoteLinkWidget(
              wikilinkLabel(inner),
              target,
              owner,
              resolveWikilinkTarget(target, owner.path),
            )
      replaces.push({ from: start, to: end, deco: Decoration.replace({ widget }) })
    }
    link = WIKILINK.exec(text)
  }

  MD_LINK.lastIndex = 0
  let mdLink: RegExpExecArray | null = MD_LINK.exec(text)
  while (mdLink) {
    // Exclude only the (destination); tags in the link TEXT still pill, matching
    // the reading view (which parses inline content, tags included, in link text).
    const [match, image, label, href] = mdLink
    const start = from + mdLink.index
    const end = start + match.length
    linkRanges.push({ from: end - href.length - 2, to: end })

    const tree = owner && !image && !isActive(start) && !overlapsCode(start, end) && vaultTree()
    if (tree && owner) {
      const note = resolveMarkdownNote(href, resolveIndexForTree(tree), owner.path)
      if (note) {
        // Only replace syntax the Markdown grammar recognizes, not a literal
        // escaped opening bracket or a fragment of a larger link.
        let node = syntaxTree(view.state).resolveInner(start, 1)
        while (node.parent && node.name !== 'Link' && node.from === start) node = node.parent
        if (node.name === 'Link' && node.from === start && node.to === end) {
          const widget = new NoteLinkWidget(markdownLabel(label), note.target, owner, note.path)
          replaces.push({ from: start, to: end, deco: Decoration.replace({ widget }) })
        }
      }
    }
    mdLink = MD_LINK.exec(text)
  }

  // ==highlight== and ~~strike~~: paint the inner span on every line, hide the
  // two-char delimiters on non-active lines. Skipped inside code spans.
  for (const { re, mark } of delimited) {
    re.lastIndex = 0
    let hit: RegExpExecArray | null = re.exec(text)
    while (hit) {
      const start = from + hit.index
      const end = start + hit[0].length
      if (!overlapsCode(start, end)) {
        marks.push(mark.range(start + 2, end - 2))
        if (!isActive(start)) {
          replaces.push({ from: start, to: start + 2, deco: HIDE })
          replaces.push({ from: end - 2, to: end, deco: HIDE })
        }
      }
      hit = re.exec(text)
    }
  }

  scanTagPills(view, from, text, marks, protectedRanges, linkRanges)
}

// #tags: paint a pill over "#name" on every line (nothing hidden, so it stays
// editable). Mirrors the reading-view tagRule: only after start/space/tab/newline/
// '('/'>', rejecting purely numeric tags, and skipped inside code spans and links.
function scanTagPills(
  view: EditorView,
  from: number,
  text: string,
  marks: Range<Decoration>[],
  protectedRanges: TextRange[],
  linkRanges: TextRange[],
): void {
  TAG.lastIndex = 0
  for (let tag = TAG.exec(text); tag; tag = TAG.exec(text)) {
    const start = from + tag.index
    const end = start + tag[0].length
    const prev = start > 0 ? view.state.doc.sliceString(start - 1, start) : ''
    const atBoundary =
      start === 0 || prev === ' ' || prev === '\t' || prev === '\n' || prev === '(' || prev === '>'
    if (
      atBoundary &&
      /[a-z_-]/i.test(tag[0].slice(1)) &&
      !rangesOverlap(start, end, protectedRanges) &&
      !rangesOverlap(start, end, linkRanges)
    ) {
      marks.push(tagMark.range(start, end))
    }
  }
}

function scanInlineMath(
  view: EditorView,
  from: number,
  to: number,
  isActive: (pos: number) => boolean,
  replaces: PendingReplace[],
  protectedRanges: TextRange[],
): void {
  const { doc } = view.state
  const lastLine = lineNumberAtEnd(view.state, from, to)
  for (let n = doc.lineAt(from).number; n <= lastLine; n++) {
    const line = doc.line(n)
    let offset = 0
    while (offset < line.text.length) {
      const open = line.text.indexOf('$', offset)
      if (open < 0) break
      if (!isSingleDollar(line.text, open)) {
        offset = open + 1
        continue
      }
      const close = findClosingSingleDollar(line.text, open + 1)
      if (close < 0) break
      const tex = line.text.slice(open + 1, close).trim()
      const start = line.from + open
      const end = line.from + close + 1
      if (tex && !rangesOverlap(start, end, protectedRanges)) {
        protectedRanges.push({ from: start, to: end })
        if (!isActive(start)) {
          replaces.push({
            from: start,
            to: end,
            deco: Decoration.replace({ widget: new MathWidget(tex, false) }),
          })
        }
      }
      offset = close + 1
    }
  }
}
function buildDecorations(
  view: EditorView,
  resolveOwner: LivePreviewOwnerResolver,
  active: ReadonlySet<number>,
  inlineDataview: TextRange[],
): DecorationSet {
  const { state } = view
  const owner = resolveOwner()
  const taskStatuses = appTasksEnabled() ? plannerSettings().statuses : undefined
  const editable = !state.readOnly && state.facet(EditorView.editable)
  let today: string | undefined
  const replaces: PendingReplace[] = []
  const marks: Range<Decoration>[] = []
  const fm = frontmatterRange(state)
  // Every query below falls inside a visible range, so only the block-math
  // ranges touching the viewport can match; slice them once instead of
  // scanning the document-wide list per syntax node and per regex hit.
  let windowFrom = Number.POSITIVE_INFINITY
  let windowTo = Number.NEGATIVE_INFINITY
  for (const visible of view.visibleRanges) {
    windowFrom = Math.min(windowFrom, visible.from)
    windowTo = Math.max(windowTo, visible.to)
  }
  const blockMathRanges = rangesTouching(collectBlockMathRanges(state), windowFrom, windowTo)
  const protectedRanges: TextRange[] = [...blockMathRanges]
  const dataviewEnabled = appDataviewEnabled() && owner !== null
  let metadata: DataviewIndex | null | undefined
  const dataviewExamples: TextRange[] = []
  const calloutLines = new Set<number>()
  const isActive = (pos: number): boolean => active.has(state.doc.lineAt(pos).number)

  const skipCalloutWhitespace = (text: string, offset: number): number => {
    let current = offset
    while (text[current] === ' ' || text[current] === '\t') current++
    return current
  }

  const hideInactiveCalloutToken = (
    firstLine: Line,
    callout: RegExpExecArray,
    type: string,
  ): void => {
    if (isActive(firstLine.from)) return
    let tokenOffset = skipCalloutWhitespace(firstLine.text, (callout[1] ?? '').length + 1)
    const tokenFrom = firstLine.from + tokenOffset
    tokenOffset += 2 + type.length + 1
    if (firstLine.text[tokenOffset] === '+' || firstLine.text[tokenOffset] === '-') tokenOffset++
    tokenOffset = skipCalloutWhitespace(firstLine.text, tokenOffset)
    const titleFrom = firstLine.from + tokenOffset
    if (tokenFrom < titleFrom) replaces.push({ from: tokenFrom, to: titleFrom, deco: HIDE })
    if (titleFrom < firstLine.to) marks.push(calloutTitleMark.range(titleFrom, firstLine.to))
  }

  const addCalloutLineDecorations = (node: SyntaxNodeRef, firstLine: Line, type: string): void => {
    const calloutDeco = Decoration.line({ class: `cm-lp-callout cm-lp-callout-${type}` })
    const lastLine = lineNumberAtEnd(state, node.from, node.to)
    for (let n = firstLine.number; n <= lastLine; n++) {
      const line = state.doc.line(n)
      calloutLines.add(n)
      marks.push(calloutDeco.range(line.from))
    }
  }

  const bgCodeRange = (firstN: number, lastN: number): void => {
    for (let n = firstN; n <= lastN; n++) {
      const deco =
        n === firstN && n === lastN
          ? codeLineSolo
          : n === firstN
            ? codeLineTop
            : n === lastN
              ? codeLineBottom
              : codeLine
      marks.push(deco.range(state.doc.line(n).from))
    }
  }

  const handleCodeBlock = (node: SyntaxNodeRef, name: string): boolean | undefined => {
    if (name !== 'FencedCode' && name !== 'CodeBlock') return
    protectedRanges.push({ from: node.from, to: node.to })
    const startLn = state.doc.lineAt(node.from).number
    const endLn = lineNumberAtEnd(state, node.from, node.to)
    if (name === 'CodeBlock') {
      bgCodeRange(startLn, endLn)
      return false
    }
    // FencedCode: background inner lines only; the ``` fence lines collapse via
    // the codeFenceRender facet (revealed raw when the cursor is in the block).
    const opener = /^\s*(`{3,}|~{3,})/.exec(state.doc.line(startLn).text)
    const close = state.doc.line(endLn)
    const closeIsFence =
      opener !== null &&
      endLn !== startLn &&
      new RegExp(`^\\s*${opener[1][0]}{${opener[1].length},}\\s*$`).test(close.text)
    const lastInner = closeIsFence ? endLn - 1 : endLn
    bgCodeRange(startLn + 1, lastInner)
    return false
  }

  const addDataviewInline = (from: number, to: number, source: string | InlineFieldRange): void => {
    if (!owner) return
    inlineDataview.push({ from, to })
    if (selectionIntersectsRange(state, from, to)) return
    const text = state.doc.sliceString(from, to)
    if (metadata === undefined) metadata = dataviewMetadata()
    const widget = new InlineDataviewWidget(
      source,
      text,
      owner,
      metadata,
      resolveIndexForTree(vaultTree()),
    )
    replaces.push({ from, to, deco: Decoration.replace({ widget }) })
  }

  const handleInlineCode = (node: SyntaxNodeRef): boolean => {
    protectedRanges.push({ from: node.from, to: node.to })
    if (!dataviewEnabled || rangesOverlap(node.from, node.to, dataviewExamples)) return false
    const raw = state.doc.sliceString(node.from, node.to)
    const prefix = /^`+/.exec(raw)?.[0].length ?? 0
    // A view plugin cannot replace across line breaks. Inline code on the
    // active range stays fully literal, including its delimiter backticks.
    if (!prefix || raw.includes('\n')) return false
    const expression = inlineExpression(raw.slice(prefix, -prefix))
    if (expression === undefined) return false
    addDataviewInline(node.from, node.to, expression)
    return true
  }

  const scanDataviewFields = (from: number, to: number): void => {
    const last = state.doc.lineAt(to).number
    for (let n = state.doc.lineAt(from).number; n <= last; n++) {
      const line = state.doc.line(n)
      if (!line.text.includes('::')) continue
      for (const field of inlineFieldRanges(line.text)) {
        const start = line.from + field.from
        const end = line.from + field.to
        if (start < from || end > to) continue
        if (rangesOverlap(start, end, protectedRanges)) continue
        if (rangesOverlap(start, end, dataviewExamples)) continue
        if (line.text[field.from] === '[' && /[([]/.test(line.text[field.to] ?? '')) continue
        addDataviewInline(start, end, field)
        protectedRanges.push({ from: start, to: end })
      }
    }
  }

  const handleBlockquote = (node: SyntaxNodeRef, name: string): void => {
    if (name !== 'Blockquote') return
    const firstLine = state.doc.lineAt(node.from)
    const callout = CALLOUT_RE.exec(firstLine.text)
    if (!callout) return
    const type = (callout[2] ?? '').toLowerCase()
    addCalloutLineDecorations(node, firstLine, type)
    hideInactiveCalloutToken(firstLine, callout, type)
  }

  const handleHeading = (node: SyntaxNodeRef, name: string): boolean => {
    if (!name.startsWith('ATXHeading') && !name.startsWith('SetextHeading')) return false
    const level = Number(name.slice(name.startsWith('ATX') ? 10 : 13))
    const deco = headingLine[level]
    if (deco) marks.push(deco.range(state.doc.lineAt(node.from).from))
    return true
  }

  const handleStyledSpan = (node: SyntaxNodeRef, name: string): boolean => {
    const styleDeco = inlineMarks[name]
    if (!styleDeco) return false
    marks.push(styleDeco.range(node.from, node.to))
    return true
  }

  const handleHeaderMark = (node: SyntaxNodeRef): void => {
    if (isActive(node.from)) return
    const space = state.doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0
    replaces.push({ from: node.from, to: node.to + space, deco: HIDE })
  }

  const handleEmphasisMark = (node: SyntaxNodeRef): void => {
    if (!isActive(node.from)) replaces.push({ from: node.from, to: node.to, deco: HIDE })
  }

  const handleCodeMark = (node: SyntaxNodeRef): void => {
    // Only the backticks of INLINE code; never fenced-block fences.
    if (node.node.parent?.name !== 'InlineCode') return
    if (!isActive(node.from)) replaces.push({ from: node.from, to: node.to, deco: HIDE })
  }

  const handleQuoteMark = (node: SyntaxNodeRef): void => {
    const line = state.doc.lineAt(node.from)
    const isCalloutLine = calloutLines.has(line.number)
    // One quote rule per line: only the first '>' on the line paints it.
    if (!isCalloutLine && line.text.slice(0, node.from - line.from).trim() === '') {
      marks.push(quoteLine.range(line.from))
    }
    if (!isActive(node.from)) {
      const space = state.doc.sliceString(node.to, node.to + 1) === ' ' ? 1 : 0
      replaces.push({ from: node.from, to: node.to + space, deco: HIDE })
    }
  }

  const handleListMark = (node: SyntaxNodeRef): void => {
    if (isActive(node.from)) return
    const line = state.doc.lineAt(node.from)
    const match = owner && TASK_MARK.exec(line.text.slice(node.to - line.from))
    if (owner && match && (taskStatuses || /^[ xX/-]$/.test(match[1]))) {
      const markerTo = node.to + match[0].length
      const uncommented = uncommentedLines(state.doc)?.[line.number - 1]
      const item =
        uncommented === undefined ||
        uncommented.startsWith(line.text.slice(0, markerTo - line.from))
          ? parseTaskLine(owner.path, line.number - 1, line.text)
          : undefined
      if (item) {
        const status = taskStatuses ? statusFor(item, taskStatuses).status : item.status
        if (status !== 'non-task') {
          const marker = item.marker ?? statusToChar(item.status)
          const widget = new TaskWidget(
            status === 'on-hold' ? 'todo' : status,
            owner,
            marker,
            line.text,
            item.text,
            editable,
          )
          replaces.push({
            from: node.from,
            to: markerTo,
            deco: Decoration.replace({ widget }),
          })
          if (status === 'done') marks.push(taskDoneLine.range(line.from))
          else if (status === 'cancelled') marks.push(taskCancelledLine.range(line.from))
          else if (item.due && item.due < (today ??= localDay()))
            marks.push(taskOverdueLine.range(line.from))

          if (taskStatuses) {
            const start = line.to - item.raw.length
            for (const { key, from, to, value } of taskFields(item.raw)) {
              if (!isTaskChipKey(key)) continue
              const range = { from: start + from, to: start + to }
              replaces.push({
                ...range,
                deco: Decoration.replace({ widget: new TaskChipWidget(key, value) }),
              })
              protectedRanges.push(range)
            }
          }
          return
        }
      }
    }
    const mark = state.doc.sliceString(node.from, node.to)
    if (mark === '-' || mark === '*' || mark === '+')
      replaces.push({ from: node.from, to: node.to, deco: BULLET })
  }

  const handleMarkdownMark = (node: SyntaxNodeRef, name: string): void => {
    switch (name) {
      case 'HeaderMark':
        handleHeaderMark(node)
        return
      case 'EmphasisMark':
        handleEmphasisMark(node)
        return
      case 'CodeMark':
        handleCodeMark(node)
        return
      case 'QuoteMark':
        handleQuoteMark(node)
        return
      case 'ListMark':
        handleListMark(node)
        return
    }
  }

  const handleTreeNode = (node: SyntaxNodeRef): boolean | undefined => {
    const name = node.name
    if (rangeInside(node.from, node.to, blockMathRanges)) return false
    if (name === 'Table') {
      protectedRanges.push({ from: node.from, to: node.to })
      return false
    }
    if (handleCodeBlock(node, name) === false) return false
    if (dataviewEnabled) {
      if (
        name === 'HTMLBlock' ||
        name === 'Image' ||
        (name === 'Link' && (node.node.getChild('URL') || node.node.getChild('LinkLabel')))
      ) {
        dataviewExamples.push({ from: node.from, to: node.to })
      } else if (name === 'HTMLTag') {
        const tag = /^<(code|pre|a)(?:\s|>)/i.exec(state.doc.sliceString(node.from, node.to))
        if (tag) {
          const close = new RegExp(`</${tag[1]}\\s*>`, 'gi')
          close.lastIndex = node.to
          const end = close.exec(docText(state.doc))
          dataviewExamples.push({ from: node.from, to: end ? end.index + end[0].length : node.to })
        }
      }
    }
    if (name === 'InlineCode' && handleInlineCode(node)) return false
    handleBlockquote(node, name)
    // Headings: size/weight live on a line decoration (kept even when raw).
    if (handleHeading(node, name)) return
    // Styled spans: paint on every line, mark reveal handled separately.
    if (handleStyledSpan(node, name)) return
    handleMarkdownMark(node, name)
  }

  for (const visible of view.visibleRanges) {
    const from = fm ? Math.max(visible.from, fm.to) : visible.from
    const to = visible.to
    if (from >= to) continue
    syntaxTree(state).iterate({
      from,
      to,
      enter: handleTreeNode,
    })
    scanInlineMath(view, from, to, isActive, replaces, protectedRanges)
    if (dataviewEnabled) scanDataviewFields(from, to)
    scanInline(view, from, to, isActive, replaces, marks, protectedRanges, owner)
  }

  // Replace decorations cannot overlap; keep the earliest in document order and
  // drop any later range that intrudes into one already kept.
  replaces.sort((a, b) => a.from - b.from)
  let lastTo = -1
  for (const r of replaces) {
    if (r.from >= r.to || r.from < lastTo) continue
    marks.push(r.deco.range(r.from, r.to))
    lastTo = r.to
  }
  return Decoration.set(marks, true)
}
function livePreviewPlugin(resolveOwner: LivePreviewOwnerResolver): Extension {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      private active: Set<number>
      private tree: SyntaxTreeSnapshot
      private readonly inlineDataview: TextRange[] = []
      constructor(view: EditorView) {
        this.active = activeLines(view)
        this.tree = syntaxTree(view.state)
        this.decorations = this.rebuild(view)
      }
      private rebuild(view: EditorView): DecorationSet {
        this.inlineDataview.length = 0
        return buildDecorations(view, resolveOwner, this.active, this.inlineDataview)
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.startState.field(vaultTreeRevision) !== update.state.field(vaultTreeRevision) ||
          update.startState.field(dataviewRevision) !== update.state.field(dataviewRevision) ||
          update.startState.field(taskRevision) !== update.state.field(taskRevision) ||
          update.startState.readOnly !== update.state.readOnly ||
          update.startState.facet(EditorView.editable) !== update.state.facet(EditorView.editable)
        ) {
          this.active = activeLines(update.view)
          this.tree = syntaxTree(update.state)
          this.decorations = this.rebuild(update.view)
          return
        }
        if (!update.selectionSet) return

        const active = activeLines(update.view)
        const tree = syntaxTree(update.state)
        const shouldRebuild =
          tree !== this.tree ||
          this.inlineDataview.some(
            ({ from, to }) =>
              selectionIntersectsRange(update.startState, from, to) !==
              selectionIntersectsRange(update.state, from, to),
          ) ||
          !sameNumberSet(
            visibleActiveLines(update.view, active),
            visibleActiveLines(update.view, this.active),
          )
        this.tree = tree
        this.active = active
        if (shouldRebuild) this.decorations = this.rebuild(update.view)
      }
    },
    { decorations: (plugin) => plugin.decorations },
  )
}

// Reveal raw frontmatter only while it's actively being edited (editor focused
// with a cursor inside); on load or when blurred it stays collapsed to its pills.
// Focus isn't part of editor state, so mirror it into a field the decoration reads.
const setEditorFocus = StateEffect.define<boolean>()
const editorFocused = StateField.define<boolean>({
  create: () => false,
  update(value, tr) {
    let next = value
    for (const e of tr.effects) if (e.is(setEditorFocus)) next = e.value
    return next
  },
})
const trackFocus = EditorView.focusChangeEffect.of((_state, focusing) =>
  setEditorFocus.of(focusing),
)

// Frontmatter is YAML, not prose. Collapse the whole leading block to a row of its
// tag pills with one block replace; reveal the raw YAML only while it's being edited
// (editor focused with a cursor inside). Provided via the decorations FACET, not the
// plugin: block / line-spanning replaces are rejected from plugin output.
const frontmatterHide = EditorView.decorations.compute(
  ['doc', 'selection', editorFocused],
  (state) => {
    const fm = frontmatterRange(state)
    if (!fm) return Decoration.none
    const editing =
      state.field(editorFocused) && state.selection.ranges.some((r) => r.from <= fm.closeTo)
    if (editing) return Decoration.none
    const { tags } = frontmatterFor(state, fm)
    const spec = tags.length
      ? { block: true, widget: new FrontmatterTagsWidget(tags.join('\n')) }
      : { block: true }
    return Decoration.set(Decoration.replace(spec).range(0, fm.to))
  },
)

// Full-line `%% … %%` comments (Waypoint/TOC Begin/End markers and bare flags)
// collapse in live mode like the reading view. A Begin/End PAIR reveals both its
// markers raw whenever the cursor is anywhere inside the block (so you can see and
// remove them); a bare flag / unmatched marker reveals only when the cursor is on
// its line. Block replace over the line + newline; code/math/frontmatter skipped.
const COMMENT_LINE_RE = /^\s*%%.*%%\s*$/
const COMMENT_BEGIN_RE = /^\s*%%\s*Begin\s+(\S.*?)\s*%%\s*$/i
const COMMENT_END_RE = /^\s*%%\s*End\s+(\S.*?)\s*%%\s*$/i
function collectCommentLines(state: EditorState): CommentLine[] {
  const { doc } = state
  const tree = syntaxTree(state)
  if (commentLinesCache?.doc === doc && commentLinesCache.tree === tree) {
    return commentLinesCache.value
  }

  const fmEnd = frontmatterRange(state)?.to ?? 0
  const text = docText(doc)
  const comments: CommentLine[] = []
  // A native `%%` search over the flat note visits only candidate lines; the
  // syntax-tree check for code runs only when a comment line exists.
  let hit = text.indexOf('%%', fmEnd)
  while (hit >= 0) {
    const { from, to, text: line } = doc.lineAt(hit)
    hit = text.indexOf('%%', to + 1)
    if (from < fmEnd || !COMMENT_LINE_RE.test(line)) continue
    if (overlapsCodeSyntax(state, from, to)) continue
    const b = COMMENT_BEGIN_RE.exec(line)
    const e = COMMENT_END_RE.exec(line)
    comments.push({ from, to, begin: b?.[1].toLowerCase(), end: e?.[1].toLowerCase() })
  }
  commentLinesCache = { doc, tree, value: comments }
  return comments
}

function hiddenCommentDecorations(
  doc: Text,
  comments: CommentLine[],
  reveal: boolean[],
): Range<Decoration>[] {
  const decorations: Range<Decoration>[] = []
  for (let i = 0; i < comments.length; i++) {
    if (reveal[i]) continue
    const to = Math.min(comments[i].to + 1, doc.length)
    if (to > comments[i].from) {
      decorations.push(Decoration.replace({ block: true }).range(comments[i].from, to))
    }
  }
  return decorations
}
const commentHide = EditorView.decorations.compute(['doc', 'selection'], (state) => {
  const comments = collectCommentLines(state)
  if (comments.length === 0) return Decoration.none
  const decorations = hiddenCommentDecorations(
    state.doc,
    comments,
    revealedCommentLines(state, comments),
  )
  return decorations.length > 0 ? Decoration.set(decorations, true) : Decoration.none
})

// Block math replaces whole lines, which drops a callout's line decoration, so a
// widget inside a callout carries the callout type and paints the box itself.
function enclosingCalloutType(doc: Text, from: number): string | null {
  for (let n = doc.lineAt(from).number; n >= 1; n--) {
    const text = doc.line(n).text
    if (!/^\s*>/.test(text)) return null
    const callout = CALLOUT_RE.exec(text)
    if (callout) return (callout[2] ?? '').toLowerCase()
  }
  return null
}

const blockMathRender = EditorView.decorations.compute(['doc', 'selection'], (state) => {
  const ranges = collectBlockMathRanges(state)
  if (ranges.length === 0) return Decoration.none
  const decorations: Range<Decoration>[] = []
  for (const range of ranges) {
    if (selectionIntersectsRange(state, range.from, range.to)) continue
    const widget = new MathWidget(range.tex, true, enclosingCalloutType(state.doc, range.from))
    decorations.push(Decoration.replace({ widget, block: true }).range(range.from, range.to))
  }
  return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true)
})

// GFM Table nodes (the Table Lezer extension is enabled in setup.ts). The widget
// range is line-aligned (line start .. last line end) so the block replace is
// valid even for 0-3 space indented tables. Skipped: frontmatter pseudo-tables
// (could overlap frontmatterHide) and tables nested in a blockquote/list (their
// source rendered standalone would lose context) — both need special handling.
// Only a table outside any blockquote/list qualifies, and those are direct
// children of the document, so only top-level blocks are visited.
function collectTableRanges(state: EditorState): TextRange[] {
  if (tableRangesCache?.doc === state.doc) return tableRangesCache.value
  const ranges: TextRange[] = []
  const fm = frontmatterRange(state)
  const cursor = syntaxTree(state).cursor()
  if (cursor.firstChild()) {
    do {
      if (cursor.name !== 'Table' || (fm && cursor.from < fm.to)) continue
      const line = state.doc.lineAt(cursor.from)
      const lastLine = state.doc.line(lineNumberAtEnd(state, cursor.from, cursor.to))
      ranges.push({ from: line.from, to: lastLine.to })
    } while (cursor.nextSibling())
  }
  tableRangesCache = { doc: state.doc, value: ranges }
  return ranges
}

function appDataviewEnabled(): boolean {
  return state.settings.modules?.dataview === true
}

function appTasksEnabled(): boolean {
  return state.settings.modules?.tasks === true
}

function dataviewMetadata(): DataviewIndex | null {
  return state.metadataHealth?.status === 'ready' ? getMetadata() : null
}

// The caret entering the block reveals its source. Its async subscription
// belongs to the mounted DOM and never updates a replaced source widget.
class DataviewWidget extends WidgetType {
  constructor(
    readonly query: string,
    readonly owner: LivePreviewOwner,
    readonly from: number,
    readonly metadata: DataviewIndex | null,
    readonly mode: DataviewPageMode,
    readonly editable: boolean,
    readonly resolve: ResolveIndex,
  ) {
    super()
  }
  eq(other: DataviewWidget): boolean {
    return (
      other.query === this.query &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId &&
      other.owner.vaultId === this.owner.vaultId &&
      other.from === this.from &&
      other.metadata === this.metadata &&
      other.mode === this.mode &&
      other.editable === this.editable &&
      other.resolve === this.resolve
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    div.className = 'cm-lp-dataview'
    // Block widgets inherit the editor's contenteditable. Chromium can move
    // the caret into the query fence when a result button first takes focus.
    div.contentEditable = 'false'
    div.textContent = 'Running Dataview query…'
    // WebKit can put the caret at the edge of a contenteditable=false
    // widget even when CodeMirror ignores the event. Keep the fence closed.
    div.addEventListener('mousedown', (event) => {
      if (!(event.target instanceof Element) || event.button !== 0) return
      const control = event.target.closest<HTMLElement>('button, input, a, .dv-task .task-text')
      if (!control) return
      event.preventDefault()
      control.focus({ preventScroll: true })
    })
    div.addEventListener('click', (event) => openDataviewLink(event, this.owner.groupId))

    const canWrite = () =>
      this.editable &&
      !view.state.readOnly &&
      view.state.facet(EditorView.editable) &&
      !state.editorMutationFrozen &&
      appDataviewEnabled() &&
      dataviewTeardown.has(div) &&
      // The pane can switch notes or vaults before CodeMirror replaces the DOM.
      (this.owner.vaultId === undefined ||
        (this.owner.vaultId === (state.session?.vaultId ?? null) &&
          this.owner.path === activePath(this.owner.groupId)))

    let rendered = ''
    let sort: DataviewTable | undefined
    const origin = this.owner.path
    watchDataviewPages(
      div,
      view,
      this.metadata,
      this.resolve,
      origin,
      (pages, markEmbed) => {
        const tasks = new DataviewTaskControls(!canWrite())
        const html = renderQuery(this.query, pages, origin, tasks.mark, markEmbed)
        if (html === rendered) return false
        rendered = html
        const focused = sort ? focusedDataviewHeader(div)?.cellIndex : undefined
        const calendar = captureCalendarState(div)
        div.replaceChildren(sanitizeToFragment(html))
        tasks.mount(div, canWrite, this.owner.groupId)
        mountCalendars(div, calendar)
        const table = div.querySelector<HTMLTableElement>('.dv-table-scroll > table.dv-table')
        if (table) {
          sort ??= new DataviewTable()
          sort.attach(table, focused)?.focus({ preventScroll: true })
        }

        return true
      },
      this.mode,
    )
    return div
  }
  destroy(dom: HTMLElement): void {
    unwatchDataviewPages(dom)
  }
  ignoreEvent(event: Event): boolean {
    const target = event.target
    return (
      target instanceof Element &&
      (Boolean(
        target.closest(
          'a, button.dv-sort, .dv-calendar button, .dv-task input, .dv-task .task-text, .dv-embed-preview',
        ),
      ) ||
        target.matches('.dv-table-scroll'))
    )
  }
}

const taskQueryTeardown = new WeakMap<HTMLElement, () => void>()

class TaskQueryWidget extends WidgetType {
  constructor(
    readonly query: string,
    readonly owner: LivePreviewOwner,
    readonly planner: TaskPlanner,
    readonly properties: Record<string, unknown> | undefined,
  ) {
    super()
  }
  eq(other: TaskQueryWidget): boolean {
    return (
      other.query === this.query &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId &&
      other.owner.vaultId === this.owner.vaultId &&
      other.planner === this.planner &&
      other.properties === this.properties
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = view.dom.ownerDocument.createElement('div')
    div.className = 'cm-lp-task-query'
    const dispose = mountTaskQuery(
      div,
      this.planner,
      this.query,
      this.owner.path,
      this.properties,
      false,
      () =>
        div.isConnected &&
        taskControlOwnerIsCurrent(this.owner) &&
        appTasksEnabled() &&
        !state.editorMutationFrozen &&
        !view.state.readOnly &&
        view.state.facet(EditorView.editable),
    )
    // Results can resize in response to vault edits without a CM transaction.
    const resize =
      typeof ResizeObserver === 'undefined'
        ? undefined
        : new ResizeObserver(() => view.requestMeasure())
    resize?.observe(div)
    taskQueryTeardown.set(div, () => {
      resize?.disconnect()
      dispose()
    })
    return div
  }
  destroy(dom: HTMLElement): void {
    taskQueryTeardown.get(dom)?.()
    taskQueryTeardown.delete(dom)
  }
  ignoreEvent(event: Event): boolean {
    return (
      event.target instanceof Element &&
      Boolean(event.target.closest('button, a, input, select, textarea'))
    )
  }
}

// The same block can move, or CodeMirror can reuse its DOM for an equivalent
// widget. Only the currently mounted button may finish a lazy Pele render.
const mountedDiagrams = new WeakSet<HTMLElement>()

class MermaidWidget extends WidgetType {
  constructor(
    readonly source: string,
    readonly calloutType: string | null,
  ) {
    super()
  }
  eq(other: MermaidWidget): boolean {
    return this.source === other.source && this.calloutType === other.calloutType
  }
  toDOM(view: EditorView): HTMLElement {
    const doc = view.dom.ownerDocument
    const button = doc.createElement('button')
    button.type = 'button'
    button.className = 'cm-lp-mermaid'
    if (this.calloutType) button.classList.add('cm-lp-callout', `cm-lp-callout-${this.calloutType}`)
    button.title = 'Edit Mermaid diagram source'
    button.onclick = () => {
      const start = view.state.doc.lineAt(view.posAtDOM(button))
      const anchor = view.state.doc.line(start.number + 1).from
      view.dispatch({ selection: { anchor }, scrollIntoView: true })
      view.focus()
    }
    const code = doc.createElement('code')
    code.textContent = this.source
    button.append(code)
    mountedDiagrams.add(button)
    void this.render(view, button, code)
    return button
  }
  private async render(view: EditorView, button: HTMLElement, code: HTMLElement): Promise<void> {
    // Lazy on purpose: a static import would load every Pele diagram type with the editor.
    const engine = await import('@opal/diagrams').catch(() => null)
    if (!engine || !mountedDiagrams.has(button)) return
    const image = button.ownerDocument.createElement('img')
    image.className = 'mermaid-diagram'
    image.alt = `Mermaid diagram: ${this.source.trim()}`
    try {
      const { svg, width, height } = engine.renderDiagram(this.source)
      image.width = Math.ceil(width)
      image.height = Math.ceil(height)
      // Like Reading View, isolate the SVG from the document, even for trusted Pele output.
      image.src = `data:image/svg+xml,${encodeURIComponent(svg)}`
    } catch {
      return // Unsupported or invalid syntax stays visible as literal source.
    }
    image.onerror = () => {
      if (!mountedDiagrams.has(button)) return
      button.replaceChildren(code)
      view.requestMeasure()
    }
    button.replaceChildren(image)
    view.requestMeasure()
  }
  destroy(dom: HTMLElement): void {
    mountedDiagrams.delete(dom)
    dom.onclick = null
  }
}

// One coherent snapshot per note: every mounted query, including offscreen
// ones, requests the same projection. Inline values and any whole-note
// candidate (tables, fields) need full pages.
const pageModes = new WeakMap<CodeFenceRange[], DataviewPageMode>()

function previewPageMode(doc: Text, ranges: CodeFenceRange[]): DataviewPageMode {
  const cached = pageModes.get(ranges)
  if (cached) return cached
  const full =
    hasInlineDataviewCandidate(docText(doc)) ||
    ranges.some(
      ({ preview }) => preview?.kind === 'dataview' && queryPageMode(preview.source) === 'full',
    )
  const mode = full ? 'full' : 'fields'
  pageModes.set(ranges, mode)
  return mode
}

function codeQueryRender(resolveOwner: LivePreviewOwnerResolver): Extension {
  return EditorView.decorations.compute(
    [
      'doc',
      'selection',
      vaultTreeRevision,
      dataviewRevision,
      taskRevision,
      EditorState.readOnly,
      EditorView.editable,
    ],
    (editor) => {
      const dataview = appDataviewEnabled()
      const planner = appTasksEnabled() ? getTaskPlanner() : null
      if (!dataview && !planner) return Decoration.none
      const owner = resolveOwner()
      if (!owner) return Decoration.none
      const editable = !editor.readOnly && editor.facet(EditorView.editable)
      const fm = planner ? frontmatterRange(editor) : null
      const decorations: Range<Decoration>[] = []
      const ranges = collectCodeFenceRanges(editor)
      for (const range of ranges) {
        if (!range.preview || range.preview.kind === 'mermaid' || range.closeFrom === undefined)
          continue
        const { kind, source } = range.preview
        const to = editor.doc.lineAt(range.closeFrom).to
        if (selectionIntersectsRange(editor, range.openFrom, to)) continue
        let widget: WidgetType
        if (kind === 'dataview' && dataview) {
          widget = new DataviewWidget(
            source,
            owner,
            range.openFrom,
            dataviewMetadata(),
            previewPageMode(editor.doc, ranges),
            editable,
            resolveIndexForTree(vaultTree()),
          )
        } else if (kind === 'tasks' && planner) {
          const properties = fm ? frontmatterFor(editor, fm).properties : undefined
          widget = new TaskQueryWidget(source, owner, planner, properties)
        } else continue
        decorations.push(Decoration.replace({ widget, block: true }).range(range.openFrom, to))
      }
      return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true)
    },
  )
}

// Replace each GFM table with a rendered widget; the caret inside reveals raw
// source.
function tableRender(resolveOwner: LivePreviewOwnerResolver): Extension {
  return EditorView.decorations.compute(
    ['doc', 'selection', vaultTreeRevision, dataviewRevision],
    (edState) => {
      const owner = resolveOwner()
      if (!owner) return Decoration.none
      const ranges = collectTableRanges(edState)
      if (ranges.length === 0) return Decoration.none
      const { indexVersion } = state
      const resolve = resolveIndexForTree(vaultTree())
      const decorations: Range<Decoration>[] = []
      for (const r of ranges) {
        if (selectionIntersectsRange(edState, r.from, r.to)) continue
        const source = edState.doc.sliceString(r.from, r.to)
        const metadata =
          appDataviewEnabled() && hasInlineDataviewCandidate(source)
            ? dataviewMetadata()
            : undefined
        decorations.push(
          Decoration.replace({
            widget: new TableWidget(
              source,
              owner.path,
              owner.groupId,
              indexVersion,
              resolve,
              metadata,
            ),
            block: true,
          }).range(r.from, r.to),
        )
      }
      return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true)
    },
  )
}

// Collapse a fenced block's ``` lines so live mode shows just the highlighted code
// in a padded box (Obsidian-style), revealed while the cursor is anywhere in the
// block (so the markers are editable). inclusiveEnd/inclusiveStart:false stop the
// fence's block replace from swallowing the adjacent code line's background. FACET.
// Fenced code only occurs directly inside these containers. Pruning every other
// subtree keeps the per-keystroke walk proportional to blocks, not inline nodes.
const FENCE_CONTAINERS: Record<string, true> = {
  Document: true,
  Blockquote: true,
  BulletList: true,
  OrderedList: true,
  ListItem: true,
}

function collectCodeFenceRanges(state: EditorState): CodeFenceRange[] {
  const { doc } = state
  const tree = syntaxTree(state)
  if (codeFenceRangesCache?.doc === doc && codeFenceRangesCache.tree === tree) {
    return codeFenceRangesCache.value
  }

  const ranges: CodeFenceRange[] = []
  const fm = frontmatterRange(state)
  tree.iterate({
    enter: (node) => {
      if (node.name !== 'FencedCode') return Object.hasOwn(FENCE_CONTAINERS, node.name)
      const startLine = doc.lineAt(node.from).number
      const open = doc.line(startLine)
      if (fm && open.from < fm.to) return false
      const info = node.node.getChild('CodeInfo')
      const language = info ? doc.sliceString(info.from, info.to).trim() : ''
      let kind: 'dataview' | 'tasks' | 'mermaid' | undefined
      if (DATAVIEW_INFO_RE.test(language)) kind = 'dataview'
      else if (/^(?:opal-)?mermaid(?:\s|$)/i.test(language)) kind = 'mermaid'
      else if (TASKS_INFO_RE.test(language)) kind = 'tasks'
      if (kind === 'mermaid' || kind === 'tasks') {
        // Lezer doesn't recognize Obsidian comments. A commented example must
        // never mount an interactive block, even if it is a valid Lezer fence.
        const uncommented = uncommentedLines(doc)
        if (uncommented && uncommented[startLine - 1] !== open.text) kind = undefined
      }
      const hideDelimiters = /^\s*(`{3,}|~{3,})/.test(open.text)
      if (!hideDelimiters && !kind) return false

      const range: CodeFenceRange = {
        from: node.from,
        to: node.to,
        openFrom: open.from,
        openTo: Math.min(open.to + 1, doc.length),
        hideDelimiters,
      }
      const closingMark = node.node.lastChild
      if (closingMark?.name === 'CodeMark' && closingMark.from !== node.from) {
        const close = doc.lineAt(closingMark.from)
        range.closeFrom = close.from
        range.closeTo = Math.min(close.to + 1, doc.length)
        if (kind) {
          // CodeText excludes container markers while keeping block newlines.
          const source = node.node
            .getChildren('CodeText')
            .map(({ from, to }) => doc.sliceString(from, to))
            .join('')
          range.preview = { kind, source }
        }
      }
      ranges.push(range)
      return false
    },
  })
  codeFenceRangesCache = { doc, tree, value: ranges }
  return ranges
}

const dataviewRevision = StateField.define<number>({
  create: () => 0,
  update(revision, tr) {
    if (
      tr.effects.some((effect) => effect.is(dataviewConfigurationChanged)) ||
      // The background parser extends the tree when scrolling in long notes.
      (!tr.docChanged && syntaxTree(tr.startState) !== syntaxTree(tr.state))
    )
      return revision + 1
    return revision
  },
})

const taskRevision = StateField.define<number>({
  create: () => 0,
  update(revision, tr) {
    return tr.effects.some((effect) => effect.is(tasksConfigurationChanged))
      ? revision + 1
      : revision
  },
})

const diagramsEnabled = StateField.define<boolean>({
  create: () => state.settings.modules?.diagrams === true,
  update(enabled, tr) {
    return tr.effects.some((effect) => effect.is(diagramsConfigurationChanged))
      ? state.settings.modules?.diagrams === true
      : enabled
  },
})

const codeFenceRender = EditorView.decorations.compute(
  ['doc', 'selection', dataviewRevision, taskRevision, diagramsEnabled],
  (editor) => {
    const decorations: Range<Decoration>[] = []
    const diagrams = editor.field(diagramsEnabled)
    for (const range of collectCodeFenceRanges(editor)) {
      if (diagrams && range.preview?.kind === 'mermaid' && range.closeFrom !== undefined) {
        const to = editor.doc.lineAt(range.closeFrom).to
        if (selectionIntersectsRange(editor, range.openFrom, to)) continue
        const widget = new MermaidWidget(
          range.preview.source,
          enclosingCalloutType(editor.doc, range.openFrom),
        )
        decorations.push(Decoration.replace({ widget, block: true }).range(range.openFrom, to))
        continue
      }
      if (!range.hideDelimiters) continue
      if (range.preview?.kind === 'dataview' && appDataviewEnabled()) continue
      if (range.preview?.kind === 'tasks' && appTasksEnabled() && getTaskPlanner()) continue
      if (editor.selection.ranges.some((r) => r.from <= range.to && r.to >= range.from)) continue
      decorations.push(
        Decoration.replace({ block: true, inclusiveEnd: false }).range(
          range.openFrom,
          range.openTo,
        ),
      )
      if (range.closeFrom !== undefined && range.closeTo !== undefined) {
        decorations.push(
          Decoration.replace({ block: true, inclusiveStart: false }).range(
            range.closeFrom,
            range.closeTo,
          ),
        )
      }
    }
    return decorations.length > 0 ? Decoration.set(decorations, true) : Decoration.none
  },
)

// Bumped by EditorPane when a new vault tree snapshot is published, so decorations
// that resolve links recompute even when the document and selection are unchanged
// (a note restored before discovery finished must not keep its links unresolved).
const vaultTreeRevision = StateField.define<number>({
  create: () => 0,
  update: (revision, tr) =>
    tr.effects.some((effect) => effect.is(vaultTreeChanged)) ? revision + 1 : revision,
})

// The Live Preview extension. Add it (via a Compartment) only in 'live' mode.
// The root class switches markdown token colors to prose styling (livePreview.css).
export function livePreview(resolveOwner: LivePreviewOwnerResolver): Extension {
  return [
    EditorView.editorAttributes.of({ class: 'cm-live-preview' }),
    vaultTreeRevision,
    dataviewRevision,
    taskRevision,
    livePreviewPlugin(resolveOwner),
    editorFocused,
    trackFocus,
    frontmatterHide,
    commentHide,
    diagramsEnabled,
    codeFenceRender,
    blockMathRender,
    codeQueryRender(resolveOwner),
    tableRender(resolveOwner),
  ]
}
