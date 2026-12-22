export type TableAction =
  | 'insert'
  | 'next'
  | 'previous'
  | 'next-row'
  | 'format'
  | 'row-above'
  | 'row-below'
  | 'row-up'
  | 'row-down'
  | 'delete-row'
  | 'column-left'
  | 'column-right'
  | 'move-left'
  | 'move-right'
  | 'delete-column'
  | 'align-left'
  | 'align-center'
  | 'align-right'
  | 'sort-asc'
  | 'sort-desc'
  | 'calculate'
  | 'csv'

interface Row {
  cells: string[]
  indent: string
}

type Alignment = '' | 'left' | 'center' | 'right'

interface Edit {
  lines: string[]
  row: number
  anchor: number
  head: number
}

// A literal pipe can be escaped, inside a code span, or part of a wikilink.
// Only matched spans hide separators: an unfinished backtick while typing
// must not absorb the rest of the row.
function skipCode(line: string, start: number): number {
  let end = start + 1
  while (line[end] === '`') end++
  const fence = line.slice(start, end)
  for (let i = end; (i = line.indexOf(fence, i)) !== -1;) {
    i += fence.length
    if (line[i] !== '`') return i
    while (line[i] === '`') i++
  }
  return end
}

function parseRow(line: string, ch = 0, targetColumn = -1) {
  const cells: string[] = []
  let column = 0
  let offset = line.length
  let start = 0
  // The final iteration handles the optional cell after the last separator.
  for (let i = 0; i <= line.length; i++) {
    if (line[i] === '\\') {
      if (i + 1 < line.length) i++
    } else if (line[i] === '`') {
      i = skipCode(line, i) - 1
    } else if (line.startsWith('[[', i)) {
      const close = line.indexOf(']]', i + 2)
      if (close !== -1) i = close + 1
    } else if (line[i] === '|' || i === line.length) {
      const end = i === line.length
      if (end && start === 0) break
      const value = line.slice(start, i).trim()
      const outerPipe = !value && (end ? cells.length > 0 : start === 0)
      if (!outerPipe) {
        if (cells.length === targetColumn) {
          offset = value ? line.indexOf(value, start) : Math.min(start + 1, i)
        }
        cells.push(value)
        if (ch > i) column++
      }
      start = i + 1
    }
  }
  return { cells, column: Math.min(column, cells.length - 1), offset }
}

export function tableCells(line: string): string[] {
  return parseRow(line).cells
}

export function cellOffset(line: string, column: number): number {
  return parseRow(line, 0, Math.max(0, column)).offset
}

export function columnAt(line: string, ch: number): number {
  return parseRow(line, ch).column
}

function dividerCells(cells: string[]): boolean {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))
}

export function isDivider(line: string): boolean {
  return dividerCells(tableCells(line))
}

let graphemes: Intl.Segmenter | undefined
const doubleWidth =
  /[\p{Emoji_Presentation}\uFE0F\u20E3\u1100-\u115F\u2329\u232A\u2E80-\u303E\u3040-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF01-\uFF60\uFFE0-\uFFE6\u{1B000}-\u{1B2FF}\u{20000}-\u{3FFFD}]/u

function displayWidth(value: string): number {
  if (/^[\x20-\x7e]*$/.test(value)) return value.length
  let width = 0
  graphemes ??= new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  for (const { segment } of graphemes.segment(value)) {
    if (/^[\p{Mark}\p{Format}]+$/u.test(segment)) continue
    width += doubleWidth.test(segment) ? 2 : 1
  }
  return width
}

function renderTable(
  rows: Row[],
  alignments: Alignment[],
  dividerIndent: string,
  active: number,
  column: number,
): Edit {
  const widths = alignments.map<number>((alignment) =>
    alignment === 'center' ? 5 : alignment ? 4 : 3,
  )
  const rowWidths = rows.map(({ cells }) =>
    cells.map((cell, index) => {
      const width = displayWidth(cell)
      widths[index] = Math.max(widths[index], width)
      return width
    }),
  )
  let anchor = 0
  let head = 0
  const lines = rows.map(({ cells, indent }, row) => {
    let line = `${indent}|`
    for (let i = 0; i < widths.length; i++) {
      const value = cells[i] ?? ''
      const pad = widths[i] - (rowWidths[row][i] ?? 0)
      const alignment = alignments[i]
      const left = alignment === 'right' ? pad : alignment === 'center' ? Math.floor(pad / 2) : 0
      if (row === active && i === column) {
        anchor = line.length + 1 + (value ? left : 0)
        head = anchor + value.length
      }
      line += ` ${' '.repeat(left)}${value}${' '.repeat(pad - left)} |`
    }
    return line
  })
  const separator = widths.map((width, i) => {
    const left = alignments[i] === 'left' || alignments[i] === 'center' ? ':' : ''
    const right = alignments[i] === 'right' || alignments[i] === 'center' ? ':' : ''
    return left + '-'.repeat(width - left.length - right.length) + right
  })
  lines.splice(1, 0, `${dividerIndent}| ${separator.join(' | ')} |`)
  return { lines, row: active === 0 ? 0 : active + 1, anchor, head }
}

