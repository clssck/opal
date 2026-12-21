import { type DvPage, evaluate, parseDql } from '@opal/core/dataview'
import { parseCsvPage, parseDataviewPage } from '@opal/core/metadata'
import { describe, expect, it } from 'vitest'
import { queryPageMode } from '../src/dataview'

const origin = 'Notes/Dashboard.md'

const full: DvPage[] = [
  parseDataviewPage(
    origin,
    '---\ntitle: Dashboard\n---\n[[A]] [[B]]\n- [ ] dashboard task\n- list item',
  ),
  parseDataviewPage(
    'Notes/A.md',
    [
      '---',
      'tags: [book/sf]',
      'rank: 3',
      'rating: 5',
      'status: open',
      'author: "[[People/Jules]]"',
      'due: 2026-03-04',
      'details: {estimate: 1.5}',
      '---',
      'Score:: 12',
      '[[B]] [[Dashboard]]',
      '- [ ] ship #book',
      '  - nested item',
    ].join('\n'),
  ),
  parseDataviewPage(
    'Notes/B.md',
    '---\ntags: [book]\nrank: 10\nrating: 2\nstatus: closed\n---\n[[A]]\n- [x] done',
  ),
  parseDataviewPage('Notes/Sub/C.md', '---\nrank: 7\nrating: 4\nstatus: open\n---\n- [ ] later'),
  parseDataviewPage('People/Jules.md', '---\nname: Jules Verne\naliases: [JV]\n---\n[[A]]'),
  parseDataviewPage('Other/D.md', '---\nrank: 99\n---\n'),
  parseCsvPage('Notes/data.csv', 'name,rank\nx,1\ny,2'),
]

// What a fields-only page set carries: no outlinks, lists, tasks or CSV pages.
const stripped: DvPage[] = full
  .filter((page) => !page.csv)
  .map(({ outlinks: _outlinks, lists: _lists, ...page }) => ({ ...page, tasks: [] }))

function run(dql: string, pages: readonly DvPage[]) {
  return evaluate(parseDql(dql), pages, origin)
}

const fieldQueries = [
  'TABLE WITHOUT ID rank AS Rank FROM "Notes" SORT rank DESC LIMIT 10',
  'TABLE rating, status FROM "Notes" WHERE status = "open" SORT rating DESC LIMIT 5',
  'LIST FROM "Notes"',
  'LIST rating WHERE rating > 2 SORT rating ASC',
  'TABLE file.name, file.folder, file.path, file.link, file.tags, file.ext, file.size FROM "Notes" SORT file.name',
  'TABLE file.ctime, file.mtime, file.cday, file.day, file.aliases, file.etags SORT file.name',
  'TABLE file.frontmatter.rank, file.fields.status, file.fields["Score"] SORT file.name',
  'TABLE details.estimate, Score, due, author, author.name FROM "Notes" WHERE author',
  'TABLE author.name FROM "Notes" SORT author.name',
  'LIST FROM #book WHERE contains(file.tags, "#book") SORT file.name DESC',
  'LIST FROM "Notes" AND !#book',
  'LIST FROM "Notes" OR "Other" SORT rank DESC',
  'TABLE WITHOUT ID lower(status) + "!" AS S, choice(rating > 3, "hi", "lo") FROM "Notes"',
  'TABLE rating WHERE !(status = "closed") AND rating >= 2 SORT status ASC, rating DESC LIMIT 3',
  'LIST WITHOUT ID file.name + ": " + string(rank) FROM "Notes" SORT rank',
  'TABLE',
  'LIST',
]

