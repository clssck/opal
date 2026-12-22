import { expect, test } from 'bun:test'
import { calculateTable } from '../src/tableFormula'

const inventory = [
  '| Item | Grams | Mean |',
  '| :--- | ---: | :---: |',
  String.raw`| Apples\|green | 2 | |`,
  '| [[Fruit|Pears]] | 4 | |',
  '| **Total** | | |',
]

test('calculates totals and means over data rows without changing headings, alignments or Markdown', () => {
  const formulas = ['<!-- TBLFM: @>$2=sum(@I..@-1)::@>$3=mean(@I$2..@-1) -->']
  expect(calculateTable(inventory, formulas)).toEqual([
    ...inventory.slice(0, -1),
    '| **Total** | 6 | 3 |',
  ])
})

test('evaluates chained and separate formulas in reading order', () => {
  const table = ['| Input | Doubled | Result |', '| --- | --- | --- |', '| 4 | | |', '| 5 | | |']
  const formulas = [
    '<!-- TBLFM: @I$2..@>$2=($1 * 2)::@2$3=($2 + 1) -->',
    '<!-- TBLFM: @3$3=(@-1$3 / 2);%.2f -->',
  ]
  expect(calculateTable(table, formulas)).toEqual([
    ...table.slice(0, 2),
    '| 4 | 8 | 9 |',
    '| 5 | 10 | 4.50 |',
  ])
})

test('copies the raw Markdown text of a referenced cell on a changed row', () => {
  expect(calculateTable(inventory, ['<!-- TBLFM: @2$3=$1 -->'])).toEqual([
    ...inventory.slice(0, 2),
    String.raw`| Apples\|green | 2 | Apples\|green |`,
    ...inventory.slice(3),
  ])
})

test('rejects ragged tables instead of shifting or dropping cells', () => {
  expect(() =>
    calculateTable([...inventory, '| Too short | 4 |'], ['<!-- TBLFM: @>$2=1 -->']),
  ).toThrow(/same number of cells/)
})

const invalidFormulas = [
  [
    '<!-- TBLFM: @>$2=sum(@I..@999999999999999999999) -->',
    /reference @999\d+ is outside the table/,
  ],
  ['<!-- TBLFM: @>$2=sum($-99999999999999999..$>) -->', /reference \$-999\d+ is outside the table/],
  ['<!-- TBLFM: @I$1..@>$99999999999999999=3 -->', /reference \$999\d+ is outside the table/],
  ['<!-- TBLFM: @2$2=@-1 -->', /divider row/],
  ['<!-- TBLFM: @>$2=(1 / 0) -->', /not a finite number/],
  ['<!-- TBLFM: @>$2=median(@I..@-1) -->', /could not be parsed/],
] as const

for (const [formula, message] of invalidFormulas) {
  test(`rejects unsafe or unsupported formula ${formula}`, () => {
    expect(() => calculateTable(inventory, [formula])).toThrow(message)
  })
}

test('rejects a result that would hide the neighboring cell separators', () => {
  const table = [...inventory.slice(0, 2), '| `draft | 4 | |']
  expect(() => calculateTable(table, ['<!-- TBLFM: @2$3=$1 -->'])).toThrow(
    /would change the Markdown table structure/,
  )
})

test('a later formula failure does not mutate the source rows or formula comments', () => {
  const table = [...inventory]
  const formulas = ['<!-- TBLFM: @>$2=1 -->', '<!-- TBLFM: @>$3=$+1 -->']
  expect(() => calculateTable(table, formulas)).toThrow(/TBLFM line 2: .*missing cell/)
  expect(table).toEqual(inventory)
  expect(formulas).toEqual(['<!-- TBLFM: @>$2=1 -->', '<!-- TBLFM: @>$3=$+1 -->'])
})
