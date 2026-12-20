import { describe, expect, it } from 'bun:test'

import { cellOffset, columnAt, editTable, isDivider, tableCells } from '../src/tableModel'

describe('table row parsing', () => {
  it('distinguishes structural pipes from escapes, code spans, and wikilink aliases', () => {
    expect(tableCells('  a\\|b | ``x`|y`` | ![[note.png|80]] | end  ')).toEqual([
      'a\\|b',
      '``x`|y``',
      '![[note.png|80]]',
      'end',
    ])
    expect(tableCells('  | a\\\\ | b  ')).toEqual(['a\\\\', 'b'])
    expect(tableCells('one | two | ')).toEqual(['one', 'two'])
    expect(tableCells('  | Name')).toEqual(['Name'])
    expect(tableCells('| | |')).toEqual(['', ''])
    expect(tableCells('not a row: a\\|b and `x|y`')).toEqual([])
  })

  it('does not swallow columns after unfinished inline markup', () => {
    expect(tableCells('`draft | [[note | last')).toEqual(['`draft', '[[note', 'last'])
  })

  it('detects divider cells, including optional outer pipes and unequal dash widths', () => {
    expect(isDivider(':-- | -: | :-----:')).toBe(true)
    expect(isDivider('| --- | text |')).toBe(false)
    expect(isDivider('| | --- |')).toBe(false)
    expect(isDivider('---')).toBe(false)
  })

  it('maps physical UTF-16 carets in both directions, including empty cells', () => {
    const line = '  | 👩‍💻 |  東京 |  |'
    expect(cellOffset(line, 0)).toBe(4)
    expect(cellOffset(line, 1)).toBe(13)
    expect(columnAt(line, 8)).toBe(0)
    expect(columnAt(line, 14)).toBe(1)
    expect(cellOffset(line, 2)).toBe(18)
    expect(cellOffset(line, 99)).toBe(line.length)
    expect(columnAt(line, line.length)).toBe(2)
    expect(columnAt('prose', 1)).toBe(-1)
    expect(cellOffset('|  |', 0)).toBe(2)
  })
})

describe('table keyboard edits', () => {
  it('creates a divider from a draft and grows the header until Enter creates a body', () => {
    const first = editTable(['  | Name'], 0, 8, 'next')!
    expect(first).toEqual({
      lines: ['  | Name |     |', '  | ---- | --- |'],
      row: 0,
      anchor: 11,
      head: 11,
    })
    const [header, divider] = first.lines
    const filled = header.slice(0, first.anchor) + 'Count' + header.slice(first.head)
    const second = editTable([filled, divider], 0, first.anchor + 5, 'next')!
    expect(second).toEqual({
      lines: ['  | Name | Count |     |', '  | ---- | ----- | --- |'],
      row: 0,
      anchor: 19,
      head: 19,
    })
    const entered = editTable(second.lines, second.row, second.head, 'next-row')!
    expect(entered).toEqual({
      lines: [...second.lines, '  |      |       |     |'],
      row: 2,
      anchor: 4,
      head: 4,
    })
    expect(editTable(entered.lines, entered.row, entered.head, 'next-row')).toEqual({
      lines: [...second.lines, ''],
      row: 2,
      anchor: 0,
      head: 0,
    })
  })

  it('can enter a body directly from a one-column draft', () => {
    expect(editTable(['| A'], 0, 3, 'next-row')).toEqual({
      lines: ['| A   |', '| --- |', '|     |'],
      row: 2,
      anchor: 2,
      head: 2,
    })
  })

  it('selects destination text, skips the divider, and extends the last body row', () => {
    const lines = ['A | B', '--- | ---', 'a1 | b1', 'a2 | b2']
    const cases = [
      [0, 0, 'next', 0, 'B'],
      [0, 4, 'next-row', 2, 'a1'],
      [1, 3, 'next', 2, 'a1'],
      [2, 0, 'previous', 0, 'B'],
      [2, 5, 'next', 3, 'a2'],
      [2, 5, 'next-row', 3, 'a2'],
      [3, 5, 'previous', 3, 'a2'],
    ] as const
    for (const [row, ch, action, destination, selected] of cases) {
      const edit = editTable(lines, row, ch, action)!
      expect(edit.row).toBe(destination)
      expect(edit.lines[edit.row].slice(edit.anchor, edit.head)).toBe(selected)
    }
    expect(editTable(lines, 3, 5, 'next')).toEqual({
      lines: ['| A   | B   |', '| --- | --- |', '| a1  | b1  |', '| a2  | b2  |', '|     |     |'],
      row: 4,
      anchor: 2,
      head: 2,
    })
    expect(editTable(lines, 0, 0, 'previous')).toBeNull()
    expect(lines[0]).toBe('A | B')
  })

  it('enters the next body row from a blank row that is not last', () => {
    const edit = editTable(['| A |', '| --- |', '|  |', '| below |'], 2, 2, 'next-row')!
    expect(edit.row).toBe(3)
    expect(edit.lines[edit.row].slice(edit.anchor, edit.head)).toBe('below')
  })
})

