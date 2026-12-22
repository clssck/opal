import { describe, expect, it } from 'bun:test'
import { readPlannerSettings, type TaskMarker } from '../src/planner/model'
import { queryTasks, urgency } from '../src/planner/query'
import { compareDate, isDay } from '../src/planner/query-dates'
import { parseTasks, type TaskItem } from '../src/tasks'

const today = '2024-12-30'
const statuses: TaskMarker[] = [
  ...readPlannerSettings(undefined).statuses,
  { marker: '?', name: 'Waiting for Review', status: 'on-hold', next: '/' },
  { marker: '!', name: 'Not a task', status: 'non-task', next: ' ' },
]
const task = (text: string, patch: Partial<TaskItem> = {}): TaskItem => ({
  text,
  raw: text,
  path: 'Projects/Plan.md',
  line: 0,
  priority: 'none',
  status: 'todo',
  checked: false,
  tags: [],
  ...patch,
})
const names = (tasks: TaskItem[]) => tasks.map(({ text }) => text)
const search = (source: string, tasks: TaskItem[]) =>
  names(queryTasks(source, tasks, today, statuses).tasks)

describe('Tasks query Boolean and text syntax', () => {
  const rows = [task('a'), task('b'), task('b c'), task('a b c'), task('c')]

  it('applies NOT, XOR, AND, OR precedence and implicitly ANDs query lines', () => {
    expect(
      search(
        '(description includes a) OR (description includes b) AND (description includes c)',
        rows,
      ),
    ).toEqual(['a', 'b c', 'a b c'])
    expect(
      search(
        '(description includes a) XOR (description includes b) AND (description includes c)',
        rows,
      ),
    ).toEqual(['b c'])
    expect(
      search(
        '(description includes a) XOR (description includes b) XOR (description includes c)',
        rows,
      ),
    ).toEqual(['a', 'b', 'a b c', 'c'])
    expect(
      search(
        'NOT ((description includes a) OR (description includes b))\n(description includes c)',
        rows,
      ),
    ).toEqual(['c'])
    expect(search('(description includes b) AND NOT (description includes c)', rows)).toEqual(['b'])
    expect(search('(description includes b) OR NOT (description includes c)', rows)).toEqual([
      'a',
      'b',
      'b c',
      'a b c',
    ])
  })

  it('accepts alternate delimiters, continuations, comments and text punctuation', () => {
    const items = [task('Call (team) today'), task('Next: "draft" copy'), task('final \\')]
    expect(
      search(
        '# Dashboard\r\n[description includes (team)]OR\\\r\n  [description includes "draft"] {{! comment }}',
        items,
      ),
    ).toEqual(['Call (team) today', 'Next: "draft" copy'])
    expect(
      search('(description includes (team) today) OR (description includes copy)', items),
    ).toHaveLength(2)
    expect(
      search('{description includes team} XOR {description includes draft}', items),
    ).toHaveLength(2)
    expect(
      search('"description includes team" OR "description includes "draft" copy"', items),
    ).toHaveLength(2)
    expect(search(String.raw`description includes \\`, items)).toEqual(['final \\'])
  })

  it('supports tag prefix semantics, regex delimiters and stateless repeated tests', () => {
    const tasks = [
      task('review', { tags: ['Work/sub'], path: 'Root/Sub/File.md' }),
      task('review again', { tags: ['Work'], path: 'Root/Sub/Other.md' }),
      task('review nested', { tags: ['home/work'], path: 'Elsewhere.md' }),
    ]
    expect(search('tags include #work', tasks)).toEqual(['review', 'review again'])
    expect(search('tags include work', tasks)).toHaveLength(3)
    expect(
      search('(path regex matches /^Root/Sub/) AND (tag regex matches /#(work)$/ig)', tasks),
    ).toEqual(['review again'])
    expect(search('[description regex matches /^review [an]/gi] AND [not done]', tasks)).toEqual([
      'review nested',
      'review again',
    ])
    expect(search('tags regex does not match /work$/i', tasks)).toEqual(['review'])
  })

  it('searches and groups numeric tags without losing their original position in sort keys', () => {
    const tasks = parseTasks('Numbers.md', '- [ ] numeric #1 #zulu\n- [ ] words #alpha #2\n')
    expect(search('tag includes #1', tasks)).toEqual(['numeric #1 #zulu'])
    expect(search('sort by tag 2', tasks)).toEqual(['words #alpha #2', 'numeric #1 #zulu'])
    const result = queryTasks('has tags\ngroup by tags', tasks, today, statuses)
    expect(result.groups.map(({ heading }) => heading)).toContain('#1')
  })

  it('filters parsed text, filename, heading, aliases and source metadata', () => {
    const parsed = parseTasks(
      'Root/Next steps.md',
      '# Board\n- [ ] Call [[Vendor|Supplier]] #work 📅 2024-12-30 ^link\n',
    )
    expect(
      search(
        'filename includes NEXT STEPS.md\nroot includes Root/\nfolder includes Root/\nheading includes board\noriginal markdown includes 📅\ndescription includes Supplier',
        parsed,
      ),
    ).toEqual(['Call [[Vendor|Supplier]] #work'])
    expect(search('description without tags includes #work', parsed)).toEqual([])
    expect(
      search('description without tags includes before after', [
        task('before #work after'),
        task('before `#work` after'),
      ]),
    ).toEqual(['before #work after'])
  })
})

