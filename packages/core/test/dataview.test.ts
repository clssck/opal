import { DataviewError, type DvLink, type DvPage, evaluate, parseDql } from '@opal/core/dataview'
import type { TaskItem } from '@opal/core/tasks'
import { afterEach, describe, expect, it } from 'bun:test'
import { Settings } from 'luxon'

function task(path: string, line: number, text: string, checked: boolean, due?: string): TaskItem {
  return {
    path,
    line,
    checked,
    status: checked ? 'done' : 'todo',
    text,
    raw: text,
    due,
    priority: 'none',
    tags: [],
  }
}

const pages: DvPage[] = [
  {
    path: 'Projects/A.md',
    name: 'A',
    folder: 'Projects',
    link: 'Projects/A',
    tags: ['project', 'work'],
    fields: { rating: '5', status: 'open' },
    tasks: [task('Projects/A.md', 4, 'ship docs', false, '2026-06-26')],
  },
  {
    path: 'Projects/B.md',
    name: 'B',
    folder: 'Projects',
    link: 'Projects/B',
    tags: ['project'],
    fields: { rating: '3', status: 'open' },
    tasks: [
      task('Projects/B.md', 2, 'done thing', true),
      task('Projects/B.md', 3, 'triage bug', false, '2026-06-25'),
    ],
  },
  {
    path: 'Archive/C.md',
    name: 'C',
    folder: 'Archive',
    link: 'Archive/C',
    tags: ['archive'],
    fields: { rating: '4', status: 'closed' },
    tasks: [],
  },
]

