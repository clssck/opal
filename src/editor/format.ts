import { type ChangeSpec, EditorSelection, type EditorState } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'

export type FormatAction =
  | 'bold'
  | 'italic'
  | 'strike'
  | 'code'
  | 'h1'
  | 'h2'
  | 'h3'
  | 'bullet'
  | 'quote'
  | 'link'

// Toggle inline wrap markers (** bold, * italic, ~~ strike, ` code) around each
// selection range: unwrap when markers already surround/begin+end the selection,
// otherwise wrap.
function wrap(state: EditorState, marker: string) {
  const n = marker.length
  return state.changeByRange((range) => {
    const inner = state.sliceDoc(range.from, range.to)
    const outBefore = state.sliceDoc(Math.max(0, range.from - n), range.from)
    const outAfter = state.sliceDoc(range.to, Math.min(state.doc.length, range.to + n))
    if (outBefore === marker && outAfter === marker) {
      return {
        changes: [
          { from: range.from - n, to: range.from },
          { from: range.to, to: range.to + n },
        ],
        range: EditorSelection.range(range.from - n, range.to - n),
      }
    }
    if (inner.length >= 2 * n && inner.startsWith(marker) && inner.endsWith(marker)) {
      return {
        changes: { from: range.from, to: range.to, insert: inner.slice(n, inner.length - n) },
        range: EditorSelection.range(range.from, range.to - 2 * n),
      }
    }
    return {
      changes: { from: range.from, to: range.to, insert: marker + inner + marker },
      range: EditorSelection.range(range.from + n, range.to + n),
    }
  })
}

// Toggle an ATX heading of `level` on the line at each range head. Same level -> clear.
function heading(state: EditorState, level: number) {
  const prefix = `${'#'.repeat(level)} `
  return state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head)
    const m = /^(#{1,6})\s+/.exec(line.text)
    const removeLen = m ? m[0].length : 0
    const insert = m && m[1].length === level ? '' : prefix
    const delta = insert.length - removeLen
    const shift = (p: number) => (p >= line.from ? Math.max(line.from, p + delta) : p)
    return {
      changes: { from: line.from, to: line.from + removeLen, insert },
      range: EditorSelection.range(shift(range.anchor), shift(range.head)),
    }
  })
}

// Toggle a line prefix ('- ' bullet, '> ' quote) across every line the selection
// touches. Removes the prefix when all touched lines already have it; otherwise
// adds it only to the lines that are missing it.
function linePrefix(state: EditorState, prefix: string) {
  return state.changeByRange((range) => {
    const first = state.doc.lineAt(range.from)
    const last = state.doc.lineAt(range.from === range.to ? range.to : range.to - 1)
    const count = last.number - first.number + 1
    const lines = Array.from({ length: count }, (_, i) => state.doc.line(first.number + i))
    const remove = lines.every((l) => l.text.startsWith(prefix))
    const changes = lines.flatMap((l): ChangeSpec[] => {
      if (remove) return [{ from: l.from, to: l.from + prefix.length }]
      if (!l.text.startsWith(prefix)) return [{ from: l.from, insert: prefix }]
      return []
    })
    if (count === 1) {
      const delta = remove ? -prefix.length : prefix.length
      const shift = (p: number) => Math.max(first.from, p + delta)
      return { changes, range: EditorSelection.range(shift(range.anchor), shift(range.head)) }
    }
    const total = remove
      ? -prefix.length * count
      : prefix.length * lines.filter((l) => !l.text.startsWith(prefix)).length
    return { changes, range: EditorSelection.range(first.from, last.to + total) }
  })
}

// [selected](url) — selects "url" when there is selected text, else caret in [].
function link(state: EditorState) {
  return state.changeByRange((range) => {
    const text = state.sliceDoc(range.from, range.to)
    const insert = `[${text}](url)`
    const urlFrom = range.from + text.length + 3
    return {
      changes: { from: range.from, to: range.to, insert },
      range: text
        ? EditorSelection.range(urlFrom, urlFrom + 3)
        : EditorSelection.cursor(range.from + 1),
    }
  })
}

export function formatChange(state: EditorState, action: FormatAction) {
  switch (action) {
    case 'bold':
      return wrap(state, '**')
    case 'italic':
      return wrap(state, '*')
    case 'strike':
      return wrap(state, '~~')
    case 'code':
      return wrap(state, '`')
    case 'h1':
      return heading(state, 1)
    case 'h2':
      return heading(state, 2)
    case 'h3':
      return heading(state, 3)
    case 'bullet':
      return linePrefix(state, '- ')
    case 'quote':
      return linePrefix(state, '> ')
    case 'link':
      return link(state)
  }
}

export function applyFormat(view: EditorView, action: FormatAction): void {
  view.dispatch(
    view.state.update(formatChange(view.state, action), {
      scrollIntoView: true,
      userEvent: 'input.format',
    }),
  )
  view.focus()
}