let naturalOrder: Intl.Collator | undefined
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function sortRows(rows: Row[], column: number, descending: boolean): void {
  naturalOrder ??= new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
  const collator = naturalOrder
  const body = rows.slice(1).map((row) => {
    const value = row.cells[column] ?? ''
    const number = decimal.test(value) ? Number(value) : NaN
    return { row, value, number: Number.isFinite(number) ? number : null }
  })
  body.sort((a, b) => {
    const order =
      a.number !== null
        ? b.number !== null
          ? Math.sign(a.number - b.number)
          : -1
        : b.number !== null
          ? 1
          : collator.compare(a.value, b.value)
    return descending ? -order : order
  })
  for (let i = 0; i < body.length; i++) rows[i + 1] = body[i].row
}

export function editTable(
  lines: string[],
  row: number,
  ch: number,
  action: TableAction,
): Edit | null {
  if (!lines[row] || action === 'insert' || action === 'calculate' || action === 'csv') return null

  const onDivider = row === 1
  const separator = lines.length > 1 ? parseRow(lines[1], onDivider ? ch : 0) : null
  const divider = separator?.cells ?? []
  const draft = lines.length === 1 && lines[0].trimStart().startsWith('|')
  if (draft ? action !== 'next' && action !== 'next-row' : !dividerCells(divider)) return null

  let active = row > 1 ? row - 1 : 0
  let column = onDivider ? separator!.column : 0
  let width = divider.length
  const rows: Row[] = []
  for (let i = 0; i < lines.length; i++) {
    if (i === 1) continue
    const line = lines[i]
    const parsed = parseRow(line, i === row ? ch : 0)
    if (parsed.cells.length === 0) return null
    rows.push({ cells: parsed.cells, indent: line.match(/^[\t ]*/)?.[0] ?? '' })
    width = Math.max(width, parsed.cells.length)
    if (i === row) column = parsed.column
  }

  const dividerIndent = lines[1]?.match(/^[\t ]*/)?.[0] ?? rows[0].indent
  const alignments: Alignment[] = Array.from({ length: width }, (_, index) => {
    const cell = divider[index]
    const left = cell?.startsWith(':')
    const right = cell?.endsWith(':')
    return left && right ? 'center' : left ? 'left' : right ? 'right' : ''
  })

  switch (action) {
    case 'next':
      if (onDivider) {
        active = 1
        column = 0
      } else if (active === 0 && (draft || column === width - 1)) {
        alignments.push('')
        column++
      } else if (column === width - 1) {
        active++
        column = 0
      } else {
        column++
      }
      break
    case 'previous':
      if (onDivider) {
        column = width - 1
      } else if (column > 0) {
        column--
      } else if (active > 0) {
        active--
        column = width - 1
      } else {
        return null
      }
      break
    case 'next-row':
      if (active > 0 && active === rows.length - 1 && rows[active].cells.every((cell) => !cell)) {
        return { lines: [...lines.slice(0, -1), ''], row, anchor: 0, head: 0 }
      }
      active++
      column = 0
      break
    case 'row-above':
    case 'row-below': {
      if (onDivider || (action === 'row-above' && active === 0)) return null
      const indent = rows[active].indent
      if (action === 'row-below') active++
      rows.splice(active, 0, { cells: [], indent })
      break
    }
    case 'row-up':
    case 'row-down': {
      const target = active + (action === 'row-up' ? -1 : 1)
      if (active === 0 || target < 1 || target >= rows.length) return null
      ;[rows[active], rows[target]] = [rows[target], rows[active]]
      active = target
      break
    }
    case 'delete-row':
      if (active === 0) return null
      rows.splice(active, 1)
      active = Math.min(active, rows.length - 1)
      break
    case 'column-left':
    case 'column-right':
      if (action === 'column-right') column++
      alignments.splice(column, 0, '')
      // Omitted ragged cells are already blank, so only rows with content
      // to the right of the insertion need to shift.
      for (const { cells } of rows) {
        if (column < cells.length) cells.splice(column, 0, '')
      }
      break
    case 'move-left':
    case 'move-right': {
      const target = column + (action === 'move-left' ? -1 : 1)
      if (target < 0 || target >= width) return null
      for (const { cells } of rows) {
        const old = cells[column] ?? ''
        cells[column] = cells[target] ?? ''
        cells[target] = old
      }
      ;[alignments[column], alignments[target]] = [alignments[target], alignments[column]]
      column = target
      break
    }
    case 'delete-column':
      if (width === 1) return null
      for (const { cells } of rows) cells.splice(column, 1)
      alignments.splice(column, 1)
      column = Math.min(column, width - 2)
      break
    case 'align-left':
    case 'align-center':
    case 'align-right':
      alignments[column] =
        action === 'align-left' ? 'left' : action === 'align-center' ? 'center' : 'right'
      break
    case 'sort-asc':
    case 'sort-desc': {
      if (rows.length < 3) return null
      const selected = rows[active]
      sortRows(rows, column, action === 'sort-desc')
      active = rows.indexOf(selected)
      break
    }
    case 'format':
      break
  }

  if (active === rows.length) rows.push({ cells: [], indent: rows[active - 1].indent })
  return renderTable(rows, alignments, dividerIndent, active, column)
}
