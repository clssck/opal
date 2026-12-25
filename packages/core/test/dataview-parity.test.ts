import { describe, expect, it } from 'bun:test'
import {
  evaluate,
  evaluateInline,
  inlineValue,
  parseDql,
  type DvPage,
  isDvExternal,
} from '@opal/core/dataview'
import { embeddedNoteText } from '@opal/core/dataview/embed'
import { setDataviewTask } from '@opal/core/dataview/task-edit'
import { parseCsvPage, parseDataviewPage } from '@opal/core/metadata'

const origin = 'Books/Dashboard.md'
const rows = [
  parseDataviewPage(origin, '---\ntitle: My reading\n---\n[[A]] and [[B|Beta]]'),
  parseDataviewPage(
    'Books/A.md',
    '---\ntags: [book/sf]\ngenres: [sf, space]\nauthor: "[[People/Jules]]"\n---\nprice:: 12\n\n[[Dashboard]]',
  ),
  parseDataviewPage(
    'Books/B.md',
    '---\ntags: [book]\ngenres: [space]\nprice: 5\n---\n[[Dashboard]]',
  ),
  parseDataviewPage('People/Jules.md', '---\nname: Jules Verne\naliases: [JV]\n---'),
  parseDataviewPage('Other/A.md', '---\nprice: 300\n---'),
]
function run(dql: string, pages: readonly DvPage[] = rows) {
  return evaluate(parseDql(dql), pages, origin)
}

