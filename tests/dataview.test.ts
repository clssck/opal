import { describe, expect, it } from 'vitest'
import { DataviewError, type DvLink, type DvPage, evaluate, parseDql } from '../src/dataview'
import { parseMarkdown } from '../src/metadata/parse'
import type { TaskItem } from '../src/metadata/types'

function task(path: string, line: number, text: string, checked: boolean, due?: string): TaskItem {
  return {
    path,
    line,
    checked,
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

describe('Dataview-lite parser and evaluator', () => {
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

  it('indexes Dataview inline fields into FileMeta.fields', () => {
    const meta = parseMarkdown(
      'Example.md',
      [
        '---',
        'rating: 1',
        'status: fm',
        '---',
        'Rating:: 5',
        '`Ignored:: nope`',
        'Text [Status:: open] and (Due-Date:: 2026-06-25)',
      ].join('\n'),
    )
    expect(meta.fields.rating).toBe('5')
    expect(meta.fields.status).toBe('open')
    expect(meta.fields['due-date']).toBe('2026-06-25')
    expect(meta.fields.ignored).toBeUndefined()
  })

  it('throws DataviewError on parse failure', () => {
    expect(() => parseDql('TABLE WHERE rating = 1')).toThrow(DataviewError)
  })
})

function isLink(value: unknown): value is DvLink {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'link'
}
