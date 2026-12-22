import { afterEach, describe, expect, it } from 'bun:test'
import { evaluate, parseDql, type DvPage } from '@opal/core/dataview'
import { parseCsvPage, parseDataviewPage } from '@opal/core/metadata'
import { Settings } from 'luxon'

// The native index republishes a new array on every edit but keeps unchanged page
// objects. These tests reuse the same objects across arrays, as the index does.
function table(source: string, pages: readonly DvPage[], origin = 'Dashboard.md') {
  const result = evaluate(parseDql(source), pages, origin)
  if (result.kind !== 'table') throw new Error('expected table result')
  // Links render as { kind: 'link', path }; compare their resolved paths.
  return result.rows.map((row) =>
    row.map((cell) =>
      typeof cell === 'object' && cell && 'kind' in cell && cell.kind === 'link' ? cell.path : cell,
    ),
  )
}

describe('page values reused across snapshots', () => {
  const zone = Settings.defaultZone
  afterEach(() => {
    Settings.defaultZone = zone
  })

  it('preserves numeric inline types without consuming lists or quoted text', () => {
    const page = parseDataviewPage('S.md', 'a:: -002.5\nb:: 01, 02\nc:: "007"\nd:: 1e3')
    expect(table('TABLE WITHOUT ID a, b, c, d', [page])).toEqual([[-2.5, [1, 2], '007', '1e3']])
  })

  it('keeps deferred file fields and tasks consistent after a field-only query', () => {
    const source = parseDataviewPage('S.md', '---\nfile: custom\nrank: 1\n---\n- [ ] See [[T]]')
    const target = parseDataviewPage('T.md', '[[S]]')
    const pages = [source]
    const query =
      'TABLE WITHOUT ID file.fields.file, file.tasks.completed, length(file.inlinks) WHERE rank'
    expect(table('TABLE WITHOUT ID rank', pages)).toEqual([[1]])
    expect(table(query, [source, target])).toEqual([['custom', [false], 1]])
    expect(table(query, pages)).toEqual([['custom', [false], 0]])
    expect(evaluate(parseDql('TASK WHERE file.name = "S"'), pages)).toMatchObject({
      kind: 'task',
      tasks: [{ task: { path: 'S.md', checked: false } }],
    })
  })

  it('preserves exact, folded and closest-basename precedence after a field-only query', () => {
    const pages = [
      parseDataviewPage('A/Dashboard.md', 'rank:: 1'),
      parseDataviewPage('A/Case.md', ''),
      parseDataviewPage('A/CASE.md', ''),
      parseDataviewPage('B/Note.md', ''),
      parseDataviewPage('A/Nested/Note.md', ''),
    ]
    const origin = 'A/Dashboard.md'
    expect(table('TABLE WITHOUT ID rank WHERE rank', pages, origin)).toEqual([[1]])
    expect(
      table('TABLE WITHOUT ID [[Case]], [[case]], [[Note]] WHERE rank', pages, origin),
    ).toEqual([['A/Case.md', 'A/CASE.md', 'A/Nested/Note.md']])
  })

  it('re-resolves links when a target appears, moves closer or disappears', () => {
    const source = parseDataviewPage('A/S.md', '---\nref: "[[Note]]"\n---\n[[Note]]')
    const far = parseDataviewPage('X/Note.md', '')
    const near = parseDataviewPage('A/Note.md', '')
    const query = 'TABLE WITHOUT ID ref, file.outlinks[0] WHERE file.name = "S"'
    expect(table(query, [source])).toEqual([['Note', 'Note']])
    expect(table(query, [source, far])).toEqual([['X/Note.md', 'X/Note.md']])
    expect(table(query, [source, far, near])).toEqual([['A/Note.md', 'A/Note.md']])
    expect(table(query, [source, far])).toEqual([['X/Note.md', 'X/Note.md']])
    expect(table(query, [source])).toEqual([['Note', 'Note']])
  })

  it('re-resolves frontmatter links that no body link backs', () => {
    const source = parseDataviewPage('A/S.md', '---\nref: "[[Note]]"\n---\n')
    const note = parseDataviewPage('A/Note.md', '')
    const query = 'TABLE WITHOUT ID file.name FROM "A" WHERE ref = [[A/Note]] AND file.name = "S"'
    expect(table(query, [source])).toEqual([])
    expect(table(query, [source, note])).toEqual([['S']])
    expect(table(query, [source])).toEqual([])
  })

  it('updates inlinks of an unchanged page when a linking page changes or goes away', () => {
    const target = parseDataviewPage('Target.md', '')
    const first = parseDataviewPage('One.md', '[[Target]]')
    const second = parseDataviewPage('Two.md', '[[Target]]')
    const edited = parseDataviewPage('One.md', 'no link now')
    const count = 'TABLE WITHOUT ID length(file.inlinks) WHERE file.name = "Target"'
    expect(table(count, [target, first, second])).toEqual([[2]])
    expect(table(count, [target, edited, second])).toEqual([[1]])
    expect(table(count, [target, second])).toEqual([[1]])
    expect(table(count, [target])).toEqual([[0]])
    expect(table(count, [target, first, second])).toEqual([[2]])
  })

  it('shows an edit while every other page keeps its value', () => {
    const pages = Array.from({ length: 5 }, (_, i) =>
      parseDataviewPage(`n/${i}.md`, `---\nrank: ${i}\n---\n[[${(i + 1) % 5}]]`),
    )
    const query =
      'TABLE WITHOUT ID rank, file.outlinks[0], length(file.inlinks) FROM "n" SORT rank DESC'
    const before = table(query, pages)
    const revised = pages.with(2, parseDataviewPage('n/2.md', '---\nrank: 50\n---\n[[n/4]]'))
    expect(table(query, revised)).toEqual([
      [50, 'n/4.md', 1],
      [4, 'n/0.md', 2],
      [3, 'n/4.md', 0],
      [1, 'n/2.md', 1],
      [0, 'n/1.md', 1],
    ])
    expect(table(query, pages)).toEqual(before)
  })

  it('uses the same zone for cached fields and newly requested file dates', () => {
    const page = parseDataviewPage('Dated.md', '---\ndate: 2025-03-01\n---')
    page.mtime = Date.UTC(2025, 2, 1, 23, 30)
    const pages = [page]
    Settings.defaultZone = 'UTC'
    expect(table('TABLE WITHOUT ID dateformat(date, "ZZ")', pages)).toEqual([['+00:00']])
    Settings.defaultZone = 'Asia/Tokyo'
    const query =
      'TABLE WITHOUT ID dateformat(date, "ZZ"), dateformat(file.mtime, "ZZ"), file.mday.day'
    expect(table(query, pages)).toEqual([['+09:00', '+09:00', 2]])
  })

  it('keeps dates in the zone that is current for each snapshot', () => {
    const page = parseDataviewPage('Dated.md', '')
    page.mtime = Date.UTC(2025, 2, 1, 23, 30)
    const query = 'TABLE WITHOUT ID dateformat(file.mtime, "yyyy-MM-dd HH:mm"), file.mday.day'
    const rows = ['UTC', 'Asia/Tokyo', 'UTC'].map((name) => {
      Settings.defaultZone = name
      return table(query, [page])[0]
    })
    expect(rows).toEqual([
      ['2025-03-01 23:30', 1],
      ['2025-03-02 08:30', 2],
      ['2025-03-01 23:30', 1],
    ])
  })

  it('re-resolves CSV link cells and keeps typed cells', () => {
    const csv = parseCsvPage('Data/links.csv', 'ref,n\r\n[[Note]],007\r\n')
    const note = parseDataviewPage('Data/Note.md', '')
    // No page links to a CSV row, so only the recorded resolutions can notice the target.
    const query = 'TABLE WITHOUT ID meta(ref).path, n FROM csv("links.csv")'
    expect(table(query, [csv], 'Data/Dash.md')).toEqual([['Note', 7]])
    expect(table(query, [csv, note], 'Data/Dash.md')).toEqual([['Data/Note.md', 7]])
    expect(table(query, [csv], 'Data/Dash.md')).toEqual([['Note', 7]])
  })
})
