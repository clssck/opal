import {
  type ChangeSpec,
  EditorSelection,
  type EditorState,
  type Line,
  MapMode,
  type SelectionRange,
  StateEffect,
  StateField,
} from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { recordSelection } from './historySelection'

const markers = {
  bold: '**',
  italic: '*',
  strike: '~~',
  code: '`',
  highlight: '==',
  wikilink: '[[',
  link: '[',
}

type Inline = keyof typeof markers
type Block = 'h1' | 'h2' | 'h3' | 'bullet' | 'numbered' | 'task' | 'quote'
export type FormatAction = Inline | Block

function selection(range: SelectionRange, from: number, to: number) {
  return range.anchor > range.head
    ? EditorSelection.range(to, from)
    : EditorSelection.range(from, to)
}

// A linewise selection often includes the terminating newline, not the next line.
function contentEnd(state: EditorState, range: SelectionRange) {
  return !range.empty && state.doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to
}

function trimBounds(state: EditorState, from: number, to: number) {
  let start = from
  for (const chunk of state.doc.iterRange(from, to)) {
    const first = chunk.search(/\S/)
    if (first < 0) start += chunk.length
    else {
      start += first
      break
    }
  }
  if (start === to) return undefined

  let end = to
  for (const chunk of state.doc.iterRange(to, start)) {
    let last = chunk.length
    while (last > 0 && /\s/.test(chunk[last - 1])) last--
    end -= chunk.length - last
    if (last > 0) break
  }
  return { from: start, to: end }
}

type Wrapper = { from: number; to: number; width: number }

