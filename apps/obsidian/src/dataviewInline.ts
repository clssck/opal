import { syntaxTree, syntaxTreeAvailable } from '@codemirror/language'
import { StateEffect } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from '@codemirror/view'
import { evaluateInline, inlineValue, type DvPage } from '@opal/core/dataview'
import { inlineFieldRanges } from '@opal/core/metadata'
import {
  type App,
  editorInfoField,
  editorLivePreviewField,
  MarkdownRenderChild,
  type MarkdownSectionInformation,
} from 'obsidian'
import {
  escapedAt,
  inlineCodeSpans,
  inlineExpression,
  sourceInlineFields,
} from './dataviewInlineSource'
import {
  appendDataviewCell,
  cancelDataviewEmbeds,
  mountDataviewEmbeds,
  openDataviewLink,
  prepareDataviewEmbeds,
} from './dataviewRender'

type InlineValue = { expression: string } | { key: string; value: string; hidden: boolean }

function renderInline(
  doc: Document,
  part: InlineValue,
  pages: readonly DvPage[] | undefined,
  origin: string,
): HTMLElement {
  const result = doc.createElement('span')
  result.className = 'opal-dataview-inline'
  if (!('expression' in part)) result.classList.add('opal-dataview-inline-field')
  if (!pages) {
    result.classList.add('opal-dataview-status')
    result.textContent = 'Indexing notes…'
    return result
  }
  try {
    if ('expression' in part) {
      appendDataviewCell(result, evaluateInline(part.expression, pages, origin), true)
    } else {
      if (!part.hidden) result.createSpan({ cls: 'opal-dataview-inline-key', text: part.key })
      appendDataviewCell(
        result.createSpan({ cls: 'opal-dataview-inline-value' }),
        inlineValue(part.value, pages, origin),
        true,
      )
    }
  } catch (error) {
    result.classList.add('opal-dataview-error')
    result.textContent =
      error instanceof Error ? `Dataview: ${error.message}` : 'Dataview query failed.'
  }
  return result
}

// Only note embeds change after insertion; compare them using their pre-read markup.
const embedSignatures = new WeakMap<Node, string>()

function replaceInline(app: App, parent: HTMLElement, result: HTMLElement, origin: string) {
  const embeds = prepareDataviewEmbeds(app, result, origin)
  const previous = parent.firstChild
  const previousSignature = previous && embedSignatures.get(previous)
  const signature = embeds || previousSignature ? result.outerHTML : undefined
  if (previousSignature ? previousSignature === signature : previous?.isEqualNode(result)) return
  if (embeds) embedSignatures.set(result, signature!)
  const focus = parent.ownerDocument.activeElement
  const link =
    focus?.matches('a') && parent.contains(focus)
      ? [...parent.querySelectorAll('a')].indexOf(focus as HTMLAnchorElement)
      : -1
  parent.replaceChildren(result)
  if (embeds) void mountDataviewEmbeds(app, parent, embeds)
  if (link >= 0) {
    const next = result.querySelectorAll('a')[link]
    if (next) next.focus({ preventScroll: true })
    else {
      parent.tabIndex = -1
      parent.focus({ preventScroll: true })
    }
  }
}

const taskQuery = '.block-language-tasks, .opal-task-query'
const skipReading = `pre, code, script, style, textarea, .math, .opal-dataview, .opal-dataview-reading, .dataview, ${taskQuery}`
const blockReading =
  'p, li, ul, ol, blockquote, div, table, thead, tbody, tr, td, th, h1, h2, h3, h4, h5, h6, br, hr'

function sectionSource(info: MarkdownSectionInformation | null): string | undefined {
  if (!info) return
  const lines = info.text.split('\n')
  if (info.lineEnd < lines.length && lines.length > info.lineEnd - info.lineStart + 1)
    return lines.slice(info.lineStart, info.lineEnd + 1).join('\n')
  return info.text
}

interface ReadingPart {
  host: HTMLElement
  part: InlineValue
  original: DocumentFragment
}

/** Find runs of rendered Markdown text without crossing blocks or code/embeds. */
function readingTextRuns(root: HTMLElement): Text[][] {
  const runs: Text[][] = []
  let run: Text[] = []
  const flush = () => {
    if (run.length) runs.push(run)
    run = []
  }
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      run.push(node as Text)
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element
      if (el !== root && el.matches(skipReading)) {
        flush()
        return
      }
      const boundary = el.matches(blockReading)
      if (boundary) flush()
      for (const child of el.childNodes) walk(child)
      if (boundary) flush()
    }
  }
  walk(root)
  flush()
  return runs
}

export class ReadingInline extends MarkdownRenderChild {
  private rendered = false