describe('queryPageMode', () => {
  it.each(fieldQueries)('selects fields pages with identical output: %s', (dql) => {
    expect(queryPageMode(dql)).toBe('fields')
    expect(run(dql, stripped)).toEqual(run(dql, full))
  })

  it('keeps the stripped result usable on the stress dashboard', () => {
    const dql = 'TABLE WITHOUT ID rank AS Rank FROM "Notes" SORT rank DESC LIMIT 10'
    expect(run(dql, stripped)).toEqual({
      kind: 'table',
      headers: ['Rank'],
      rows: [[10], [7], [3], [null]],
    })
  })

  // Each of these reads data a fields-only page set omits, so the stripped
  // result genuinely differs (checked separately below where it is observable).
  const unsafeQueries = [
    'TASK',
    'TASK WHERE !completed',
    'TABLE file.tasks FROM "Notes"',
    'TABLE file.lists FROM "Notes"',
    'TABLE file.outlinks FROM "Notes"',
    'TABLE file.inlinks FROM "Notes"',
    'TABLE length(file.tasks) FROM "Notes"',
    'TABLE rank FROM "Notes" WHERE length(file.outlinks) > 0',
    'LIST FROM "Notes" SORT length(file.inlinks) DESC',
    'TABLE file.starred FROM "Notes"',
    'TABLE file FROM "Notes"',
    'LIST file',
    'TABLE author.file.tasks FROM "Notes"',
    'TABLE author.File.inlinks FROM "Notes"',
    'TABLE file.fields.author.file.outlinks FROM "Notes"',
    'TABLE file.link.file.lists FROM "Notes"',
    'TABLE author["file"].tasks FROM "Notes"',
    'TABLE author["fi" + "le"].tasks FROM "Notes"',
    'TABLE this.rank FROM "Notes"',
    'TABLE rank FROM "Notes" WHERE this.rank',
    'TABLE row FROM "Notes"',
    'TABLE row.file.tasks FROM "Notes"',
    'TABLE rank FROM csv("data.csv")',
    'TABLE rank FROM "Notes/data.csv"',
    'TABLE rank FROM "Notes" OR csv("data.csv")',
    'LIST FROM [[A]]',
    'LIST FROM outgoing([[A]])',
    'LIST FROM [[A]] AND "Notes"',
    'LIST FROM !outgoing([[A]])',
    'TABLE rows.file.name FROM "Notes" GROUP BY status',
    'TABLE rank FROM "Notes" GROUP BY status',
    'LIST FROM "Notes" GROUP BY file.folder',
    'LIST FROM "Notes" FLATTEN file.tasks AS t',
    'TABLE t FROM "Notes" FLATTEN tags AS t',
    'LIST FROM "Notes" LIMIT length(file.tasks)',
    'LIST FROM "Notes" LIMIT rank',
    'LIST FROM "Notes" WHERE any(file.tasks, (t) => !t.completed)',
    'LIST FROM "Notes" WHERE all(tags, (t) => t)',
    'TABLE map(tags, (t) => t) FROM "Notes"',
    'TABLE [file.tasks] FROM "Notes"',
    'TABLE {x: file.outlinks} FROM "Notes"',
    'TABLE meta([[A]]).path FROM "Notes"',
    'TABLE link("A").file.tasks FROM "Notes"',
    'TABLE extract(file, "tasks") FROM "Notes"',
    'TABLE date([[A]]) FROM "Notes"',
    'TABLE rank FROM "Notes" WHERE rank = [[A]]',
    'CALENDAR file.day',
    'TABLE rank FROM "Notes" WHERE',
    'TABLE rank FROM',
    'TABLE rank FROM "Notes" SORT',
    'TABLE nope(rank) FROM "Notes"',
    'TABLE file.tasks.text FROM "Notes" GROUP BY',
    'FROM "Notes"',
    '',
    'SELECT rank',
  ]

  it.each(unsafeQueries)('requires full pages: %s', (dql) => {
    expect(queryPageMode(dql)).toBe('full')
  })

  it('does not confuse omitted file data with an identical result', () => {
    // Prove the stripped fixture really drops the data the rejected queries read.
    for (const dql of [
      'TABLE length(file.tasks) FROM "Notes" SORT file.name',
      'TABLE length(file.outlinks) FROM "Notes" SORT file.name',
      'TABLE length(file.inlinks) FROM "Notes" SORT file.name',
      'TABLE length(file.lists) FROM "Notes" SORT file.name',
      'TABLE rank FROM csv("Notes/data.csv")',
      'LIST FROM outgoing([[A]])',
    ]) {
      expect(queryPageMode(dql)).toBe('full')
      let fullResult: unknown
      let strippedResult: unknown
      try {
        fullResult = run(dql, full)
      } catch (error) {
        fullResult = String(error)
      }
      try {
        strippedResult = run(dql, stripped)
      } catch (error) {
        strippedResult = String(error)
      }
      expect(strippedResult, dql).not.toEqual(fullResult)
    }
  })
})