// Both hosts can supply a plain EditorState without a Markdown language. Inspect
// only the touched lines, including any delimiters outside the selected text.
function wrappers(
  state: EditorState,
  range: SelectionRange,
  end: number,
  selected = trimBounds(state, range.from, end) ?? range,
) {
  const first = state.doc.lineAt(range.from)
  const last = state.doc.lineAt(end)
  const text =
    first.number === last.number ? first.text : state.doc.sliceString(first.from, last.to)
  const found = new Map<Inline, Wrapper>()
  const add = (kind: Inline, from: number, to: number, width: number) => {
    from += first.from
    to += first.from
    if (
      range.empty
        ? from < range.from && range.from < to
        : from <= selected.from && selected.to <= to
    ) {
      const current = found.get(kind)
      if (!current || from > current.from) found.set(kind, { from, to, width })
    }
  }

  // Backtick runs must match in full. Code spans are opaque to the other markers.
  const open = new Map<string, { from: number; to: number }[]>()
  const brackets: number[] = []
  // Wikilink targets are literal: a final backslash does not escape the ]].
  const tokens = /\\.|`+|\*+|_+|(?:~~)+|(?:==)+|\[\[[^[\]\n]*\]\]|\[|\](?:\([^\n)]*\))?/g
  let ticks: Map<number, number[]> | undefined
  const tickOffsets = new Map<number, number>()
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const at = token.index
    const mark = token[0]
    const after = at + mark.length
    if (mark[0] === '`') {
      if (!ticks) {
        ticks = new Map()
        for (const run of text.matchAll(/`+/g)) {
          const width = run[0].length
          const positions = ticks.get(width)
          if (positions) positions.push(run.index)
          else ticks.set(width, [run.index])
        }
      }
      const run = mark.length
      const positions = ticks.get(run)
      if (!positions) continue
      let i = tickOffsets.get(run) ?? 0
      while (i < positions.length && positions[i] < after) i++
      tickOffsets.set(run, i)
      if (i === positions.length) continue
      const close = positions[i]
      tokens.lastIndex = close + run
      const padded =
        text[after] === ' ' && text[close - 1] === ' ' && /[^ ]/.test(text.slice(after, close))
      add('code', at, tokens.lastIndex, padded ? run + 1 : run)
    } else if (mark === '[') {
      brackets.push(at)
    } else if (mark.startsWith('](')) {
      const start = brackets.pop()
      if (start !== undefined) add('link', start, after, 1)
    } else if (mark === ']') {
      brackets.pop()
    } else if (mark.startsWith('[[')) {
      add('wikilink', at, after, 2)
    } else if (mark[0] === '*' || mark[0] === '_' || mark[0] === '~' || mark[0] === '=') {
      // Consume runs from the inside out. In **left* right* the first two
      // stars open separate italic spans, whereas **left** is a single bold span.
      const char = mark[0]
      let stack = open.get(char)
      let cursor = at
      const intrawordEnd = char === '_' && /[\p{L}\p{N}]/u.test(text[after] ?? '')
      if (stack && !intrawordEnd && at > 0 && !/\s/.test(text[at - 1])) {
        while (stack.length && cursor < after) {
          const start = stack[stack.length - 1]
          const width = Math.min(start.to - start.from, after - cursor)
          start.to -= width
          cursor += width
          if (char === '*' || char === '_') {
            if (width >= 2) add('bold', start.to, cursor, 2)
            if (width % 2) add('italic', start.to, cursor, 1)
          } else {
            add(char === '~' ? 'strike' : 'highlight', start.to, cursor, 2)
          }
          if (start.from === start.to) stack.pop()
        }
      }
      const intrawordStart = char === '_' && /[\p{L}\p{N}]/u.test(text[at - 1] ?? '')
      if (!intrawordStart && cursor < after && after < text.length && !/\s/.test(text[after])) {
        if (!stack) {
          stack = []
          open.set(char, stack)
        }
        stack.push({ from: cursor, to: after })
      }
    }
  }

  // An empty pair just inserted by the toolbar is not yet a Markdown span.
  if (range.empty && !found.has('code')) {
    const pos = range.from - first.from
    for (const kind of ['bold', 'italic', 'strike', 'highlight', 'code'] as const) {
      const mark = markers[kind]
      const start = pos - mark.length
      const end = pos + mark.length
      if (start < 0 || !text.startsWith(mark + mark, start)) continue
      const extraBefore = text[start - 1] === mark[0]
      const extraAfter = text[end] === mark[0]
      if (kind === 'italic') {
        const bold = found.get('bold')
        // An empty italic pair can abut either end of a bold span.
        const adjacentBold =
          !bold &&
          ((extraBefore && !extraAfter && text[start - 2] === '*') ||
            (extraAfter && !extraBefore && text[end + 1] === '*'))
        if (adjacentBold) {
          add(kind, start, end, mark.length)
          continue
        }
        if (bold && (first.from + start === bold.from || first.from + end === bold.to)) continue
      }
      if (!extraBefore && !extraAfter) add(kind, start, end, mark.length)
    }
  }
  return found
}

const listMarker = /^(?:[-*+]|(\d+)[.)])[ \t]+(\[[ xX/-]\](?:[ \t]+|$))?/

// Soft breaks stay inside a span. Blank lines and new list items break it,
// and the indentation, bullet, number or checkbox belongs outside the span.
function inlineParts(state: EditorState, range: SelectionRange, end: number) {
  if (range.empty) return
  let from = range.from
  let parts: SelectionRange[] | undefined
  for (let n = state.doc.lineAt(from).number; n <= state.doc.lines; n++) {
    const line = state.doc.line(n)
    if (line.from >= end) break
    const text = line.text.trimStart()
    const body = text.startsWith('>') ? text.replace(/^(?:>[ \t]*)+/, '') : text
    const marker = listMarker.exec(body)
    if (text && !marker) continue
    const next = marker ? line.to - body.length + marker[0].length : line.to + 1
    if (next <= from) continue
    parts ??= []
    if (line.from - 1 > from) parts.push(EditorSelection.range(from, line.from - 1))
    from = next
  }
  if (parts && from < end) parts.push(EditorSelection.range(from, end))
  return parts
}

// A delimiter after an odd run of backslashes needs one extra escape. The
// resulting text alone can't distinguish it from a pair the author typed.
const addEscapes = StateEffect.define<number[]>()
interface Escapes {
  // The inserted backslashes that are still in the document.
  readonly live: readonly number[]
  // Where an edit removed one. Undo and Redo can bring it back.
  readonly dead: readonly number[]
}
const noEscapes: Escapes = { live: [], dead: [] }
const MAX_REMOVED_ESCAPES = 64
const toolbarEscapes = StateField.define<Escapes>({
  create: () => noEscapes,
  update(escapes, tr) {
    if (!tr.docChanged) return escapes
    const replay = tr.isUserEvent('undo') || tr.isUserEvent('redo')
    const live: number[] = []
    const dead: number[] = []
    for (const pos of escapes.live) {
      const mapped = tr.changes.mapPos(pos, 1, MapMode.TrackAfter)
      if (mapped !== null) live.push(mapped)
      else dead.push(tr.changes.mapPos(pos, -1))
    }
    for (const pos of escapes.dead) {
      let restored = -1
      if (replay) {
        tr.changes.iterChanges((from, to, fromB, _toB, inserted) => {
          if (from === pos && to === pos && inserted.sliceString(0, 1) === '\\') restored = fromB
        })
      }
      if (restored >= 0) live.push(restored)
      else dead.push(tr.changes.mapPos(pos, -1))
    }
    for (const effect of tr.effects) if (effect.is(addEscapes)) live.push(...effect.value)
    return { live, dead: dead.slice(-MAX_REMOVED_ESCAPES) }
  },
})

function needsEscape(state: EditorState, from: number, to: number) {
  let odd = false
  for (const chunk of state.doc.iterRange(to, from)) {
    for (let i = chunk.length - 1; i >= 0; i--) {
      if (chunk[i] !== '\\') return odd
      odd = !odd
    }
  }
  return odd
}

function inlineChange(state: EditorState, action: Inline) {
  const removed = new Set<number>()
  let escapes: number[] | undefined
  const edit = (range: SelectionRange, end: number) => {
    const bounds = action === 'link' ? undefined : trimBounds(state, range.from, end)
    const emphasis =
      action === 'bold' || action === 'italic' || action === 'strike' || action === 'highlight'
    // Emphasis cannot start or end with whitespace. Don't remove a neighboring
    // span or insert unmatched delimiters when only whitespace is selected.
    if (emphasis && !range.empty && !bounds) return { range }
    const wrapper = action !== 'link' && wrappers(state, range, end, bounds ?? range).get(action)
    if (wrapper) {
      const { from, to, width } = wrapper
      // Two cursors inside the same span share a single pair of deletions.
      if (removed.has(from)) return { range }
      removed.add(from)
      const close = to - width
      const padded = state.field(toolbarEscapes, false)?.live.includes(close - 1)
      const changes = state.changes([
        { from, to: from + width },
        { from: padded ? close - 1 : close, to },
      ])
      return { changes, range: range.map(changes), unwrap: true }
    }
    let left = markers[action]
    let right = left
    if (action === 'link') right = '](url)'
    if (action === 'wikilink') right = ']]'
    if (action === 'code') {
      let width = 1
      let hasNonSpace = false
      for (const chunk of state.doc.iterRange(range.from, end)) {
        for (const ticks of chunk.matchAll(/`+/g)) width = Math.max(width, ticks[0].length + 1)
        if (!hasNonSpace && /[^ ]/.test(chunk)) hasNonSpace = true
      }
      const first = state.doc.sliceString(range.from, Math.min(end, range.from + 1))
      const last = state.doc.sliceString(Math.max(range.from, end - 1), end)
      const pad = first === '`' || last === '`' || (first === ' ' && last === ' ' && hasNonSpace)
      const fence = '`'.repeat(width)
      left = pad ? `${fence} ` : fence
      right = pad ? ` ${fence}` : fence
    }
    const { from, to } = emphasis && bounds ? bounds : { from: range.from, to: end }
    const changes = [{ from, insert: left }]
    if (action === 'link' && to > from) {
      // Escape literal brackets, leaving existing Markdown escapes intact.
      const label = state.doc.sliceString(from, to)
      for (const match of label.matchAll(/\\.|[[\]]/g)) {
        if (match[0].length === 1) changes.push({ from: from + match.index, insert: '\\' })
      }
      if (needsEscape(state, from, to)) changes.push({ from: to, insert: '\\' })
      const url = end + changes.length + 2
      changes.push({ from: to, insert: right })
      return { changes, range: EditorSelection.range(url, url + 3) }
    }
    if (emphasis && needsEscape(state, from, to)) {
      escapes ??= []
      escapes.push(to)
      right = '\\' + right
    }
    changes.push({ from: to, insert: right })
    const start = range.from + (from === range.from ? left.length : 0)
    const stop = end + left.length + (to === end ? 0 : right.length)
    return { changes, range: selection(range, start, stop) }
  }

  const result = state.changeByRange((range) => {
    const end = contentEnd(state, range)
    const parts = inlineParts(state, range, end)
    if (!parts) return edit(range, end)
    if (parts.length === 0) return { range }
    if (parts.length === 1 && action === 'link') return edit(parts[0], parts[0].to)
    const edits = parts.map((part) => edit(part, part.to))
    // As with mixed lists, apply a missing style before clearing an existing one.
    const wrap = edits.some((item) => item.changes && !item.unwrap)
    const specs: ChangeSpec[] = []
    for (const item of edits) {
      if (item.changes && !(wrap && item.unwrap)) specs.push(item.changes)
    }
    const changes = state.changes(specs)
    return {
      changes,
      range: selection(range, changes.mapPos(range.from, -1), changes.mapPos(end, 1)),
    }
  })
  if (!escapes) return result
  const added = addEscapes.of(escapes.map((pos) => result.changes.mapPos(pos, -1)))
  const effects = state.field(toolbarEscapes, false)
    ? [added]
    : [StateEffect.appendConfig.of(toolbarEscapes), added]
  return { ...result, effects }
}