describe('DQL operations', () => {
  it('keeps YAML values before repeated inline fields without flattening lists', () => {
    const input = parseDataviewPage(
      'Scores.md',
      '---\nscore: 1\nteam: [Blue, Red]\n---\nscore:: 2\nscore:: 3\nteam:: Green',
    )
    expect(run('TABLE WITHOUT ID score, team, file.frontmatter.score', [input])).toMatchObject({
      rows: [[[1, 2, 3], [['Blue', 'Red'], 'Green'], 1]],
    })
  })

  it('handles bare WITHOUT ID projections and preserves embed intent separately from navigation', () => {
    expect(run('LIST WITHOUT ID')).toEqual(run('LIST'))
    expect(run('TABLE WITHOUT ID LIMIT 2')).toEqual({ kind: 'table', headers: [], rows: [[], []] })
    expect(evaluateInline('embed([[A]])', rows, origin)).toEqual({
      ...(evaluateInline('[[A]]', rows, origin) as object),
      embed: true,
    })
    expect(evaluateInline('![[A#Part]]', rows, origin)).toMatchObject({
      embed: true,
      target: 'Books/A#Part',
    })
    const source =
      '---\nsecret: value\n---\n```\n# Part\n```\n# Part\nLine one\nLine two ^ref\n## Detail\nHere\n# Other\nNot included'
    expect(embeddedNoteText(source, 'A#Part')).toBe(
      '# Part\nLine one\nLine two ^ref\n## Detail\nHere',
    )
    expect(embeddedNoteText(source, 'A#^ref')).toBe('Line one\nLine two')
    expect(embeddedNoteText(source, 'A#Missing')).toBeNull()
    expect(evaluateInline('embed([[../Media/pic.png]])', rows, origin)).toMatchObject({
      embed: true,
      path: 'Media/pic.png',
    })
    expect(embeddedNoteText(source, 'A')).not.toContain('secret')
  })

  it('types CSV fields and resolves the original header and its canonical alias', () => {
    const pages = [
      parseCsvPage(
        't.csv',
        'Unit Cost,active,date,empty,id\n11,true,2034-02-17,,9007199254740993\n',
      ),
    ]
    expect(
      run(
        'TABLE WITHOUT ID typeof(row["Unit Cost"]), typeof(active), typeof(date), unit-cost, empty, id FROM csv("t.csv")',
        pages,
      ),
    ).toMatchObject({ rows: [['number', 'boolean', 'date', 11, null, '9007199254740993']] })
  })

  it('flattens before grouping, swizzles rows and applies aggregates then sorts', () => {
    const result =
      run(`TABLE WITHOUT ID genre, sum(rows.price) AS Total, round(average(rows.price), 1) AS Mean, rows.file.name AS Titles
      FROM #book
      FLATTEN genres AS genre
      GROUP BY genre
      WHERE length(rows) > 0
      SORT sum(rows.price) DESC`)
    expect(result).toEqual({
      kind: 'table',
      headers: ['genre', 'Total', 'Mean', 'Titles'],
      rows: [
        ['space', 17, 8.5, ['A', 'B']],
        ['sf', 12, 12, ['A']],
      ],
    })
  })
  it('distinguishes limit before and after a filter and respects repeated commands', () => {
    const base = 'LIST WITHOUT ID file.name FROM #book SORT price ASC '
    expect(run(base + 'LIMIT 1 WHERE price > 5')).toEqual({ kind: 'list', items: [] })
    expect(run(base + 'WHERE price > 5 LIMIT 1')).toEqual({ kind: 'list', items: ['A'] })
    expect(run(base + 'LIMIT 0')).toEqual({ kind: 'list', items: [] })
    expect(run(base + 'LIMIT 1 + 1 SORT price DESC LIMIT 1')).toEqual({
      kind: 'list',
      items: ['A'],
    })
  })
  it('rejects invalid computed row counts as well as invalid literals', () => {
    for (const limit of ['-1', '1 - 2', '1 / 2', '1 / 0']) {
      expect(() => run(`LIST LIMIT ${limit}`)).toThrow('LIMIT')
    }
  })

  it('resolves heading tags, generated anchors and Markdown links from the task source', () => {
    const notes = [
      parseDataviewPage('Inbox/A.md', '# Part #indoor\n- [ ] **Open** [[B|Child]] and `[[B]]`'),
      parseDataviewPage('Inbox/B.md', '# Child'),
      parseDataviewPage('Books/B.md', 'Wrong sibling'),
    ]
    expect(run('LIST WITHOUT ID link("A#Part", "Jump") FROM #indoor LIMIT 1', notes)).toMatchObject(
      {
        items: [{ path: 'Inbox/A.md', target: 'Inbox/A#Part', label: 'Jump' }],
      },
    )
    expect(run('TASK FROM #indoor', notes)).toMatchObject({
      tasks: [
        {
          parts: [
            { tag: 'strong', children: ['Open'] },
            ' ',
            { path: 'Inbox/B.md', label: 'Child' },
            ' and ',
            { tag: 'code', children: ['[[B]]'] },
          ],
        },
      ],
    })
  })

  it('projects duplicate headings independently and honors comments', () => {
    expect(run('LIST // ending #')).toEqual(run('LIST'))
    expect(
      run('// Sample\nTABLE WITHOUT ID file.name AS Value, price AS Value\nFROM "Books/A.md"'),
    ).toEqual({ kind: 'table', headers: ['Value', 'Value'], rows: [['A', 12]] })
  })
  it('resolves incoming, outgoing and nested links relative to the origin and data file', () => {
    expect(run('LIST WITHOUT ID file.path FROM outgoing([[]]) AND #book SORT file.name')).toEqual({
      kind: 'list',
      items: ['Books/A.md', 'Books/B.md'],
    })
    expect(run('LIST WITHOUT ID file.path FROM [[Dashboard]] AND !"Books/B"')).toEqual({
      kind: 'list',
      items: ['Books/A.md'],
    })
    expect(
      run('TABLE WITHOUT ID author.name, author.file.aliases[0], this.title FROM "Books/A"'),
    ).toMatchObject({ rows: [['Jules Verne', 'JV', 'My reading']] })
    expect(evaluateInline('length(this.file.inlinks)', rows, origin)).toBe(2)
    expect(evaluateInline('[[A]].price', rows, origin)).toBe(12)
  })
  it('exposes local CSV columns as explicit rows without including the CSV in normal queries', () => {
    const pages = [...rows, parseCsvPage('Books/prices.csv', 'name,price\r\n"A, B",16\r\nC,8\r\n')]
    expect(
      run(
        'TABLE WITHOUT ID name, number(price) AS amount FROM csv("prices.csv") SORT number(price) DESC',
        pages,
      ),
    ).toMatchObject({
      rows: [
        ['A, B', 16],
        ['C', 8],
      ],
    })
    expect(run('LIST WITHOUT ID file.name FROM "Books" SORT file.name', pages)).toMatchObject({
      items: ['A', 'B', 'Dashboard'],
    })
    expect(() => run('LIST FROM csv("https://example.invalid/prices.csv")', pages)).toThrow()
  })
  it('converts typed annotations and dates to calendar days without timezone drift', () => {
    const pages = [
      parseDataviewPage('Daily/2028-02-29.md', 'start:: 2028-02-29\nlength:: 2 days'),
      parseDataviewPage('Notes/Other.md', 'No date'),
    ]
    expect(run('CALENDAR file.day', pages)).toMatchObject({
      kind: 'calendar',
      entries: [{ date: '2028-02-29', page: { path: 'Daily/2028-02-29.md' } }],
    })
    expect(run('CALENDAR start + length WHERE start', pages)).toMatchObject({
      entries: [{ date: '2028-03-02' }],
    })
    expect(run('CALENDAR date(2026-01-01) - dur(1 day) LIMIT 1', pages)).toMatchObject({
      entries: [{ date: '2025-12-31' }],
    })
  })
  it('supports late-bound fields, literal objects, lambdas, vectorized functions and nested arrays', () => {
    expect(evaluateInline('map(filter([1, 2, 3], (n) => n > 1), (n) => n * n)', rows)).toEqual([
      4, 9,
    ])
    expect(evaluateInline('upper(["hello", "world"])', rows)).toEqual(['HELLO', 'WORLD'])
    expect(evaluateInline('dateformat(date(2024-02-28) + dur(1 day), "yyyy-MM-dd")', rows)).toBe(
      '2024-02-29',
    )
    expect(evaluateInline('choice(contains({a: true}, "a"), 4, 3)', rows)).toBe(4)
    expect(inlineValue('[[A|Read]], [[B]]', rows, origin)).toMatchObject([
      { path: 'Books/A.md', label: 'Read' },
      { path: 'Books/B.md' },
    ])
    expect(evaluateInline('elink("https://example.org", "Docs")', rows)).toEqual({
      kind: 'external',
      url: 'https://example.org',
      label: 'Docs',
    })
    expect(evaluateInline('progress(3, 5)', rows)).toEqual({ kind: 'progress', value: 3, max: 5 })
  })
  it('keeps safe regex functions while rejecting expensive patterns and oversized operands', () => {
    expect(evaluateInline('regextest("^opal[0-9]+$", "opal42")', rows)).toBe(true)
    expect(evaluateInline('regexmatch("opal[0-9]+", "opal42")', rows)).toBe(true)
    expect(evaluateInline('regexreplace("opal-42", "[0-9]+", "7")', rows)).toBe('opal-7')
    expect(evaluateInline('split("alpha, beta", ", *")', rows)).toEqual(['alpha', 'beta'])

    for (const pattern of [
      '^#?project-[a-z]+(-[0-9]+)?$',
      '(foo|bar)+',
      '([0-9]{1,3}[.]){3}[0-9]{1,3}',
    ])
      expect(() => evaluateInline(`regextest("${pattern}", "x")`, rows)).not.toThrow()

    for (const expression of [
      'regextest("(a|aa)+$", "aaaaaaaa!")',
      'regextest("([a-c]|B)+$", "aaaaaaaa!")',
      'regextest("(a?){25}a{25}", "aaaaaaaa!")',
      'regextest("(a+)+$", "aaaaaaaa!")',
      'regexmatch("(a+)+$", "aaaaaaaa!")',
      'regexreplace("aaaaaaaa!", "(a+)+$", "")',
      'split("aaaaaaaa!", "(a+)+$")',
    ]) {
      expect(() => evaluateInline(expression, rows)).toThrow('Unsafe or unsupported')
    }

    const longPattern = 'a'.repeat(501)
    expect(() => evaluateInline(`regextest(${JSON.stringify(longPattern)}, "a")`, rows)).toThrow(
      'maximum 500',
    )
    const longInput = 'a'.repeat(10_001)
    expect(() => evaluateInline(`regextest("a", ${JSON.stringify(longInput)})`, rows)).toThrow(
      'maximum 10000',
    )
    expect(() => evaluateInline('regexreplace("a", "[", "b")', rows)).toThrow(
      "Invalid regexp '[' in regexreplace",
    )
  })
  it('bounds padding before allocation across scalar, vectorized and fenced expressions', () => {
    expect(evaluateInline('padleft("7", 3, "0")', rows)).toBe('007')
    expect(evaluateInline('padright(["a", "bb"], [3, 4], "-")', rows)).toEqual(['a--', 'bb--'])
    for (const width of ['-1', '1.5', '0 / 0'])
      expect(evaluateInline(`padleft("x", ${width})`, rows)).toBe('x')
    for (const width of ['10001', '1 / 0'])
      expect(() => evaluateInline(`padright("x", ${width})`, rows)).toThrow('maximum of 10000')

    const vector = Array.from({ length: 1001 }, () => '"x"').join(', ')
    expect(() => evaluateInline(`padleft([${vector}], 10000)`, rows)).toThrow(
      'maximum of 10000000 characters',
    )

    const pages = Array.from({ length: 1001 }, (_, index) => ({
      ...rows[0],
      path: `Generated/${index}.md`,
      name: String(index),
      link: `Generated/${index}`,
    }))
    const fenced = run('LIST WITHOUT ID padright("x", 10000)', pages)
    if (fenced.kind !== 'list') throw new Error('expected list result')
    expect(fenced.items).toHaveLength(1000)
    expect(fenced.items.every((item) => typeof item === 'string' && item.length === 10_000)).toBe(
      true,
    )
  })
  it('does not expose JS or inherited functions through data or DQL', () => {
    for (const expression of [
      'this.constructor',
      'this.file.__proto__',
      'this["__proto__"]',
      'this.file["constructor"]',
      'this.title["constructor"]',
    ]) {
      try {
        expect(evaluateInline(expression, rows, origin)).toBeNull()
      } catch (error) {
        expect(error).toBeInstanceOf(Error)
        if (error instanceof Error && error.name !== 'DataviewError') throw error
      }
    }
    for (const expression of ['constructor("return 1")', 'window.alert(1)', 'eval("1")'])
      expect(() => evaluateInline(expression, rows, origin)).toThrow()
    expect(isDvExternal(evaluateInline('elink("javascript:alert(1)", "Unsafe")', rows))).toBe(false)
    expect(isDvExternal({ kind: 'external', url: 'data:text/html,test', label: 'no' })).toBe(false)
  })
})

