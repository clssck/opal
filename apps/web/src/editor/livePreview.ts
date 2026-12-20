import './livePreview.css'
import { syntaxTree } from '@codemirror/language'
import type { EditorState, Extension, Line, Range, Text } from '@codemirror/state'
import { StateEffect, StateField } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { cellOffset } from '@opal/core/tables'
import { statusFromChar, type TaskStatus } from '@opal/core/tasks'
import DOMPurify from 'dompurify'
import katex from 'katex'
import { runQuery } from '../dataview'
import { renderDocument } from '../markdown'
import { extensionOf, IMAGE_MIME_TYPES, isImagePath } from '../markdown/util'
import { frontmatterTags, parseFrontmatter } from '../metadata/parse'
import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import {
  getAdapter,
  getMetadata,
  openFile,
  openFileAtHeading,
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
import { vaultTreeChanged } from './setup'

type SyntaxNodeRef = Parameters<Parameters<ReturnType<typeof syntaxTree>['iterate']>[0]['enter']>[0]

export interface LivePreviewOwner {
  groupId: string
  path: string
}

export type LivePreviewOwnerResolver = () => LivePreviewOwner | null

// Obsidian-style Live Preview. A ViewPlugin walks the Lezer markdown tree (plus
// a regex pass for the constructs CommonMark does not parse: [[wikilinks]],
// ==highlights==, and ~~strikethrough~~) over the VISIBLE ranges only, emitting
// decorations that hide formatting marks and style the rendered content. A line
// touched by any selection range is "active": its marks are revealed (raw) so it
// stays editable, while styling marks still apply. Decorations rebuild only on
// document / viewport / selection changes, so typing stays smooth.

// An atomic widget standing in for a wikilink: shows the alias-or-basename and
// hides the brackets/target. Replaced inline only on non-active lines.
class WikilinkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly target: string,
    readonly owner: LivePreviewOwner,
    readonly resolved: string | null,
  ) {
    super()
  }
  eq(other: WikilinkWidget): boolean {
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

// A checkbox standing in for a "[ ]"/"[x]" task marker. Hover/focus opens the
// shared exact-status palette; direct clicks are consumed so the editor does not
// move the cursor or reveal the raw task marker.
const taskWidgetDetachers = new WeakMap<HTMLElement, () => void>()

class TaskWidget extends WidgetType {
  constructor(
    readonly status: TaskStatus,
    readonly owner: LivePreviewOwner,
  ) {
    super()
  }
  eq(other: TaskWidget): boolean {
    return (
      other.status === this.status &&
      other.owner.path === this.owner.path &&
      other.owner.groupId === this.owner.groupId
    )
  }
  toDOM(): HTMLElement {
    const el = document.createElement('span')
    el.className = 'cm-lp-task'
    el.dataset.status = this.status
    const detach = attachTaskStatusMenu(el, () => {
      if (!el.isConnected) return null
      const editorView = EditorView.findFromDOM(el)
      if (!editorView) return null
      const pos = editorView.posAtDOM(el)
      return taskStatusMenuTarget(
        this.owner.path,
        editorView.state.doc.lineAt(pos).number - 1,
        this.status,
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
    el.innerHTML = katex.renderToString(this.tex, {
      throwOnError: false,
      displayMode: this.displayMode,
    })
    return el
  }
  ignoreEvent(): boolean {
    return false
  }
}

// A rendered GFM table. renderDocument() returns sanitized HTML identical to the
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
  ) {
    super()
  }
  eq(other: TableWidget): boolean {
    return (
      other.src === this.src &&
      other.fromPath === this.fromPath &&
      other.groupId === this.groupId &&
      other.indexVersion === this.indexVersion &&
      other.resolve === this.resolve
    )
  }
  toDOM(view: EditorView): HTMLElement {
    const div = document.createElement('div')
    div.className = 'cm-lp-table'
    const resolve = this.resolve
    div.innerHTML = renderDocument(this.src, {
      resolve,
      fromPath: this.fromPath,
      images: new Map<string, string>(),
      lineOffset: 0,
    })
    div.addEventListener('click', (e) => {
      const tgt = e.target
      if (!(tgt instanceof Element)) return
      const link = tgt.closest('a')
      if (link && !link.matches('.internal-link')) return
      if (link) {
        e.preventDefault()
        const path = link.getAttribute('data-path')
        const full = link.getAttribute('data-target') ?? ''
        const hash = full.indexOf('#')
        const anchor = hash >= 0 ? full.slice(hash + 1).trim() || null : null
        if (path) void openFileAtHeading(path, anchor, this.groupId)
        return
      }
      const tag = tgt.closest('.tag[data-tag]')
      if (tag instanceof HTMLElement) {
        e.preventDefault()
        const name = tag.getAttribute('data-tag')
        if (name) {
          setOverlay('search', true)
          requestAnimationFrame(() => {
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

  ignoreEvent(): boolean {
    return state.settings.modules.tables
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
        requestAnimationFrame(() => {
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
// Standard markdown links/images [t](url) / ![a](url): collected (not styled —
// live mode shows them raw) so a "#frag" in the destination is not pilled as a
// tag, matching the reading view (its link rule consumes the destination).
const MD_LINK = /!?\[(?:\\.|[^\]\\\n])*\](\([^)\n]*\))/g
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

// Task item: indent, list marker, then a "[ ]"/"[x]" checkbox followed by space.
const TASK_RE = /^([ \t>]*)((?:[-*+]|\d+[.)])\s+)\[([ xX/-])\]\s/
const TASK_DUE = /📅\s*(\d{4}-\d{2}-\d{2})/u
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
}

let frontmatterRangeCache: { doc: Text; value: FrontmatterRange } | null = null
let blockMathRangesCache: {
  doc: Text
  tree: SyntaxTreeSnapshot
  value: BlockMathRange[]
} | null = null
let commentLinesCache: { doc: Text; tree: SyntaxTreeSnapshot; value: CommentLine[] } | null = null
let dataviewBlocksCache: { doc: Text; value: DataviewBlock[] } | null = null
let tableRangesCache: { doc: Text; value: TextRange[] } | null = null
let codeFenceRangesCache: {
  doc: Text
  tree: SyntaxTreeSnapshot
  value: CodeFenceRange[]
} | null = null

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

let frontmatterTagsCache: { text: string; value: string[] } | null = null

// Tags from the leading frontmatter block, cached by its source text so cursor
// moves (selection-only updates) don't reparse the YAML.
function frontmatterTagsFor(state: EditorState, fm: NonNullable<FrontmatterRange>): string[] {
  const text = state.doc.sliceString(0, fm.to)
  if (frontmatterTagsCache?.text === text) return frontmatterTagsCache.value
  const value = frontmatterTags(parseFrontmatter(text).data)
  frontmatterTagsCache = { text, value }
  return value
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
          : new WikilinkWidget(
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
    const open = mdLink[0].length - mdLink[1].length
    const matchStart = from + mdLink.index
    linkRanges.push({ from: matchStart + open, to: matchStart + mdLink[0].length })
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
// Per-line pass for task items: hide the list marker, swap "[ ]"/"[x]" for a
// checkbox widget, and strike a checked line. Active lines and checkboxes inside
// code spans are left raw.
function scanTasks(
  view: EditorView,
  from: number,
  to: number,
  isActive: (pos: number) => boolean,
  replaces: PendingReplace[],
  marks: Range<Decoration>[],
  protectedRanges: TextRange[],
  owner: LivePreviewOwner | null,
): void {
  if (!owner) return
  const { doc } = view.state
  const overlapsCode = (s: number, e: number): boolean => rangesOverlap(s, e, protectedRanges)
  const lastLine = doc.lineAt(to).number
  for (let n = doc.lineAt(from).number; n <= lastLine; n++) {
    const line = doc.line(n)
    const m = TASK_RE.exec(line.text)
    if (!m) continue
    const indentLen = (m[1] ?? '').length
    const markerFrom = line.from + indentLen + (m[2] ?? '').length
    const markerTo = markerFrom + 3
    if (isActive(line.from) || overlapsCode(markerFrom, markerTo)) continue
    const status = statusFromChar(m[3])
    replaces.push({ from: line.from + indentLen, to: markerFrom, deco: HIDE })
    replaces.push({
      from: markerFrom,
      to: markerTo,
      deco: Decoration.replace({ widget: new TaskWidget(status, owner) }),
    })
    if (status === 'done') marks.push(taskDoneLine.range(line.from))
    else if (status === 'cancelled') marks.push(taskCancelledLine.range(line.from))
    else {
      const due = TASK_DUE.exec(line.text)
      if (due && due[1] < new Date().toLocaleDateString('en-CA'))
        marks.push(taskOverdueLine.range(line.from))
    }
  }
}

function buildDecorations(
  view: EditorView,
  resolveOwner: LivePreviewOwnerResolver,
  active = activeLines(view),
): DecorationSet {
  const { state } = view
  const owner = resolveOwner()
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
    // the codeFenceHide facet (revealed raw when the cursor is in the block).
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

  const handleInlineCode = (node: SyntaxNodeRef, name: string): void => {
    if (name === 'InlineCode') protectedRanges.push({ from: node.from, to: node.to })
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
    const mark = state.doc.sliceString(node.from, node.to)
    if (mark !== '-' && mark !== '*' && mark !== '+') return
    if (isActive(node.from)) return
    // Leave task items ("- [ ]") raw so the checkbox text is preserved.
    if (/^\s\[[ xX/-]\]/.test(state.doc.sliceString(node.to, node.to + 4))) return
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
    handleInlineCode(node, name)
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
    scanInline(view, from, to, isActive, replaces, marks, protectedRanges, owner)
    scanTasks(view, from, to, isActive, replaces, marks, protectedRanges, owner)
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
      constructor(view: EditorView) {
        this.active = activeLines(view)
        this.tree = syntaxTree(view.state)
        this.decorations = buildDecorations(view, resolveOwner, this.active)
      }
      update(update: ViewUpdate): void {
        if (
          update.docChanged ||
          update.viewportChanged ||
          update.startState.field(vaultTreeRevision) !== update.state.field(vaultTreeRevision)
        ) {
          this.active = activeLines(update.view)
          this.tree = syntaxTree(update.state)
          this.decorations = buildDecorations(update.view, resolveOwner, this.active)
          return
        }
        if (!update.selectionSet) return

        const active = activeLines(update.view)
        const tree = syntaxTree(update.state)
        const shouldRebuild =
          tree !== this.tree ||
          !sameNumberSet(
            visibleActiveLines(update.view, active),
            visibleActiveLines(update.view, this.active),
          )
        this.tree = tree
        this.active = active
        if (shouldRebuild)
          this.decorations = buildDecorations(update.view, resolveOwner, this.active)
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
    const tags = frontmatterTagsFor(state, fm)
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

interface DataviewBlock {
  from: number
  to: number
  query: string
}

// Find dataview fenced blocks (``` or ~~~ fences, up to 3-space indent, case-
// insensitive info string) and capture their query text. A case-insensitive
// search over the flat note finds the candidate opener lines.
const DATAVIEW_OPEN = /^ {0,3}(`{3,}|~{3,})[ \t]*dataview[ \t]*$/i
const DATAVIEW_WORD = /dataview/gi

function collectDataviewBlocks(state: EditorState): DataviewBlock[] {
  const doc = state.doc
  if (dataviewBlocksCache?.doc === doc) return dataviewBlocksCache.value

  const blocks: DataviewBlock[] = []
  const text = docText(doc)
  DATAVIEW_WORD.lastIndex = 0
  for (let m = DATAVIEW_WORD.exec(text); m; m = DATAVIEW_WORD.exec(text)) {
    const open = doc.lineAt(m.index)
    DATAVIEW_WORD.lastIndex = open.to + 1
    const fence = DATAVIEW_OPEN.exec(open.text)?.[1]
    if (!fence) continue
    const close = new RegExp(`^ {0,3}${fence[0]}{${fence.length},}[ \\t]*$`)
    const parts: string[] = []
    let lineTo = open.to
    let closed = false
    for (const lines = doc.iterLines(open.number + 1); !lines.next().done;) {
      lineTo += 1 + lines.value.length
      if (close.test(lines.value)) {
        closed = true
        break
      }
      parts.push(lines.value)
    }
    // An unterminated block swallows the rest of the note, as in the parser.
    if (!closed) break
    blocks.push({ from: open.from, to: lineTo, query: parts.join('\n') })
    DATAVIEW_WORD.lastIndex = lineTo + 1
  }
  dataviewBlocksCache = { doc, value: blocks }
  return blocks
}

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

// A rendered ```dataview block. The result loads async and is injected
// (sanitized — it embeds note-controlled field values); the caret entering the
// block reveals the raw query. Re-renders on index change (other notes edited),
// with a render token so a stale async result can't clobber a newer render.
const dataviewRenderedHtml = new WeakMap<HTMLElement, string>()

class DataviewWidget extends WidgetType {
  private unsub?: () => void
  private token = 0
  constructor(
    readonly query: string,
    readonly groupId: string,
  ) {
    super()
  }
  eq(other: DataviewWidget): boolean {
    return other.query === this.query && other.groupId === this.groupId
  }
  private async render(div: HTMLElement): Promise<void> {
    const t = ++this.token
    div.className = 'cm-lp-dataview'
    if (!div.hasChildNodes()) div.textContent = '\u2026'
    const md = getMetadata()
    if (!md) {
      div.textContent = 'Dataview: index unavailable'
      return
    }
    try {
      const result = runQuery(this.query, await md.pages())
      if (t !== this.token) return
      if (result.ok) {
        const html = DOMPurify.sanitize(result.html, { ADD_TAGS: ['eq', 'eqn'] })
        if (html !== dataviewRenderedHtml.get(div)) {
          dataviewRenderedHtml.set(div, html)
          div.innerHTML = html
        }
      } else {
        dataviewRenderedHtml.delete(div)
        div.classList.add('cm-lp-dataview-error')
        div.textContent = result.error
      }
    } catch {
      if (t === this.token) {
        dataviewRenderedHtml.delete(div)
        div.classList.add('cm-lp-dataview-error')
        div.textContent = 'Dataview query failed'
      }
    }
  }
  toDOM(): HTMLElement {
    const div = document.createElement('div')
    div.addEventListener('click', (e) => {
      const tgt = e.target
      if (!(tgt instanceof HTMLElement)) return
      const a = tgt.closest('a.internal-link')
      if (!a) return
      e.preventDefault()
      const path = a.getAttribute('data-path')
      if (path) void openFile(path, { groupId: this.groupId })
    })
    void this.render(div)
    this.unsub = getMetadata()?.onChange(() => void this.render(div))
    return div
  }
  destroy(): void {
    this.unsub?.()
    this.unsub = undefined
  }
  ignoreEvent(): boolean {
    return false
  }
}

function dataviewRender(resolveOwner: LivePreviewOwnerResolver): Extension {
  return EditorView.decorations.compute(['doc', 'selection'], (state) => {
    const owner = resolveOwner()
    if (!owner) return Decoration.none
    const blocks = collectDataviewBlocks(state)
    if (blocks.length === 0) return Decoration.none
    const decorations: Range<Decoration>[] = []
    for (const b of blocks) {
      if (selectionIntersectsRange(state, b.from, b.to)) continue
      decorations.push(
        Decoration.replace({
          widget: new DataviewWidget(b.query, owner.groupId),
          block: true,
        }).range(b.from, b.to),
      )
    }
    return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true)
  })
}

// Replace each GFM table with a rendered widget; the caret inside reveals raw
// source.
function tableRender(resolveOwner: LivePreviewOwnerResolver): Extension {
  return EditorView.decorations.compute(['doc', 'selection', vaultTreeRevision], (edState) => {
    const owner = resolveOwner()
    if (!owner) return Decoration.none
    const ranges = collectTableRanges(edState)
    if (ranges.length === 0) return Decoration.none
    const { indexVersion } = state
    const resolve = resolveIndexForTree(vaultTree())
    const decorations: Range<Decoration>[] = []
    for (const r of ranges) {
      if (selectionIntersectsRange(edState, r.from, r.to)) continue
      decorations.push(
        Decoration.replace({
          widget: new TableWidget(
            edState.doc.sliceString(r.from, r.to),
            owner.path,
            owner.groupId,
            indexVersion,
            resolve,
          ),
          block: true,
        }).range(r.from, r.to),
      )
    }
    return decorations.length === 0 ? Decoration.none : Decoration.set(decorations, true)
  })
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
  tree.iterate({
    enter: (node) => {
      if (node.name !== 'FencedCode') return Object.hasOwn(FENCE_CONTAINERS, node.name)
      const startLine = doc.lineAt(node.from).number
      const open = doc.line(startLine)
      if (/^\s*(`{3,}|~{3,})\s*dataview\b/i.test(open.text)) return false
      const opener = /^\s*(`{3,}|~{3,})/.exec(open.text)
      if (!opener) return false

      const range: CodeFenceRange = {
        from: node.from,
        to: node.to,
        openFrom: open.from,
        openTo: Math.min(open.to + 1, doc.length),
      }
      const endLine = lineNumberAtEnd(state, node.from, node.to)
      const close = doc.line(endLine)
      if (
        endLine !== startLine &&
        new RegExp(`^\\s*${opener[1][0]}{${opener[1].length},}\\s*$`).test(close.text)
      ) {
        range.closeFrom = close.from
        range.closeTo = Math.min(close.to + 1, doc.length)
      }
      ranges.push(range)
      return false
    },
  })
  codeFenceRangesCache = { doc, tree, value: ranges }
  return ranges
}

const codeFenceHide = EditorView.decorations.compute(['doc', 'selection'], (state) => {
  const decorations: Range<Decoration>[] = []
  for (const range of collectCodeFenceRanges(state)) {
    if (state.selection.ranges.some((r) => r.from <= range.to && r.to >= range.from)) continue
    decorations.push(
      Decoration.replace({ block: true, inclusiveEnd: false }).range(range.openFrom, range.openTo),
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
})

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
    livePreviewPlugin(resolveOwner),
    editorFocused,
    trackFocus,
    frontmatterHide,
    commentHide,
    codeFenceHide,
    blockMathRender,
    dataviewRender(resolveOwner),
    tableRender(resolveOwner),
  ]
}