describe('Tasks query dates and fields', () => {
  it('distinguishes ISO week years, numbered quarters and relative units across year end', () => {
    const entries = [
      task('prior Sunday', { due: '2024-12-29' }),
      task('today', { due: today }),
      task('next month', { due: '2025-01-02' }),
      task('week end', { due: '2025-01-05' }),
      task('after week', { due: '2025-01-06' }),
      task('next quarter', { due: '2025-04-02' }),
    ]
    expect(search('due in 2025-W01\nsort by due', entries)).toEqual([
      'today',
      'next month',
      'week end',
    ])
    expect(search('due this week\nsort by due', entries)).toEqual([
      'today',
      'next month',
      'week end',
    ])
    expect(search('due after this week\nsort by due', entries)).toEqual([
      'after week',
      'next quarter',
    ])
    expect(search('due in next month\nsort by due', entries)).toEqual([
      'next month',
      'week end',
      'after week',
    ])
    expect(search('due 2025-Q2', entries)).toEqual(['next quarter'])
    expect(search('due in or before this week\nsort by due', entries)).toEqual([
      'prior Sunday',
      'today',
      'next month',
      'week end',
    ])
    expect(search('due in or after 2025-01\nsort by due', entries)).toEqual([
      'next month',
      'week end',
      'after week',
      'next quarter',
    ])
  })

  it('compares valid date fields while distinguishing absent and invalid dates', () => {
    const entries = [
      task('leap', { due: '2024-02-29', scheduled: '2024-12-31', cancelled: '2025-01-01' }),
      task('invalid', { due: '2025-02-29' }),
      task('waiting', { due: '2025-01-13', start: '2024-12-31', reminder: '2024-12-31T12:20' }),
      task('missing'),
    ]
    expect(search('due 29th February 2024', entries)).toEqual(['leap'])
    expect(search('due 2025-02-29 2024-02-29', entries)).toEqual(['leap'])
    expect(search('due in two weeks', entries)).toEqual(['waiting'])
    expect(search('due date is invalid', entries)).toEqual(['invalid'])
    expect(search('no due date', entries)).toEqual(['missing'])
    expect(search('has due date\nsort by due', entries)).toEqual(['invalid', 'leap', 'waiting'])
    expect(search('starts before tomorrow\nsort by description', entries)).toEqual([
      'invalid',
      'leap',
      'missing',
    ])
    expect(search('happens tomorrow\nsort by description', entries)).toEqual(['leap', 'waiting'])
    expect(search('cancelled on 1 January 2025', entries)).toEqual(['leap'])
    expect(search('reminder on tomorrow', entries)).toEqual(['waiting'])
    expect(search('no happens date', entries)).toEqual(['missing'])
  })

  it('uses custom status types and whole-vault dependencies before narrowing candidates', () => {
    const entries = [
      task('prerequisite', { id: 'a', marker: '?', priority: 'high' }),
      task('dependent', { dependsOn: ['a'], priority: 'medium' }),
      task('resolved', { id: 'b', marker: 'x' }),
      task('free', { dependsOn: ['b', 'missing'] }),
      task('cancelled', { marker: '-' }),
      task('note', { marker: '!' }),
    ]
    expect(search('done', entries)).toEqual(['resolved', 'cancelled', 'note'])
    expect(search('status.type is non_task', entries)).toEqual(['note'])
    expect(
      search('status.name includes waiting\nstatus.type is on_hold\nstatus.symbol is [?]', entries),
    ).toEqual(['prerequisite'])
    expect(search('is blocking\nid includes A', entries)).toEqual(['prerequisite'])
    expect(search('is not blocked\nhas depends on', entries)).toEqual(['free'])
    expect(search('priority is above none\nsort by priority', entries)).toEqual([
      'prerequisite',
      'dependent',
    ])
    const scoped = queryTasks('is blocked\nlimit 1', entries, today, statuses, '', undefined, {
      candidate: (row) => row.text === 'dependent',
    })
    expect(names(scoped.tasks)).toEqual(['dependent'])
  })

  it('finds normalized recurrence and excludes both kinds of sub-items', () => {
    const entries = [
      task('parent', { recurring: 'every Sunday' }),
      task('child task', { parent: 0, recurring: 'every month' }),
      task('child of bullet', { isSubItem: true }),
      task('invalid', { recurring: 'maybe never again' }),
    ]
    expect(search('exclude sub-items\nrecurrence includes every week on sunday', entries)).toEqual([
      'parent',
    ])
    expect(search('is not recurring\nsort by description', entries)).toEqual([
      'child of bullet',
      'invalid',
    ])
  })
})