const prefixes = { h1: '# ', h2: '## ', h3: '### ', quote: '> ', bullet: '- ', task: '- [ ] ' }

function prefix(line: Line, heading: boolean, quote: boolean) {
  const indent = /^[ \t]*/.exec(line.text)![0].length
  const text = line.text.slice(indent)
  let kind: Block | undefined
  let length = 0
  if (heading) {
    const match = /^(#{1,6})[ \t]+/.exec(text)
    if (match) {
      length = match[0].length
      if (match[1].length <= 3) kind = `h${match[1].length}` as Block
    }
  } else if (quote) {
    if (text.startsWith('>')) {
      kind = 'quote'
      length = text[1] === ' ' || text[1] === '\t' ? 2 : 1
    }
  } else {
    const match = listMarker.exec(text)
    if (match) {
      kind = match[2] ? 'task' : match[1] ? 'numbered' : 'bullet'
      length = match[0].length
    }
  }
  return { kind, length, indent, number: line.number, from: line.from + indent }
}

function blockChange(state: EditorState, action: Block) {
  const heading = action.startsWith('h')
  const lines = []
  let previous = 0
  for (const range of state.selection.ranges) {
    // Headings target the head line, while lists and quotes span the selection.
    const last = state.doc.lineAt(contentEnd(state, range)).number
    const first = state.doc.lineAt(range.from).number
    const start = heading && range.head === range.to ? last : first
    for (let n = Math.max(previous + 1, start); n <= (heading ? start : last); n++) {
      lines.push(prefix(state.doc.line(n), heading, action === 'quote'))
      previous = n
    }
  }
  const remove = lines.every((line) => line.kind === action)
  const edits: ChangeSpec[] = []
  const ordinals: { indent: number; count: number }[] = []
  previous = 0
  for (const { kind, length, from, number, indent } of lines) {
    if (!remove && kind === action && action !== 'numbered') continue
    let insert = ''
    if (!remove) {
      if (action === 'numbered') {
        if (number !== previous + 1) ordinals.length = 0
        while (ordinals.length && ordinals[ordinals.length - 1].indent > indent) ordinals.pop()
        let level = ordinals[ordinals.length - 1]
        if (level?.indent !== indent) {
          level = { indent, count: 0 }
          ordinals.push(level)
        }
        insert = `${++level.count}. `
      } else {
        insert = prefixes[action]
      }
    }
    previous = number
    edits.push({ from, to: from + length, insert })
  }
  const changes = state.changes(edits)
  const ranges = state.selection.ranges.map((range) => {
    const multiline = state.doc.lineAt(range.from).number !== state.doc.lineAt(range.to).number
    const from = changes.mapPos(range.from, multiline ? -1 : 1)
    const to = changes.mapPos(
      range.to,
      multiline && state.doc.lineAt(range.to).from === range.to ? -1 : 1,
    )
    return selection(range, from, to)
  })
  return { changes, selection: EditorSelection.create(ranges, state.selection.mainIndex) }
}

export function activeFormats(state: EditorState): ReadonlySet<FormatAction> {
  let active: Set<FormatAction> | undefined
  for (const range of state.selection.ranges) {
    const end = contentEnd(state, range)
    const parts = inlineParts(state, range, end)
    const initial = parts?.[0] ?? range
    const current = new Set<FormatAction>(wrappers(state, initial, parts ? initial.to : end).keys())
    if (parts) {
      for (let i = 1; i < parts.length && current.size; i++) {
        const part = parts[i]
        const styles = wrappers(state, part, part.to)
        for (const style of current) if (!styles.has(style as Inline)) current.delete(style)
      }
    }
    const first = state.doc.lineAt(range.from).number
    const last = state.doc.lineAt(end).number
    const heading = prefix(state.doc.line(range.head === range.to ? last : first), true, false).kind
    if (heading) current.add(heading)
    const firstLine = state.doc.line(first)
    const block = prefix(firstLine, false, true).kind ?? prefix(firstLine, false, false).kind
    if (block) {
      let uniform = true
      for (let n = first + 1; n <= last; n++) {
        if (prefix(state.doc.line(n), false, block === 'quote').kind !== block) {
          uniform = false
          break
        }
      }
      if (uniform) current.add(block)
    }
    if (!active) active = current
    else for (const item of active) if (!current.has(item)) active.delete(item)
    if (!active.size) break
  }
  return active ?? new Set()
}

export function formatChange(state: EditorState, action: FormatAction) {
  return action in markers
    ? inlineChange(state, action as Inline)
    : blockChange(state, action as Block)
}

export function canFormat(view: EditorView): boolean {
  return !view.state.readOnly && view.state.facet(EditorView.editable) && !view.composing
}

export function applyFormat(view: EditorView, action: FormatAction): void {
  if (!canFormat(view)) return
  view.dispatch(
    view.state.update(formatChange(view.state, action), {
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  )
  recordSelection(view)
  view.focus()
}
