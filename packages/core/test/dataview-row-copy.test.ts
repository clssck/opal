import { describe, expect, it } from 'bun:test'
import { evaluate, parseDql, type DvPage } from '@opal/core/dataview'
import { parseDataviewPage } from '@opal/core/metadata'
import {
  dictionary,
  fieldKey,
  lazyDictionary,
  markAccessorRow,
  mergedValue,
} from '../src/dataview/vendor/util/dictionary'

function accessorRow(loads: { count: number }, extra: Record<string, unknown> = {}) {
  const row: Record<string | symbol, unknown> = { first: 1, ...extra }
  Object.defineProperty(row, 'file', {
    get() {
      loads.count++
      return { name: 'loaded' }
    },
    enumerable: true,
    configurable: true,
  })
  row.last = 2
  markAccessorRow(row, ['file'])
  return row as Record<string, unknown>
}

describe('lazyDictionary', () => {
  it('copies accessors without running them and settles them once', () => {
    const loads = { count: 0 }
    const symbol = Symbol('task')
    const source = accessorRow(loads, { [symbol]: 'kept' })
    const copy = lazyDictionary(source)
    expect(Object.getPrototypeOf(copy)).toBeNull()
    expect(Object.keys(copy)).toEqual(['first', 'file', 'last'])
    expect((copy as Record<symbol, unknown>)[symbol]).toBe('kept')
    expect(loads.count).toBe(0)
    const second = lazyDictionary(copy)
    expect(loads.count).toBe(0)
    expect(copy.file).toBe(copy.file)
    expect(loads.count).toBe(1)
    expect(second.file).toEqual({ name: 'loaded' })
    expect(loads.count).toBe(2)
    expect(Object.getOwnPropertyDescriptor(copy, 'file')).toMatchObject({
      enumerable: true,
      writable: true,
    })
    // The source is untouched and still lazy.
    expect(Object.getOwnPropertyDescriptor(source, 'file')).toMatchObject({
      get: expect.any(Function),
    })
  })

  it('never restores an overridden or deleted field on an earlier copy', () => {
    const first = lazyDictionary(accessorRow({ count: 0 }))
    const second = lazyDictionary(first)
    const third = lazyDictionary(second)
    first.file = 'override'
    delete second.file
    expect(third.file).toEqual({ name: 'loaded' })
    expect(first.file).toBe('override')
    expect(Object.hasOwn(second, 'file')).toBe(false)
    expect(lazyDictionary(first).file).toBe('override')
  })

  it('lets an override replace an accessor without running it', () => {
    const loads = { count: 0 }
    const copy = lazyDictionary(accessorRow(loads))
    copy.file = 'override'
    expect(copy.file).toBe('override')
    expect(Object.keys(copy)).toEqual(['first', 'file', 'last'])
    expect(loads.count).toBe(0)
  })

  it('reads an accessor row the way Object.assign does, including own __proto__ keys', () => {
    const loads = { count: 0 }
    const source = accessorRow(loads)
    Object.defineProperty(source, '__proto__', { value: 'own', enumerable: true })
    Object.defineProperty(source, 'hidden', { value: 'no', enumerable: false })
    const lazy = lazyDictionary(source)
    const eager = dictionary(source)
    expect(Object.keys(lazy)).toEqual(Object.keys(eager))
    expect(Object.getPrototypeOf(lazy)).toBeNull()
    expect(Object.hasOwn(lazy, '__proto__')).toBe(true)
    expect({ ...lazy }).toEqual({ ...eager })
    expect('hidden' in lazy).toBe(false)
  })

  it('copies rows that were not registered eagerly', () => {
    const plain: Record<string, unknown> = { a: 1 }
    let reads = 0
    Object.defineProperty(plain, 'b', {
      get() {
        reads++
        return 2
      },
      enumerable: true,
    })
    expect(lazyDictionary(plain)).toEqual({ a: 1, b: 2 })
    expect(reads).toBe(1)
  })
})

describe('mergedValue', () => {
  const base = { This: 'g', alpha: 'ga', Beta: 'gb', 2: 'two' }
  const overrides = { this: 'o', ALPHA: 'oa', gamma: 'og', Gamma: 'og2', beta: 'ob' }
  const names = [
    'This',
    'this',
    'THIS',
    'alpha',
    'Alpha',
    'ALPHA',
    'Beta',
    'beta',
    'BETA',
    'gamma',
    'GAMMA',
    '2',
    'none',
  ]
  it('matches reading from the merged dictionary', () => {
    for (const name of names) {
      const merged = dictionary<string>(base, overrides)
      const key = fieldKey(merged, name)
      expect(mergedValue(base, overrides, name)).toBe(key === undefined ? undefined : merged[key])
    }
  })
})

function table(source: string, pages: readonly DvPage[], origin = '') {
  const result = evaluate(parseDql(source), pages, origin)
  if (result.kind !== 'table') throw new Error('expected table')
  return result.rows.map((row) =>
    row.map((cell) =>
      typeof cell === 'object' && cell && 'kind' in cell && cell.kind === 'link' ? cell.path : cell,
    ),
  )
}

interface CountedPage {
  page: DvPage
  loads: { count: number }
}