describe('Dataview parser and evaluator', () => {
  it('evaluates TABLE with WHERE, SORT, and LIMIT', () => {
    const result = evaluate(
      parseDql(
        'TABLE WITHOUT ID file.name AS "Name", rating WHERE status = "open" SORT rating DESC LIMIT 2',
      ),
      pages,
    )
    expect(result.kind).toBe('table')
    if (result.kind !== 'table') throw new Error('expected table result')
    expect(result.headers).toEqual(['Name', 'rating'])
    expect(result.rows).toEqual([
      ['A', '5'],
      ['B', '3'],
    ])
  })

  it('evaluates LIST FROM #tag with default file links', () => {
    const result = evaluate(parseDql('LIST FROM #project SORT file.name ASC'), pages)
    expect(result.kind).toBe('list')
    if (result.kind !== 'list') throw new Error('expected list result')
    expect(result.items.map((item) => (isLink(item) ? item.label : ''))).toEqual(['A', 'B'])
  })

  it('evaluates TASK queries over task fields', () => {
    const result = evaluate(parseDql('TASK WHERE checked = false SORT due ASC'), pages)
    expect(result.kind).toBe('task')
    if (result.kind !== 'task') throw new Error('expected task result')
    expect(result.tasks.map((row) => row.task.text)).toEqual(['triage bug', 'ship docs'])
  })

  it('combines nested tag and folder filters, bracketed fields, aliases and numeric sorting', () => {
    const books = ['3', '10', '7'].map((rating, i) => ({
      ...pages[i],
      tags: ['reading/Books'],
      fields: { 'star rating': rating, authors: ['Ada', 'Ben'] },
    }))
    const result = evaluate(
      parseDql(`TABLE WITHOUT ID file.fields["star rating"] AS Rating, authors[1]
      FROM #reading AND !"Archive"
      WHERE contains(file.tags, "#reading/books")
      SORT file.fields["star rating"] DESC`),
      books,
    )
    expect(result).toEqual({
      kind: 'table',
      headers: ['Rating', 'authors[1]'],
      rows: [
        ['10', 'Ben'],
        ['3', 'Ben'],
      ],
    })
  })

  it('pairs projected values with the right note after sorting and limiting', () => {
    expect(evaluate(parseDql('LIST rating FROM #project SORT rating ASC LIMIT 1'), pages)).toEqual({
      kind: 'list',
      ids: [{ kind: 'link', path: 'Projects/B.md', label: 'B', target: 'Projects/B' }],
      items: ['3'],
    })
  })

  it('matches task tags with a leading hash independently of the page tags', () => {
    const tagged = { ...pages[0].tasks[0], tags: ['shopping'] }
    const result = evaluate(parseDql('TASK WHERE !completed AND contains(tags, "#shopping")'), [
      { ...pages[0], tasks: [tagged] },
      { ...pages[1], tags: ['shopping'] },
    ])
    expect(result).toMatchObject({ kind: 'task', tasks: [{ task: tagged }] })
  })

  it('supports explicit projected lists without dropping false or zero values', () => {
    const result = evaluate(
      parseDql('LIST WITHOUT ID score FROM #project'),
      pages.map((p, i) => ({
        ...p,
        fields: { score: i === 0 ? 0 : false },
      })),
    )
    expect(result).toEqual({ kind: 'list', items: [0, false] })
  })

  it('selects only incomplete tasks without changing != or checked semantics', () => {
    const result = evaluate(
      parseDql('TASK FROM "Projects" WHERE !completed AND task.completed != true SORT due ASC'),
      pages,
    )
    expect(result).toEqual(evaluate(parseDql('TASK WHERE checked = false SORT due ASC'), pages))
  })

  it.each([
    'LIST WITHOUT ID FROM (',
    'LIST authors[1 + ]',
    'LIST authors[func()]',
    'LIST window.alert("x")',
  ])('rejects invalid DQL: %s', (query) => {
    expect(() => parseDql(query)).toThrow(DataviewError)
  })

  it('sorts mappings with shadowed conversion methods without treating them as text needles', () => {
    const notes = pages.slice(0, 2).map((page, i) => ({
      ...page,
      fields: { info: { toString: 2 - i, valueOf: false } },
    }))
    expect(evaluate(parseDql('LIST WITHOUT ID info.toString SORT info ASC'), notes)).toEqual({
      kind: 'list',
      items: [1, 2],
    })
    expect(evaluate(parseDql('LIST WHERE contains(file.name, info)'), notes)).toEqual({
      kind: 'list',
      items: [],
    })
  })

  it.each([
    ['LIST\nFROM #', 'line 2, column 6'],
    ['TABLE rating\r\nWHERE rating >', 'line 2, column 15'],
    ['LIST "𠮷" +', 'line 1, column 10'],
    ['TASK\nWHERE text = "open', 'line 2, column 14'],
  ])('locates invalid syntax in the query: %s', (query, position) => {
    expect(() => parseDql(query)).toThrow(position)
  })

  describe('repeated snapshots', () => {
    const zone = Settings.defaultZone
    afterEach(() => {
      Settings.defaultZone = zone
    })
    const note = (fields: DvPage['fields']): DvPage[] => [{ ...pages[0], tasks: [], fields }]
    const clock = parseDql('TABLE WITHOUT ID dateformat(published, "yyyy-MM-dd HH:mm ZZ")')

    it('parses frontmatter dates in the zone that is current for each snapshot', () => {
      const fields = { published: '2025-03-01T10:00' }
      const rows = ['UTC', 'Asia/Tokyo', 'America/New_York', 'UTC'].map((name) => {
        Settings.defaultZone = name
        const result = evaluate(clock, note(fields))
        if (result.kind !== 'table') throw new Error('expected table result')
        return result.rows[0][0]
      })
      expect(rows).toEqual([
        '2025-03-01 10:00 +00:00',
        '2025-03-01 10:00 +09:00',
        '2025-03-01 10:00 -05:00',
        '2025-03-01 10:00 +00:00',
      ])
    })

    it('resolves a repeated frontmatter link against each snapshot', () => {
      const query = parseDql('LIST WITHOUT ID ref WHERE file.name = "A"')
      const link = (extra: DvPage[]) => evaluate(query, [...note({ ref: '[[Target]]' }), ...extra])
      const missing = link([])
      const found = link([
        { ...pages[2], path: 'Deep/Target.md', name: 'Target', link: 'Deep/Target' },
      ])
      expect(missing).toMatchObject({ items: [{ kind: 'link', path: 'Target' }] })
      expect(found).toMatchObject({ items: [{ kind: 'link', path: 'Deep/Target.md' }] })
      expect(link([])).toEqual(missing)
    })

    it('keeps field names that differ only by case or spacing distinct', () => {
      const result = evaluate(
        parseDql('TABLE WITHOUT ID star-rating, star, STAR'),
        note({ 'Star Rating': 5, STAR: 1 }),
      )
      expect(result).toMatchObject({ rows: [[5, 1, 1]] })
      expect(evaluate(parseDql('LIST WITHOUT ID star'), note({ Star: 'a' }))).toMatchObject({
        items: ['a'],
      })
    })
  })

  it('allows a file-only table, but rejects a malformed filter', () => {
    expect(evaluate(parseDql('TABLE WHERE status = "closed"'), pages)).toMatchObject({
      kind: 'table',
      headers: ['File'],
      rows: [[{ path: 'Archive/C.md' }]],
    })
    expect(() => parseDql('TABLE WHERE rating =')).toThrow(DataviewError)
  })
})

function isLink(value: unknown): value is DvLink {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'link'
}