describe('table structural edits', () => {
  it('formats ragged content with wide glyphs, source escapes, and per-line indentation intact', () => {
    const lines = ['\t月 | name', '\t:--- | ---:', '\t東京🗼 | a\\|b | tail', '  | é |']
    const edit = editTable(lines, 2, 2, 'format')!
    expect(edit.lines).toEqual([
      '\t| 月     | name |      |',
      '\t| :----- | ---: | ---- |',
      '\t| 東京🗼 | a\\|b | tail |',
      '  | é      |      |      |',
    ])
    expect(edit.lines[2].slice(edit.anchor, edit.head)).toBe('東京🗼')
    expect(edit.head - edit.anchor).toBe(4)
  })

  it('moves column alignment together with content and preserves extra ragged cells', () => {
    const lines = ['  | A | B |', '  | :--- | ---: |', '  | one | two | tail |', '  | four |']
    const moved = editTable(lines, 0, 4, 'move-right')!
    expect(moved.lines.map(tableCells)).toEqual([
      ['B', 'A', ''],
      ['---:', ':---', '----'],
      ['two', 'one', 'tail'],
      ['', 'four', ''],
    ])
    expect(moved.lines[0].slice(moved.anchor, moved.head)).toBe('A')
    const restored = editTable(moved.lines, 0, moved.anchor, 'move-left')!
    expect(restored.lines.map(tableCells)).toEqual([
      ['A', 'B', ''],
      [':---', '---:', '----'],
      ['one', 'two', 'tail'],
      ['four', '', ''],
    ])
    expect(editTable(lines, 0, 4, 'move-left')).toBeNull()
  })

  it('inserts and removes only the requested column, preserving adjacent alignment', () => {
    const lines = ['A | B', ':---: | ---:', 'x | y | orphan']
    const left = editTable(lines, 0, 4, 'column-left')!
    expect(left.lines.map(tableCells)).toEqual([
      ['A', '', 'B', ''],
      [':---:', '---', '---:', '------'],
      ['x', '', 'y', 'orphan'],
    ])
    const right = editTable(lines, 0, 0, 'column-right')!
    expect(right.lines).toEqual(left.lines)
    expect(editTable(right.lines, 0, right.anchor, 'delete-column')?.lines.map(tableCells)).toEqual(
      [
        ['A', 'B', ''],
        [':---:', '---:', '------'],
        ['x', 'y', 'orphan'],
      ],
    )
    expect(editTable(['| A |', '| --- |'], 0, 2, 'delete-column')).toBeNull()
  })

  it('adds, swaps, and deletes body rows without moving or deleting the header', () => {
    const lines = ['| Item | qty |', '| --- | ---: |', '| First | 1 |', '| Last | 2 |']
    expect(editTable(lines, 0, 2, 'row-above')).toBeNull()
    expect(editTable(lines, 0, 2, 'row-down')).toBeNull()
    expect(editTable(lines, 0, 2, 'delete-row')).toBeNull()
    expect(editTable(lines, 1, 2, 'delete-row')).toBeNull()
    expect(editTable(lines, 2, 2, 'row-up')).toBeNull()
    expect(editTable(lines, 3, 2, 'row-down')).toBeNull()
    const added = editTable(lines, 3, 2, 'row-above')!
    expect(added.lines.slice(2).map(tableCells)).toEqual([
      ['First', '1'],
      ['', ''],
      ['Last', '2'],
    ])
    expect(added.row).toBe(3)
    expect(editTable(lines, 0, 2, 'row-below')?.lines[2]).toBe('|       |      |')
    const moved = editTable(lines, 2, 2, 'row-down')!
    expect(moved.lines.slice(2).map(tableCells)).toEqual([
      ['Last', '2'],
      ['First', '1'],
    ])
    expect(
      editTable(moved.lines, moved.row, moved.anchor, 'row-up')?.lines.slice(2).map(tableCells),
    ).toEqual([
      ['First', '1'],
      ['Last', '2'],
    ])
    const deleted = editTable(moved.lines, 3, 2, 'delete-row')!
    expect(deleted.lines.slice(2).map(tableCells)).toEqual([['Last', '2']])
    expect(deleted.row).toBe(2)
  })

  it('renders left, center, and right alignment without losing the selection', () => {
    const lines = ['Key | Value', '--- | ---', 'a | 👩‍💻']
    for (const [action, marker, rendered] of [
      ['align-left', ':----', '| a   | 👩‍💻    |'],
      ['align-center', ':---:', '| a   |  👩‍💻   |'],
      ['align-right', '----:', '| a   |    👩‍💻 |'],
    ] as const) {
      const edit = editTable(lines, 2, 5, action)!
      expect(tableCells(edit.lines[1])).toEqual(['---', marker])
      expect(edit.lines[2]).toBe(rendered)
      expect(edit.lines[2].slice(edit.anchor, edit.head)).toBe('👩‍💻')
    }
  })

  it('sorts signed decimals and naturally numbered text stably in both directions', () => {
    const values = ['-10', 'item 2', '2', 'Item 02', '1.2', '1.10', 'item 10', '-2', '2.0']
    const lines = ['Value | original', '--- | ---', ...values.map((value, i) => `${value} | ${i}`)]
    const ascending = editTable(lines, 4, 0, 'sort-asc')!
    expect(ascending.lines.slice(2).map((line) => tableCells(line)[0])).toEqual([
      '-10',
      '-2',
      '1.10',
      '1.2',
      '2',
      '2.0',
      'item 2',
      'Item 02',
      'item 10',
    ])
    expect(tableCells(ascending.lines[ascending.row])).toEqual(['2', '2'])
    const descending = editTable(lines, 0, 0, 'sort-desc')!
    expect(descending.lines.slice(2).map((line) => tableCells(line)[0])).toEqual([
      'item 10',
      'item 2',
      'Item 02',
      '2',
      '2.0',
      '1.2',
      '1.10',
      '-2',
      '-10',
    ])
    expect(tableCells(descending.lines[0])).toEqual(['Value', 'original'])
  })

  it('leaves document-level commands and non-tables to the caller', () => {
    for (const action of ['insert', 'calculate', 'csv'] as const) {
      expect(editTable(['| A |', '| --- |'], 0, 2, action)).toBeNull()
    }
    expect(editTable(['prose'], 0, 0, 'next')).toBeNull()
    expect(editTable(['a | b', '| not a separator |'], 0, 0, 'format')).toBeNull()
  })
})