describe('shared query behaviour over lazy file rows', () => {
  function counted(name: string, body: string): CountedPage {
    const page = parseDataviewPage(`${name}.md`, body)
    const loads = { count: 0 }
    Object.defineProperty(page, 'size', {
      get() {
        loads.count++
        return name.length
      },
    })
    return { page, loads }
  }
  let sources: CountedPage[] = []
  const reads = () => sources.map((source) => source.loads.count)
  // A page's file data is memoized across queries, so every query gets new pages.
  function fresh() {
    sources = [
      counted('A', '---\nchoices: [1, 2]\nrank: 3\n---\n- [ ] One'),
      counted('Bb', '---\nchoices: [2, 3]\nrank: 1\n---\n- [ ] Two'),
      counted('Ccc', '---\nchoices: [4]\nrank: 2\n---\n'),
    ]
    return sources.map((source) => source.page)
  }

  it('builds file data only for flattened rows that are still read', () => {
    expect(table('TABLE WITHOUT ID rank FLATTEN choices AS pick WHERE pick = 2', fresh())).toEqual([
      [3],
      [1],
    ])
    expect(reads()).toEqual([0, 0, 0])
    expect(
      table(
        'TABLE WITHOUT ID file.name, file.size, pick FLATTEN choices AS pick WHERE pick = 2 SORT file.name DESC',
        fresh(),
      ),
    ).toEqual([
      ['Bb', 2, 2],
      ['A', 1, 2],
    ])
    expect(reads()).toEqual([1, 1, 0])
  })

  it('lets FLATTEN overwrite file, and lets later FLATTENs read the original', () => {
    expect(table('TABLE WITHOUT ID file FLATTEN choices AS file WHERE file > 2', fresh())).toEqual([
      [3],
      [4],
    ])
    expect(reads()).toEqual([0, 0, 0])
    expect(
      table(
        'TABLE WITHOUT ID file.name, pick, tag FLATTEN choices AS pick FLATTEN file.tasks AS tag WHERE pick = 2',
        fresh(),
      ),
    ).toHaveLength(2)
  })

  it('keeps grouped rows readable and lets lambdas shadow file', () => {
    expect(
      table(
        'TABLE WITHOUT ID pick, rows.file.name FLATTEN choices AS pick GROUP BY pick SORT pick',
        fresh(),
      ),
    ).toEqual([
      [1, ['A']],
      [2, ['A', 'Bb']],
      [3, ['Bb']],
      [4, ['Ccc']],
    ])
    expect(
      table(
        'TABLE WITHOUT ID map(choices, (file) => file * 2), map(choices, (c) => file.name + c)',
        fresh(),
      ),
    ).toEqual([
      [
        [2, 4],
        ['A1', 'A2'],
      ],
      [
        [4, 6],
        ['Bb2', 'Bb3'],
      ],
      [[8], ['Ccc4']],
    ])
    expect(reads()).toEqual([1, 1, 1])
  })

  it('keeps task identity through FLATTEN and GROUP BY', () => {
    const result = evaluate(parseDql('TASK FLATTEN [1, 2] AS n GROUP BY n'), fresh())
    if (result.kind !== 'task') throw new Error('expected tasks')
    expect(result.tasks.map((task) => [task.task.text, task.groups])).toEqual([
      ['One', [1]],
      ['Two', [1]],
      ['One', [2]],
      ['Two', [2]],
    ])
  })

  it('reads row.field from the row first, then globals, ignoring case', () => {
    const page = parseDataviewPage('Home.md', '---\nthis: mine\nTitle: Hi\n---')
    const other = parseDataviewPage('Other.md', '')
    expect(() => table('TABLE WITHOUT ID row[1]', [page, other])).toThrow(
      'can only index into objects',
    )
    expect(
      table('TABLE WITHOUT ID row.this, row.TITLE, row.Missing, row.FILE.name', [page, other]),
    ).toEqual([
      ['mine', 'Hi', null, 'Home'],
      [{}, null, null, 'Other'],
    ])
    expect(table('TABLE WITHOUT ID row.THIS FROM "Home.md"', [page, other], 'Other.md')).toEqual([
      ['mine'],
    ])
    expect(
      table('TABLE WITHOUT ID row.THIS.file.name FROM "Other.md"', [page, other], 'Other.md'),
    ).toEqual([['Other']])
  })
})

describe('sorting', () => {
  const values = ['b', 10, '"9"', '"10"', true, undefined, 2, 'abc']
  const names = 'abcdefgh'
  const pages = values.map((value, index) =>
    parseDataviewPage(
      `${names[index]}.md`,
      value === undefined
        ? ''
        : `---\nv: ${typeof value === 'string' && !value.startsWith('"') ? JSON.stringify(value) : value}\n---`,
    ),
  )
  const expected = ['f', 'e', 'g', 'b', 'c', 'd', 'h', 'a']
  it('orders mixed types, numeric text and nulls, and reverses for DESC', () => {
    expect(table('TABLE WITHOUT ID file.name SORT v', pages).flat()).toEqual(expected)
    expect(table('TABLE WITHOUT ID file.name SORT v DESC', pages).flat()).toEqual(
      [...expected].reverse(),
    )
  })

  it('breaks ties with later keys in each direction and keeps ties stable', () => {
    const rows = [
      ['p', 1, 'x'],
      ['q', 2, 'x'],
      ['r', 1, 'y'],
      ['s', 2, 'y'],
      ['t', 1, 'x'],
    ].map(([name, a, b]) => parseDataviewPage(`${name}.md`, `---\na: ${a}\nb: ${b}\n---`))
    expect(table('TABLE WITHOUT ID file.name SORT a DESC, b ASC', rows).flat()).toEqual([
      'q',
      's',
      'p',
      't',
      'r',
    ])
    expect(table('TABLE WITHOUT ID file.name SORT a, b DESC', rows).flat()).toEqual([
      'r',
      'p',
      't',
      's',
      'q',
    ])
    expect(table('TABLE WITHOUT ID a, length(rows) GROUP BY a SORT a DESC', rows)).toEqual([
      [2, 2],
      [1, 3],
    ])
  })
})
