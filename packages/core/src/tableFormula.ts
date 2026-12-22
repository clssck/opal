import { parseFormula } from '@tgrosinger/md-advanced-tables/lib/calc/calc'
import { Table } from '@tgrosinger/md-advanced-tables/lib/table'
import { TableCell } from '@tgrosinger/md-advanced-tables/lib/table-cell'
import { isDivider, tableCells } from './tableModel'

// The evaluator only needs dimensions and cell access. Keep its writes local,
// without copying the entire immutable upstream Table for every destination.
class Calculation extends Table {
  private accesses = 100_000
  private characters = 2_000_000
  readonly changed = new Set<number>()

  constructor(readonly cells: TableCell[][]) {
    super([])
  }

  override getHeight() {
    return this.cells.length
  }

  override getWidth() {
    return this.cells[0].length
  }

  override getCellAt(row: number, column: number) {
    const cell = this.cells[row]?.[column]
    if (!cell || row === 1) throw new Error('Formula references a missing cell or the divider row')
    // Bound repeated ranges and expansion when a range references earlier results.
    this.characters -= cell.content.length
    if (--this.accesses < 0 || this.characters < 0) throw new Error('Formula range is too large')
    return cell
  }

  override setCellAt(row: number, column: number, value: string) {
    const previous = this.getCellAt(row, column)
    if (/^(?:NaN|[+-]?Infinity)$/.test(value))
      throw new Error('Formula result is not a finite number')
    if (previous.content !== value) {
      this.cells[row][column] = new TableCell(value)
      this.changed.add(row)
    }
    return this
  }

  apply(raw: string) {
    const line = raw.trim()
    if (!/^<!-- TBLFM: .+ -->$/.test(line) || line.indexOf('-->') !== line.length - 3) {
      throw new Error('Expected a formula like <!-- TBLFM: @>$2=sum(@I..@-1) -->')
    }
    // The library eagerly allocates ranges before accessing cells. Bound both
    // absolute indices and relative offsets before handing it any references.
    for (const [reference, axis, digits] of line.matchAll(/([@$])[+-]?(\d+)/g)) {
      const limit = axis === '@' ? this.getHeight() - 1 : this.getWidth()
      if (Number(digits) > limit)
        throw new Error(`Formula reference ${reference} is outside the table`)
    }
    const parsed = parseFormula(line, this)
    if (parsed.isErr()) throw parsed.error
    // parseAndApply reverses chains in 3.11.0. TBLFM specifies left to right.
    for (const formula of parsed.value) {
      const result = formula.merge(this)
      if (result.isErr()) throw result.error
    }
  }
}

export function calculateTable(lines: string[], formulas: string[]): string[] {
  if (!formulas.length) throw new Error('Add a TBLFM formula below the table first')
  if (formulas.length > 32 || formulas.some((line) => line.length > 1024)) {
    throw new Error('Too many or overly long table formulas')
  }
  if (lines.length < 3 || !isDivider(lines[1]))
    throw new Error('Expected a table with a divider and data rows')
  const width = tableCells(lines[1]).length
  if (!width || width * lines.length > 20_000)
    throw new Error('Table size is unsupported for formulas')
  const rows = lines.map((line) => {
    const cells = tableCells(line)
    if (cells.length !== width)
      throw new Error('Formulas require the same number of cells in every row')
    return cells.map((cell) => new TableCell(cell))
  })
  const table = new Calculation(rows)
  for (const [index, formula] of formulas.entries()) {
    try {
      table.apply(formula)
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid formula'
      throw new Error(`TBLFM line ${index + 1}: ${message}`)
    }
  }
  const output = lines.slice()
  for (const row of table.changed) {
    const values = rows[row].map((cell) => cell.content)
    const indent = lines[row].match(/^[ \t]*/)?.[0] ?? ''
    const line = `${indent}| ${values.join(' | ')} |`
    const cells = tableCells(line)
    if (cells.length !== width || cells.some((cell, i) => cell !== values[i])) {
      throw new Error('Formula result would change the Markdown table structure')
    }
    output[row] = line
  }
  return output
}