describe('Tasks query presentation and expansion', () => {
  const entries = [
    task('first', { priority: 'high', tags: ['work', 'home', 'work'] }),
    task('second', { priority: 'medium', tags: ['work'] }),
    task('third', { priority: 'none', tags: ['admin'] }),
    task('last', { priority: 'low' }),
  ]

  it('sorts first, limits globally, then caps leaf groups without doubling the total', () => {
    const result = queryTasks(
      'sort by priority\nlimit to 3 tasks\ngroup by tags reverse\nlimit groups to 1 task',
      entries,
      today,
      statuses,
    )
    expect(result.total).toBe(4)
    expect(names(result.tasks)).toEqual(['first', 'third'])
    expect(result.groups.map(({ headings, tasks }) => [headings, names(tasks)])).toEqual([
      [['#work'], ['first']],
      [['#home'], ['first']],
      [['#admin'], ['third']],
    ])
    expect(search('limit groups 0', entries)).toHaveLength(4)
    expect(search('group by tags\nlimit groups 0', entries)).toEqual([])
    expect(search('sort by tag 2 reverse\nlimit 1', entries)).toEqual(['first'])
  })

  it('honors layout overrides, column grouping and numbered urgency ordering', () => {
    const result = queryTasks(
      'short mode\nfull mode\nhide backlinks\nshow backlink\nhide due date\nshow urgency\nshow group count\nview columns by priority reverse\ngroup by tags\nexplain',
      entries,
      today,
      statuses,
    )
    expect(result.short).toBe(false)
    expect([...result.hidden].sort()).toEqual(['due date', 'tree'])
    expect(result.columns).toBe('priority')
    expect(result.groups[0].headings).toEqual(['Low priority', '(No tags)'])
    expect(result.explain).toContain('4 of 4 tasks')
    expect(urgency(task('due today', { due: today, priority: 'medium' }), today)).toBeCloseTo(12.7)
    expect(
      urgency(task('scheduled yesterday', { scheduled: '2024-12-29', priority: 'high' }), today),
    ).toBe(11)
    expect(
      urgency(task('starts next year', { start: '2025-01-01', priority: 'high' }), today),
    ).toBe(3)
  })

  it('expands query properties, built-in presets and file defaults as static instructions', () => {
    const rows = [
      task('inbox', { path: 'Root/Inbox/This.md', due: today }),
      task('nested', { path: 'Root/Inbox/Nested/Other.md', due: today }),
      task('outside', { path: 'Root/Other.md', due: today }),
    ]
    const props = {
      TQ_short_mode: true,
      TQ_extra_instructions: 'hide edit button',
      TQ_show_due_date: false,
      horizon: 'today',
    }
    const result = queryTasks(
      'preset this_folder_only\ndue {{query.file.property("horizon")}}\nfull mode\nshow due date\nexplain',
      rows,
      today,
      statuses,
      'Root/Inbox/View.md',
      props,
    )
    expect(names(result.tasks)).toEqual(['inbox'])
    expect(result.hidden.has('edit button')).toBe(true)
    expect(result.hidden.has('due date')).toBe(false)
    expect(result.short).toBe(false)
    expect(result.explain).toContain('due on 2024-12-30')
    expect(result.explain).toContain('due {{query.file.property("horizon")}} => due today')
    expect(
      names(
        queryTasks(
          '({{preset.this_folder}}) AND (root includes {{query.file.root}})',
          rows,
          today,
          statuses,
          'Root/Inbox/View.md',
        ).tasks,
      ),
    ).toEqual(['nested', 'inbox'])
    expect(queryTasks('preset hide_everything', [], today, statuses).hidden.has('task count')).toBe(
      true,
    )
  })

  it('can suppress a global filter and reuse saved presets without accepting cycles', () => {
    const options = {
      globalQuery: 'priority is high',
      presets: { step: 'not done\npriority is above none', loop: '{{preset.loop}}' },
    }
    expect(
      names(queryTasks('preset step', entries, today, statuses, '', undefined, options).tasks),
    ).toEqual(['first'])
    expect(
      names(
        queryTasks(
          'preset step\nignore global query',
          entries,
          today,
          statuses,
          '',
          undefined,
          options,
        ).tasks,
      ),
    ).toEqual(['first', 'second'])
    expect(() =>
      queryTasks('preset loop', entries, today, statuses, '', undefined, options),
    ).toThrow('Circular preset')
    const recursiveProperty = "{{query.file.property('recursive')}}"
    expect(() =>
      queryTasks(recursiveProperty, entries, today, statuses, '', {
        recursive: `not done\n${recursiveProperty}`,
      }),
    ).toThrow(/Too many nested expansions|Expanded query is too long/)
  })
})

