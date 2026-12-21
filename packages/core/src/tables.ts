import { completionStatus } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { type EditorState, type Extension, Prec } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import { recordSelection } from './historySelection'
import { calculateTable } from './tableFormula'
import { columnAt, editTable, isDivider, type TableAction, tableCells } from './tableModel'

export { cellOffset, type TableAction } from './tableModel'

export const tableCommands: readonly { id: TableAction; label: string }[] = [
  { id: 'insert', label: 'Insert table' },
  { id: 'format', label: 'Format table' },
  { id: 'next', label: 'Next cell' },
  { id: 'previous', label: 'Previous cell' },
  { id: 'next-row', label: 'Next row' },
  { id: 'row-above', label: 'Insert row above' },
  { id: 'row-below', label: 'Insert row below' },
  { id: 'row-up', label: 'Move row up' },
  { id: 'row-down', label: 'Move row down' },
  { id: 'delete-row', label: 'Delete row' },
  { id: 'column-left', label: 'Insert column left' },
  { id: 'column-right', label: 'Insert column right' },
  { id: 'move-left', label: 'Move column left' },
  { id: 'move-right', label: 'Move column right' },
  { id: 'delete-column', label: 'Delete column' },
  { id: 'align-left', label: 'Align column left' },
  { id: 'align-center', label: 'Align column center' },
  { id: 'align-right', label: 'Align column right' },
  { id: 'sort-asc', label: 'Sort column ascending' },
  { id: 'sort-desc', label: 'Sort column descending' },
  { id: 'calculate', label: 'Calculate formulas' },
  { id: 'csv', label: 'Export CSV' },
]

interface TableBlock {
  from: number
  to: number
  row: number
  ch: number
  lines: string[]
  formulas: string[]
  onFormula: boolean
  column: number
  width: number
}