const taskSource =
  '---\r\ntags: [project]\r\n---\r\n# Milestone\r\n- [ ] Ship [owner:: June] 📅 2028-03-04\r\n  - [x] Docs\r\n- [/] Start\r\n'
const project = parseDataviewPage('Work/Release.md', taskSource)
describe('task source identity', () => {
  it('keeps plain bullets between a task and its children without giving them a checkbox', () => {
    const nested = parseDataviewPage('Plan.md', '- [ ] Plan\n  - Notes\n    - [x] Research')
    expect(run('TASK', [nested])).toMatchObject({
      tasks: [
        {
          task: { line: 0 },
          children: [{ text: 'Notes', children: [{ task: { line: 2, checked: true } }] }],
        },
      ],
    })
    expect(run('TASK WHERE completed', [nested])).toMatchObject({ tasks: [{ task: { line: 2 } }] })
  })

  it('overrides visual text without rewriting the task source or its identity', () => {
    const result = run('TASK FLATTEN "Display label" AS visual', [project])
    if (result.kind !== 'task') throw Error('Expected tasks')
    const { task } = result.tasks[0]
    expect(task.text).toBe('Display label')
    expect(setDataviewTask(taskSource, task, true)).toBe(taskSource.replace('[ ] Ship', '[x] Ship'))
    expect(run('TASK', [project])).toMatchObject({
      tasks: [{ task: { text: expect.stringContaining('Ship') } }, expect.anything()],
    })
  })

  it('keeps nonlocal task targets out of vault links after Markdown decoding', () => {
    const note = parseDataviewPage(
      'Plan.md',
      '- [ ] [[file:/Docs|File]] [Remote](%2F%2Fexample.org) [Bad](https://) [Docs](https://example.org) [Local](My%20Note.md)',
    )
    expect(note.outlinks).toEqual(['My Note.md'])
    expect(run('TASK', [note])).toMatchObject({
      tasks: [
        {
          parts: [
            'File',
            ' ',
            'Remote',
            ' ',
            'Bad',
            ' ',
            { kind: 'external', url: 'https://example.org', label: 'Docs' },
            ' ',
            { kind: 'link', path: 'My Note.md', label: 'Local' },
          ],
        },
      ],
    })
  })

  it('indexes Markdown and wiki links on their own task, excluding code and comments', () => {
    const notes = [
      parseDataviewPage(
        'Inbox/Work.md',
        '- [ ] [See](Blue.md) and `[[Ghost]]` and [[Red|R]]\n  <!-- [[Hidden]] -->\n  - [ ] [[Child]]',
      ),
      ...['Blue', 'Ghost', 'Red', 'Hidden', 'Child'].map((name) =>
        parseDataviewPage(`Inbox/${name}.md`, ''),
      ),
    ]
    for (const target of ['Blue', 'Red']) {
      expect(run(`TASK WHERE contains(outlinks, [[${target}]])`, notes)).toMatchObject({
        tasks: [{ task: { line: 0 } }],
      })
    }
    for (const target of ['Ghost', 'Hidden']) {
      expect(run(`TASK WHERE contains(outlinks, [[${target}]])`, notes)).toMatchObject({
        tasks: [],
      })
    }
    expect(run('TASK WHERE contains(outlinks, [[Child]])', notes)).toMatchObject({
      tasks: [{ task: { line: 2 } }],
    })
  })

  it('groups matching task hierarchies and resolves task-local fields and dates', () => {
    expect(
      run('TASK WHERE owner = "June" AND !completed GROUP BY file.link', [project]),
    ).toMatchObject({
      kind: 'task',
      tasks: [
        {
          groups: [{ path: project.path }],
          task: { line: 4 },
          children: [{ task: { line: 5, checked: true } }],
        },
      ],
    })
    expect(run('CALENDAR t.due FLATTEN file.tasks AS t WHERE t.due', [project])).toMatchObject({
      entries: [{ date: '2028-03-04' }],
    })
    expect(
      run(
        'TABLE WITHOUT ID item.status, item.checked, item.completed, item.section FLATTEN file.tasks AS item WHERE item.line = 6',
        [project],
      ),
    ).toMatchObject({ rows: [['/', true, false, { target: 'Work/Release#Milestone' }]] })
  })
  it('only flips the exact checkbox for recurring sources, never stamping or rescheduling', () => {
    const source = '> 3. [▶] Run [repeat:: every day] [due:: 2026-06-25] ^key\r\n>    - [ ] child'
    const result = run('TASK', [parseDataviewPage('a.md', source)])
    if (result.kind !== 'task') throw Error('wrong query type')
    const { task } = result.tasks[0]
    expect(setDataviewTask(source, task, true)).toBe(source.replace('[▶]', '[x]'))
    expect(() => setDataviewTask(source.replace('3.', '4.'), task, true)).toThrow('changed')
  })

  it('distinguishes markers with the same mapped status in either direction', () => {
    for (const [before, after] of [
      [' ', '?'],
      ['!', ' '],
      ['x', 'X'],
      ['X', 'x'],
    ]) {
      const source = `- [${before}] remit`
      const result = run('TASK', [parseDataviewPage('a.md', source)])
      if (result.kind !== 'task') throw Error('wrong query type')
      const { task } = result.tasks[0]
      expect(() => setDataviewTask(`- [${after}] remit`, task, true)).toThrow('changed')
      expect(setDataviewTask(source, task, !task.checked)).toBe(
        `- [${task.checked ? ' ' : 'x'}] remit`,
      )
    }
  })

  it('cannot retarget a checkbox with DQL and checks the exact source before modifying only the marker', () => {
    const result = run('TASK WHERE line = 4 FLATTEN 6 AS line FLATTEN "Elsewhere.md" AS path', [
      project,
    ])
    if (result.kind !== 'task') throw Error('wrong query type')
    const { task } = result.tasks[0]
    expect(task).toMatchObject({ path: project.path, line: 4 })
    expect(setDataviewTask(taskSource, task, true)).toBe(taskSource.replace('[ ] Ship', '[x] Ship'))
    for (const changed of [
      taskSource.replace('Ship', 'Replaced'),
      taskSource.replace('[ ]', '[x]'),
      taskSource.replace('[ ]', '[?]'),
      taskSource.replace('[ ]', '[!]'),
      taskSource.replace('# Milestone', '```'),
    ]) {
      expect(() => setDataviewTask(changed, task, true)).toThrow('changed')
    }
  })
})