describe('Tasks query diagnostics and inert JS', () => {
  it('limits the pattern itself to 500 characters, excluding delimiters and flags', () => {
    const pattern = 'a'.repeat(500)
    const tasks = [task(pattern.toUpperCase())]
    expect(search(`description regex matches /${pattern}/i`, tasks)).toEqual([
      pattern.toUpperCase(),
    ])
    expect(() => search(`description regex matches /${pattern}a/i`, tasks)).toThrow('too long')
  })

  it.each([
    ['(not done) OR {is recurring}', 'Malformed Boolean'],
    ['(not done) and (done)', 'Malformed Boolean'],
    ['NOT (not done', 'Malformed Boolean'],
    ['(not done) OR', 'Malformed Boolean'],
    ['(not done) AND (sort by priority)', 'Cannot understand'],
    ['due before 2025-02-29', 'Invalid date'],
    ['due 2021-W53', 'Invalid date'],
    ['due 2025-Q5', 'Invalid date'],
    ['due tomorrow ignore this', 'Invalid date'],
    ['hide constructor', 'Unknown layout'],
    ['sort by constructor', 'Unknown sort'],
    ['group by constructor', 'Unknown group'],
    ['limit groups -1', 'non-negative'],
    ['sort by tag 0', 'start at 1'],
    ['status.type is waiting', 'Unknown status type'],
    ['description includes', 'Missing search'],
    ['description regex matches /[/i', 'Invalid regular expression'],
    ['description regex matches /^(a+)+$/', 'Unsafe'],
    ['(not done) OR \\', 'Missing line after continuation'],
    ['path includes {{query.file.fileName}}', 'Unknown placeholder'],
    ['path includes {{query.file.path}}', 'No query file available'],
    ['preset constructor', 'Cannot find preset'],
  ])('rejects invalid input even against no tasks: %s', (source, error) => {
    expect(() => queryTasks(source, [], today, statuses)).toThrow(error)
  })

  it('does not execute custom filters, sorts, groups or column definitions', () => {
    const JS = 'globalThis.__opalTasksUnexpectedExecution = true'
    for (const directive of [
      'filter by function',
      'sort by function',
      'group by function',
      'view columns by function',
    ]) {
      expect(() =>
        queryTasks(`${directive} ${JS}`, [task('one'), task('two')], today, statuses),
      ).toThrow('JavaScript query instructions are disabled')
    }
    expect(() =>
      queryTasks(`(not done) OR [filter by function ${JS}]`, [], today, statuses),
    ).toThrow('Malformed Boolean')
    expect(() =>
      queryTasks(`[not done] OR [filter by function ${JS}]`, [], today, statuses),
    ).toThrow('JavaScript query instructions are disabled')
    expect(() =>
      queryTasks('preset hidden', [], today, statuses, '', undefined, {
        presets: { hidden: `filter by function ${JS}` },
      }),
    ).toThrow('JavaScript query instructions are disabled')
    expect(search(`description includes ${JS}`, [task(JS)])).toEqual([JS])
    expect(Reflect.has(globalThis, '__opalTasksUnexpectedExecution')).toBe(false)
  })
})

describe('Tasks query day validation', () => {
  it('validates civil days consistently across repeated queries', () => {
    const days: [string, boolean][] = [
      ['2024-02-29', true],
      ['2025-02-29', false],
      ['1900-02-29', false],
      ['2000-02-29', true],
      ['0000-01-01', true],
      ['9999-12-31', true],
      ['2025-13-01', false],
      ['2025-04-31', false],
      ['2025-1-01', false],
      ['2025-01-01T00:00', false],
      ['', false],
    ]
    for (let round = 0; round < 2; round++)
      for (const [text, valid] of days)
        expect([round, text, isDay(text)]).toEqual([round, text, valid])
    expect(isDay(undefined)).toBe(false)
  })

  it('sorts invalid due dates before valid days and missing dates, on every refresh', () => {
    const rows = [
      task('missing'),
      task('invalid', { due: '2025-02-29' }),
      task('late', { due: '2025-03-02' }),
      task('early', { due: '2025-03-01' }),
    ]
    for (let refresh = 0; refresh < 2; refresh++)
      expect(search('sort by due', rows)).toEqual(['invalid', 'early', 'late', 'missing'])
    expect(compareDate('2025-02-29', '2025-03-01')).toBe(-1)
    expect(compareDate('2025-03-01', '2025-02-29')).toBe(1)
    expect(compareDate('2025-02-29', '2025-02-30')).toBe(0)
  })
})