  static mount(
    app: App,
    root: HTMLElement,
    section: MarkdownSectionInformation | null,
    origin: () => string,
  ) {
    if (root.closest(skipReading)) return
    const parts: ReadingPart[] = []
    const doc = root.ownerDocument
    const source = sectionSource(section)
    const fields = source === undefined ? undefined : sourceInlineFields(source)
    const queries =
      source === undefined
        ? undefined
        : new Set(
            inlineCodeSpans(source).flatMap(({ expression }) =>
              expression === undefined ? [] : [expression],
            ),
          )
    if (fields?.size) {
      for (const nodes of readingTextRuns(root)) {
        const text = nodes.map((node) => node.data).join('')
        const replacements = []
        for (const part of inlineFieldRanges(text)) {
          const slot = `${part.hidden ? '(' : '['}${part.key}`
          const value = fields.get(slot)?.shift()
          if (value !== undefined) replacements.push({ ...part, value })
        }
        // Work backwards to keep the surviving text-node offsets valid.
        for (const { from, to, ...part } of replacements.reverse()) {
          const range = doc.createRange()
          let position = 0
          for (const node of nodes) {
            const length = node.length
            if (from >= position && from < position + length) range.setStart(node, from - position)
            if (to > position && to <= position + length) {
              range.setEnd(node, to - position)
              break
            }
            position += length
          }
          const common = range.commonAncestorContainer
          if (
            (common.nodeType === Node.ELEMENT_NODE
              ? (common as Element)
              : common.parentElement
            )?.closest('a')
          )
            continue
          const host = doc.createElement('span')
          host.className = 'opal-dataview-reading'
          const original = range.extractContents()
          range.insertNode(host)
          host.append(original)
          parts.push({ host, part, original })
        }
      }
    }
    for (const code of root.querySelectorAll('code')) {
      if (code.closest(`pre, a, .opal-dataview, .opal-dataview-reading, .dataview, ${taskQuery}`))
        continue
      const expression = inlineExpression(code.textContent ?? '')
      if (!expression || (queries && !queries.has(expression))) continue
      const host = doc.createElement('span')
      host.className = 'opal-dataview-reading'
      code.replaceWith(host)
      host.append(code)
      parts.push({ host, part: { expression }, original: doc.createDocumentFragment() })
    }
    if (parts.length) return new ReadingInline(app, root, origin, parts)
  }

  private constructor(
    private readonly app: App,
    root: HTMLElement,
    private readonly origin: () => string,
    private readonly parts: ReadingPart[],
  ) {
    super(root)
    for (const { host } of parts) {
      const open = (event: MouseEvent) => {
        if (this.rendered) openDataviewLink(app, host, event)
      }
      this.registerDomEvent(host, 'click', open)
      this.registerDomEvent(host, 'auxclick', open)
    }
    this.register(() => this.render(false, undefined))
  }

  render(enabled: boolean, pages: readonly DvPage[] | undefined) {
    if (!enabled) {
      if (this.rendered) for (const { host, original } of this.parts) host.replaceChildren(original)
    } else {
      const origin = this.origin()
      for (const { host, original, part } of this.parts) {
        if (!this.rendered) original.append(...host.childNodes)
        replaceInline(this.app, host, renderInline(host.ownerDocument, part, pages, origin), origin)
      }
    }
    this.rendered = enabled
  }
}

const refreshInline = StateEffect.define<null>()

type InlineRange = { from: number; to: number; part: InlineValue }

class InlineWidget extends WidgetType {
  constructor(
    private readonly app: App,
    private readonly span: InlineRange,
    private readonly pages: readonly DvPage[] | undefined,
    private readonly origin: string,
  ) {
    super()
  }

  private sameSource(other: InlineWidget) {
    const { from, to, part } = this.span
    const next = other.span.part
    return (
      this.origin === other.origin &&
      from === other.span.from &&
      to === other.span.to &&
      ('expression' in part
        ? 'expression' in next && part.expression === next.expression
        : !('expression' in next) &&
          part.key === next.key &&
          part.value === next.value &&
          part.hidden === next.hidden)
    )
  }

  eq(other: InlineWidget) {
    return this.pages === other.pages && this.sameSource(other)
  }

  toDOM(view: EditorView) {
    const host = view.dom.ownerDocument.createElement('span')
    host.className = 'opal-dataview-live-inline'
    this.updateDOM(host)
    // The host survives updateDOM; don't pin the first widget's pages in its listeners.
    const {
      app,
      span: { from },
    } = this
    host.addEventListener('mousedown', (event) => event.stopPropagation())
    host.addEventListener('click', (event) => {
      const target = event.target as Element | null
      if (target?.closest('a')) {
        openDataviewLink(app, host, event)
        event.stopPropagation()
      } else if (target?.closest('.opal-dataview-embed-body')) {
        event.stopPropagation()
      } else {
        view.dispatch({ selection: { anchor: from + 1 } })
        view.focus()
      }
    })
    host.addEventListener('auxclick', (event) => openDataviewLink(app, host, event))
    return host
  }