// A command palette asks about every action on the same immutable snapshot.
// Cache the block, not edits: each operation still reads the current selection.
const contexts = new WeakMap<EditorState, TableBlock | 'prose' | null>()
const formulaLine = /^\s*<!--\s*TBLFM:/
const invalidPrefix = /^(?: {4}|\t| {0,3}(?:>|#{1,6}\s|[-*+]\s|\d+[.)]\s|```|~~~|<!--))/

function findTable(state: EditorState): TableBlock | 'prose' | null {
  const { doc, selection } = state
  const { from, to, head } = selection.main
  const line = doc.lineAt(from)
  if (selection.ranges.length !== 1 || to > line.to) return null
  // Web uses Lezer Markdown nodes; Obsidian tokenizes code and metadata into
  // per-line classes. Check the line itself, not just the preceding newline.
  const pos = Math.min(line.from + 1, line.to)
  let node = syntaxTree(state).resolveInner(pos, -1)
  for (;;) {
    if (/FencedCode|CodeBlock|frontmatter|HyperMD-math/i.test(node.name)) return null
    if (node.name === 'HTMLBlock' && !formulaLine.test(line.text)) return null
    if (!node.parent) break
    node = node.parent
  }
  if (doc.line(1).text.trimEnd() === '---') {
    for (let n = 2; n <= doc.lines; n++) {
      if (!/^(?:---|\.\.\.)\s*$/.test(doc.line(n).text)) continue
      if (n >= line.number) return null
      break
    }
  }

  let current = line.number
  while (current > 1 && formulaLine.test(doc.line(current).text)) current--
  const text = doc.line(current).text
  if (!text.includes('|') || invalidPrefix.test(text)) return 'prose'
  const isRow = (n: number) => {
    const value = doc.line(n).text
    return value.includes('|') && !invalidPrefix.test(value) && tableCells(value).length > 0
  }
  if (!isRow(current)) return 'prose'
  // Only the first divider in a contiguous block starts a table. A later
  // row of dashes is data (for example, two missing measurements).
  let start = current
  let end = current
  while (start > 1 && isRow(start - 1)) start--
  while (start <= current && (start === doc.lines || !isDivider(doc.line(start + 1).text))) start++
  if (start > current) {
    if (!/^ {0,3}\|/.test(text) || isDivider(text)) return 'prose'
    start = current
  } else {
    while (end < doc.lines && isRow(end + 1)) end++
  }
  const ch = current === line.number ? head - line.from : 0
  const column = columnAt(text, ch)
  if (column < 0 || (from !== to && columnAt(text, selection.main.anchor - line.from) !== column))
    return null
  const lines: string[] = []
  let width = 0
  for (let n = start; n <= end; n++) {
    const source = doc.line(n).text
    lines.push(source)
    width = Math.max(width, tableCells(source).length)
  }
  const formulas: string[] = []
  while (end < doc.lines && formulaLine.test(doc.line(end + 1).text))
    formulas.push(doc.line(++end).text)
  return {
    from: doc.line(start).from,
    to: doc.line(end).to,
    row: current - start,
    ch,
    column,
    width,
    onFormula: current !== line.number,
    lines,
    formulas,
  }
}

function context(view: EditorView) {
  const { state } = view
  if (state.readOnly || !state.facet(EditorView.editable) || view.composing) return null
  const cached = contexts.get(state)
  if (cached !== undefined) return cached
  const result = findTable(state)
  contexts.set(state, result)
  return result
}

export function isTableDraft(view: EditorView): boolean {
  const block = context(view)
  return !!block && block !== 'prose' && block.lines.length === 1 && !block.onFormula
}

export function canRunTable(view: EditorView, action: TableAction): boolean {
  const block = context(view)
  if (action === 'insert') return block === 'prose' && view.state.selection.main.empty
  if (!block || block === 'prose') return false
  if (action === 'calculate') return block.formulas.length > 0 && block.lines.length > 1
  if (block.onFormula) return false
  if (block.lines.length === 1) return action === 'next' || action === 'next-row'
  if (action === 'previous') return block.row !== 0 || block.column !== 0
  if (action === 'row-below') return block.row !== 1
  if (action === 'delete-column') return block.width > 1
  if (action === 'move-left') return block.column > 0
  if (action === 'move-right') return block.column < block.width - 1
  if (action === 'csv') return true
  if (action === 'row-up') return block.row > 2
  if (action === 'row-down') return block.row >= 2 && block.row < block.lines.length - 1
  if (action === 'delete-row' || action === 'row-above') return block.row >= 2
  if (action === 'sort-asc' || action === 'sort-desc') return block.lines.length > 3
  return true
}

function csvField(value: string) {
  let text = value.replace(/\\\|/g, '|')
  // Prevent a spreadsheet interpreting note content as a formula on open.
  if (/^[=+@-]./.test(text) && !/^[+-]?\d+(?:\.\d+)?$/.test(text)) text = "'" + text
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text
}

export function tableCsv(view: EditorView): string | null {
  const block = context(view)
  if (!block || block === 'prose' || block.lines.length < 2) return null
  const rows = block.lines.filter((_, n) => n !== 1).map(tableCells)
  return (
    rows
      .map((row) => row.map(csvField).join(',') + ','.repeat(block.width - row.length))
      .join('\r\n') + '\r\n'
  )
}

function insertTable(view: EditorView) {
  const { doc, selection } = view.state
  const pos = selection.main.head
  const line = doc.lineAt(pos)
  const before =
    pos > line.from ? '\n\n' : line.number > 1 && doc.line(line.number - 1).length ? '\n' : ''
  const after =
    pos < line.to ? '\n\n' : line.number < doc.lines && doc.line(line.number + 1).length ? '\n' : ''
  const table = '| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |'
  const anchor = pos + before.length + 2
  view.dispatch({
    changes: { from: pos, insert: before + table + after },
    selection: { anchor, head: anchor + 'Column 1'.length },
    userEvent: 'input.table',
    scrollIntoView: true,
  })
  recordSelection(view)
}

export function runTable(
  view: EditorView,
  action: Exclude<TableAction, 'csv'>,
  notify: (message: string) => void,
): boolean {
  if (!canRunTable(view, action)) return false
  if (action === 'insert') {
    insertTable(view)
    return true
  }
  const block = context(view)
  if (!block || block === 'prose') return false
  const { from, to, row, ch, formulas } = block
  let lines = block.lines
  if (action === 'calculate') {
    try {
      lines = calculateTable(lines, formulas)
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Could not calculate table formulas.')
      return true
    }
  }
  const edit = editTable(lines, row, ch, action === 'calculate' ? 'format' : action)
  if (!edit) return false
  // A blank final row exits below the formula comments, never between them
  // and their table. Dispatch one change so Undo restores the whole operation.
  const exit = edit.lines[edit.row] === ''
  const result = edit.lines
  if (formulas.length) result.splice(exit ? edit.row : result.length, 0, ...formulas)
  let offset = from
  for (let i = 0; i < edit.row + (exit ? formulas.length : 0); i++) offset += result[i]!.length + 1
  const insert = result.join('\n')
  const changed = insert !== view.state.sliceDoc(from, to)
  view.dispatch({
    changes: changed ? { from, to, insert } : undefined,
    selection: { anchor: offset + edit.anchor, head: offset + edit.head },
    userEvent: 'input.table',
    scrollIntoView: true,
  })
  if (changed) recordSelection(view)
  return true
}

export function tableKeymap(
  enabled: (view: EditorView) => boolean,
  notify: (message: string) => void,
): Extension {
  const navigation = (action: 'next' | 'previous' | 'next-row') => (view: EditorView) =>
    // Each typed character starts a pending query. Only a visible popup owns
    // Tab/Enter; otherwise a fast typist would split the row or lose Tab.
    enabled(view) && completionStatus(view.state) !== 'active' && runTable(view, action, notify)
  return Prec.highest(
    keymap.of([
      { key: 'Tab', run: navigation('next'), shift: navigation('previous') },
      { key: 'Enter', run: navigation('next-row') },
    ]),
  )
}