  destroy(host: HTMLElement) {
    cancelDataviewEmbeds(host)
  }

  updateDOM(host: HTMLElement) {
    // Reusing the host keeps keyboard focus and the CodeMirror widget position.
    // Click handlers need only the absolute range start; discard the host if it changed.
    const from = String(this.span.from)
    if (host.dataset.from !== undefined && host.dataset.from !== from) return false
    host.dataset.from = from
    replaceInline(
      this.app,
      host,
      renderInline(host.ownerDocument, this.span.part, this.pages, this.origin),
      this.origin,
    )
    return true
  }
}

const notInline = /codeblock|fencedcode|frontmatter|hypermd-math|comment/i

export function liveDataviewInline(
  app: App,
  active: () => boolean,
  getPages: () => readonly DvPage[] | undefined,
  track: (view: EditorView, needsPages: boolean | undefined) => void,
) {
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      private origin?: string
      private interested = false

      constructor(private readonly view: EditorView) {
        this.decorations = this.build(view)
      }

      update({
        view,
        state,
        startState,
        transactions,
        docChanged,
        selectionSet,
        viewportChanged,
      }: ViewUpdate) {
        if (
          docChanged ||
          selectionSet ||
          viewportChanged ||
          syntaxTree(state) !== syntaxTree(startState) ||
          state.field(editorLivePreviewField, false) !==
            startState.field(editorLivePreviewField, false) ||
          state.field(editorInfoField, false)?.file?.path !== this.origin ||
          transactions.some((transaction) =>
            transaction.effects.some((effect) => effect.is(refreshInline)),
          )
        )
          this.decorations = this.build(view)
      }

      destroy() {
        track(this.view, undefined)
      }

      build(view: EditorView): DecorationSet {
        const { state } = view
        const origin = state.field(editorInfoField, false)?.file?.path
        if (this.origin !== origin) this.interested = false
        this.origin = origin
        if (!origin || !state.field(editorLivePreviewField, false) || !active()) {
          this.interested = false
          track(view, false)
          return Decoration.none
        }
        if (this.interested && state.doc.length === 0) this.interested = false
        const tree = syntaxTree(state)
        const pages = getPages()
        const output = []
        let lastLine = 0
        for (const { from, to } of view.visibleRanges) {
          for (
            let no = Math.max(lastLine + 1, state.doc.lineAt(from).number);
            no <= state.doc.lines;
            no++
          ) {
            const line = state.doc.line(no)
            if (line.from > to) break
            lastLine = no
            if (
              !(line.text.includes('::') || line.text.includes('`')) ||
              !syntaxTreeAvailable(state, line.to)
            )
              continue
            const spans: InlineRange[] = []
            const fields = inlineFieldRanges(line.text)
            for (const { from, to, expression } of inlineCodeSpans(line.text)) {
              if (expression && !fields.some((field) => field.from < to && from < field.to))
                spans.push({ from: line.from + from, to: line.from + to, part: { expression } })
            }
            for (const field of fields) {
              if (!escapedAt(line.text, field.from))
                spans.push({ from: line.from + field.from, to: line.from + field.to, part: field })
            }
            for (const span of spans) {
              if (span.from < from || span.to > to) continue
              let node = tree.resolveInner(span.from, 1)
              // Backticks inside a multiline code span are ordinary code content,
              // not an opening Markdown delimiter on their own line.
              if (/inline-code/i.test(node.name) && !/formatting/i.test(node.name)) continue
              let excluded = false
              for (;;) {
                if (notInline.test(node.name)) {
                  excluded = true
                  break
                }
                if (!node.parent) break
                node = node.parent
              }
              if (excluded) continue
              this.interested = true
              if (state.selection.ranges.some(({ from, to }) => from <= span.to && span.from <= to))
                continue
              // Start before Obsidian's own replacement for the opening
              // backticks, or its empty delimiter widget wins the overlap.
              output.push(
                Decoration.replace({
                  inclusiveStart: 'expression' in span.part,
                  widget: new InlineWidget(app, span, pages, origin),
                }).range(span.from, span.to),
              )
            }
          }
        }
        track(view, this.interested)
        return Decoration.set(output, true)
      }
    },
    { decorations: (instance) => instance.decorations },
  )
}

export function invalidateDataviewInline(view: EditorView) {
  view.dispatch({ effects: refreshInline.of(null) })
}
