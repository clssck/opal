import {
  cycleTaskLine,
  editTask,
  focusGroups,
  parseTaskLine,
  parseTasks,
  scanTaskLines,
  setTaskStatusLine,
  taskFields,
  toggleTaskDone,
  toggleTaskLine,
} from '@opal/core/tasks'
import { describe, expect, it } from 'bun:test'

describe('parseTasks', () => {
  it('parses Obsidian Tasks emoji metadata', () => {
    const content =
      '# Notes\n\n- [x] Ask Gabriele about timecard 📅 2025-03-18 ✅ 2025-03-25 ⏫ #work\n- [ ] Plain task\n'
    const tasks = parseTasks('a.md', content)
    expect(tasks).toHaveLength(2)
    expect(tasks[0]).toMatchObject({
      checked: true,
      text: 'Ask Gabriele about timecard #work',
      due: '2025-03-18',
      done: '2025-03-25',
      priority: 'high',
      tags: ['work'],
    })
    expect(tasks[1]).toMatchObject({ checked: false, priority: 'none' })
  })

  it('keeps edit guards anchored to the exact first-line checkbox text', () => {
    const line = '>   2) [X]   Keep `#literal` ^source  '
    const expected = {
      path: 'Folder/Tasks.md',
      line: 4,
      checked: true,
      status: 'done',
      text: 'Keep `#literal`',
      blockLink: '^source',
      source: line,
      marker: 'X',
      raw: '  Keep `#literal` ^source  ',
      tags: [],
    }
    const file = ['---', 'tags: []', '---', '', line, '>      continuation'].join('\r\n')
    expect(parseTasks('Folder/Tasks.md', file)).toMatchObject([expected])
    expect(parseTaskLine('Folder/Tasks.md', 4, line)).toMatchObject(expected)
  })

  it('skips tasks in frontmatter and fenced code, with absolute line numbers', () => {
    const content = '---\nfoo: bar\n---\n- [ ] real\n```\n- [ ] fake\n```\n- [x] also real\n'
    const tasks = parseTasks('b.md', content)
    expect(tasks.map((t) => t.text)).toEqual(['real', 'also real'])
    expect(tasks[0].line).toBe(3)
  })

  it('keeps scan indices and ignores nested fence examples and literal task metadata', () => {
    const content = [
      '> ~~~~md',
      '> ~~~',
      '> - [x] hidden',
      '> ~~~~',
      '> - [/] Keep `` ` #example 📅 2026-03-01 ⏫ `` #work 📅 2026-03-02',
      '- [x] Complete',
    ].join('\n')
    expect(scanTaskLines(content)).toEqual([
      { line: 4, checked: false, status: 'doing' },
      { line: 5, checked: true, status: 'done' },
    ])
    const [task] = parseTasks('notes/tasks.md', content)
    expect(task).toMatchObject({
      line: 4,
      text: 'Keep `` ` #example 📅 2026-03-01 ⏫ `` #work',
      raw: 'Keep `` ` #example 📅 2026-03-01 ⏫ `` #work 📅 2026-03-02',
      due: '2026-03-02',
      priority: 'none',
      tags: ['work'],
    })
  })

  it('finds quoted and numbered custom tasks with real hierarchy, metadata and anchors', () => {
    const source = [
      '> ## Roadmap',
      '> 1. [▶] Prepare [created:: 2026-06-20] (Start:: 2026-06-22) 📆️ 2026-06-25 (dueday:: 2026-06-26) 🔺️ #work',
      '>    - Notes about quoting',
      '>      - [x] Child (completion:: 2026-06-24) [cancelled:: 2026-06-23]',
      '>        ^child',
      '>    - [ ] Sibling 🔽 [priority:: normal] [id:: preflight_1] ⛔ earlier, another-task 🏁 keep',
    ].join('\r\n')
    const tasks = parseTasks('Roadmap.md', source)
    expect(tasks).toMatchObject([
      {
        line: 1,
        marker: '▶',
        checked: false,
        status: 'todo',
        heading: 'Roadmap',
        text: 'Prepare #work',
        tags: ['work'],
        created: '2026-06-20',
        start: '2026-06-22',
        due: '2026-06-26',
        priority: 'highest',
        bullets: [{ line: 2, text: 'Notes about quoting', depth: 1 }],
      },
      {
        line: 3,
        marker: 'x',
        checked: true,
        parent: 1,
        isSubItem: true,
        blockLink: '^child',
        done: '2026-06-24',
        cancelled: '2026-06-23',
      },
      {
        line: 5,
        parent: 1,
        isSubItem: true,
        priority: 'none',
        id: 'preflight_1',
        dependsOn: ['earlier', 'another-task'],
        onCompletion: 'keep',
      },
    ])
  })

  it('exposes exact field ranges without treating comments, links or code as fields', () => {
    const raw =
      'Review `📅 2000-01-01` [[Note|✅ 2000-01-01]] <!-- ❌ 2000-01-01 --> (priority:: HIGH) (@2026-06-25 07:45) ⏰ 2026-06-26T09:30'
    expect(
      taskFields(raw).map(({ key, value, from, to }) => [key, value, raw.slice(from, to)]),
    ).toEqual([
      ['priority', 'high', '(priority:: HIGH)'],
      ['reminder', '2026-06-25T07:45', '(@2026-06-25 07:45)'],
      ['reminder', '2026-06-26T09:30', '⏰ 2026-06-26T09:30'],
    ])
  })

  it('does not count false tasks in indented, nested, quoted, raw HTML or commented code', () => {
    const source = [
      '    ```',
      '    - [ ] Indented code',
      '',
      '- [ ] Actual',
      '  ```md',
      '  - [x] Fenced code',
      '  ```',
      '-     [x] Code inside bullet',
      '<pre>',
      '- [ ] HTML code',
      '</pre>',
      '%%',
      '```',
      '- [!] Commented code',
      '%%',
      '> - [/] Actual quote',
      '>   ~~~~md',
      '>   - [x] Quoted code',
      '- [ ] Unquoted after unclosed quoted fence',
      '- `x`[ ] Text after inline code',
      '- ```md',
      '  - [x] Fenced under list marker',
      '- [ ] After unclosed list fence',
    ].join('\n')
    expect(scanTaskLines(source).map((task) => task.line)).toEqual([3, 15, 18, 22])
    expect(parseTasks('Notes.md', source).map((task) => task.line)).toEqual([3, 15, 18, 22])
    for (const line of [1, 5, 7, 9, 13, 17, 19, 21]) {
      expect(toggleTaskLine(source, line)).toBeNull()
      expect(setTaskStatusLine(source, line, 'done', '2026-06-25')).toBeNull()
    }
  })
})

describe('toggleTaskDone', () => {
  it('checks a task and stamps the done date', () => {
    expect(toggleTaskDone('- [ ] do it', 0, '2026-06-25')).toBe('- [x] do it ✅ 2026-06-25')
  })
  it('unchecks a task and strips the done date', () => {
    expect(toggleTaskDone('- [x] do it ✅ 2026-06-25', 0, '2026-06-25')).toBe('- [ ] do it')
  })
  it('returns null for a non-task line', () => {
    expect(toggleTaskDone('not a task', 0, '2026-06-25')).toBeNull()
  })
})

describe('toggleTaskLine', () => {
  it('flips the box with no date stamp', () => {
    expect(toggleTaskLine('  - [ ] nested', 0)).toBe('  - [x] nested')
  })
})

describe('setTaskStatusLine', () => {
  const today = '2026-06-25'

  it('writes the canonical source marker for each status', () => {
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'todo', today)).toBe('- [ ] task')
    expect(setTaskStatusLine('- [ ] task', 0, 'doing', today)).toBe('- [/] task')
    expect(setTaskStatusLine('- [ ] task', 0, 'done', today)).toBe('- [x] task ✅ 2026-06-25')
    expect(setTaskStatusLine('- [ ] task', 0, 'cancelled', today)).toBe('- [-] task ❌ 2026-06-25')
  })

  it('preserves an existing done stamp when selecting done again', () => {
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'done', today)).toBe(
      '- [x] task ✅ 2026-06-01',
    )
  })

  it('strips existing done stamps from every non-done status', () => {
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'todo', today)).toBe('- [ ] task')
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'doing', today)).toBe('- [/] task')
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'cancelled', today)).toBe(
      '- [-] task ❌ 2026-06-25',
    )
  })

  it('returns null for a non-task line', () => {
    expect(setTaskStatusLine('not a task', 0, 'done', today)).toBeNull()
  })
})

describe('editTask', () => {
  const today = '2026-06-26'
  const first = (source: string) => parseTasks('Notes.md', source)[0]!

  it('replaces values in their source formats and clears fields before a block link', () => {
    const old =
      '>  2) [!] Keep  spacing [due::\t2026-06-25  ] (start:: 2026-06-23) ⌛️ 2026-06-24 (@2026-06-25 07:45) ⏫  `📅 2020-01-01` ^target  '
    const expected =
      '>  2) [!] Keep  spacing [due::\t2026-06-27  ] ⌛️ 2026-06-28 (@2026-06-29 08:15)  `📅 2020-01-01` [repeat:: every day] ^target  '
    const source = ['# Untouched', old, '>     - Other child', '', 'Outside'].join('\r\n')
    expect(
      editTask(
        source,
        first(source),
        {
          due: '2026-06-27',
          start: '',
          scheduled: '2026-06-28',
          priority: 'none',
          reminder: '2026-06-29T08:15',
          recurring: 'every day',
        },
        today,
      ),
    ).toBe(source.replace(old, expected))
  })

  it('clears every date and reminder alias without touching unrelated inline fields', () => {
    const source =
      '- [ ] Check [owner:: approval 📅 2001-01-01] 📆 2026-06-25 (dueday:: 2026-06-26) ⏰ 2026-06-27 09:00 (@2026-06-28 10:00) ^anchor'
    const task = first(source)
    expect(task).toMatchObject({ due: '2026-06-26', reminder: '2026-06-28T10:00' })
    expect(editTask(source, task, { due: '', reminder: '' }, today)).toBe(
      '- [ ] Check [owner:: approval 📅 2001-01-01] ^anchor',
    )
  })

  it('rejects stale markers, moved indentation and source that became code', () => {
    const source = '# Context\n- [!] keep [owner:: Alice] ^anchor\n'
    const task = first(source)
    for (const stale of [
      source.replace('[!]', '[?]'),
      source.replace('Alice', 'Bob'),
      source.replace('- [!]', '  - [!]'),
      source.replace('# Context', '```md'),
    ]) {
      expect(() => editTask(stale, task, { due: '2026-06-27' }, today)).toThrow('changed')
    }
    const unaffected = source + '\nOther content'
    expect(editTask(unaffected, task, { marker: ' ' }, today)).toBe(
      unaffected.replace('[!]', '[ ]'),
    )
  })

  it('repairs malformed Dataview fields without adding competing values', () => {
    const source = '- [ ] Review (due::  unplanned ) [reminder:: ]'
    expect(editTask(source, first(source), { due: '2026-06-27', reminder: '' }, today)).toBe(
      '- [ ] Review (due::  2026-06-27 )',
    )
  })

  it('rejects invalid replacement dates, times, checkbox markers and recurrence rules', () => {
    const source = '- [ ] Review'
    for (const patch of [
      { due: '2026-02-29' },
      { reminder: '2026-06-28T24:00' },
      { marker: 'xx' },
      { recurring: 'anything' },
      { recurring: 'every day\n- [ ] Injected' },
    ]) {
      expect(() => editTask(source, first(source), patch, today)).toThrow()
    }
  })

  it('adds and clears each lifecycle stamp without altering inline code', () => {
    const source = '- [ ] Keep `✅ 2020-01-01` [due:: 2026-06-25] ^ref'
    const cancelled = '- [-] Keep `✅ 2020-01-01` [due:: 2026-06-25] [cancelled:: 2026-06-26] ^ref'
    const done = '- [x] Keep `✅ 2020-01-01` [due:: 2026-06-25] [completion:: 2026-06-26] ^ref'
    expect(editTask(source, first(source), { marker: '-' }, today)).toBe(cancelled)
    expect(editTask(cancelled, first(cancelled), { marker: '-' }, '2026-06-28')).toBe(cancelled)
    expect(editTask(cancelled, first(cancelled), { marker: 'x' }, today)).toBe(done)
    expect(editTask(done, first(done), { marker: ' ' }, today)).toBe(source)
  })

  it('reschedules before the existing occurrence while preserving the original anchors and children', () => {
    const source = [
      '> * [/] Review 🔁 every day when done ⏳ 2026-06-24 📅 2026-06-25 ⏰ 2026-06-25 07:45 🆔 current ⛔ earlier ^parent',
      '>   - [ ] Child ^child',
      '>   continuation',
      '',
      'Other',
    ].join('\r\n')
    const expected = [
      '> * [ ] Review 🔁 every day when done ⏳ 2026-06-26 📅 2026-06-27 ⏰ 2026-06-27 07:45',
      '> * [x] Review 🔁 every day when done ⏳ 2026-06-24 📅 2026-06-25 ⏰ 2026-06-25 07:45 🆔 current ⛔ earlier ✅ 2026-06-26 ^parent',
      '>   - [ ] Child ^child',
      '>   continuation',
      '',
      'Other',
    ].join('\r\n')
    expect(editTask(source, first(source), { marker: 'x' }, today)).toBe(expected)
    expect(toggleTaskDone(source, 0, today)).toBe(expected)
    expect(setTaskStatusLine(source, 0, 'done', today)).toBe(expected)
    expect(cycleTaskLine(source, 0, today)).toBe(expected)
    const tasks = parseTasks('Notes.md', expected)
    expect(tasks[2]).toMatchObject({ parent: 1, blockLink: '^child' })
    expect(editTask(expected, tasks[1], { marker: 'x' }, today)).toBe(expected)
  })

  it('survives custom transition graphs and does not complete checklist-only markers', () => {
    const statuses = [
      { marker: '?', name: 'Ready', status: 'todo', next: '!' },
      { marker: '!', name: 'Filed', status: 'done', next: '-' },
      { marker: '-', name: 'Cancelled', status: 'cancelled', next: '~' },
      { marker: '~', name: 'Paused', status: 'on-hold', next: '/' },
      { marker: '/', name: 'Working', status: 'doing', next: '?' },
      { marker: 'Q', name: 'Checklist', status: 'non-task', next: '!' },
    ] as const
    const source = '- [?] Log [repeat:: every day] [due:: 2026-06-26]'
    expect(editTask(source, first(source), { marker: '!' }, today, statuses)).toBe(
      '- [?] Log [repeat:: every day] [due:: 2026-06-27]\n- [!] Log [repeat:: every day] [due:: 2026-06-26] [completion:: 2026-06-26]',
    )
    expect(editTask(source, first(source), { marker: '-' }, today, statuses)).toBe(
      '- [-] Log [repeat:: every day] [due:: 2026-06-26] [cancelled:: 2026-06-26]',
    )
    const checklist = source.replace('[?]', '[Q]')
    expect(editTask(checklist, first(checklist), { marker: '!' }, today, statuses)).toBe(
      source.replace('[?]', '[!]'),
    )
  })

  it('deletes only the completed line, or replaces it in place with a new occurrence', () => {
    const source =
      'Keep\r\n- [ ] Log [id:: first] [dependsOn:: earlier] [onCompletion:: delete] ^anchor\r\n  - [ ] Child\r\nLeave'
    expect(editTask(source, first(source), { marker: 'x' }, today)).toBe(
      'Keep\r\n  - [ ] Child\r\nLeave',
    )
    const repeating = source.replace('Log ', 'Log [repeat:: every day] [due:: 2026-06-26] ')
    expect(editTask(repeating, first(repeating), { marker: 'x' }, today)).toBe(
      'Keep\r\n- [ ] Log [repeat:: every day] [due:: 2026-06-27] [onCompletion:: delete] ^anchor\r\n  - [ ] Child\r\nLeave',
    )
    const last = '- [ ] Remove 🏁 delete'
    expect(editTask(last, first(last), { marker: 'x' }, today)).toBe('')
  })
})

describe('focusGroups', () => {
  const items = parseTasks(
    'f.md',
    [
      '- [ ] overdue 📅 2026-06-20',
      '- [ ] today 📅 2026-06-25',
      '- [ ] upcoming 📅 2026-07-01',
      '- [ ] starts earlier 🛫 2026-06-30',
      '- [ ] someday',
      '- [x] done 📅 2026-06-20',
    ].join('\n'),
  )
  const g = focusGroups(items, '2026-06-25')

  it('buckets incomplete tasks by due date', () => {
    expect(g.overdue.map((t) => t.text)).toEqual(['overdue'])
    expect(g.today.map((t) => t.text)).toEqual(['today'])
    expect(g.upcoming.map((t) => t.text)).toEqual(['starts earlier', 'upcoming'])
    expect(g.unplanned.map((t) => t.text)).toEqual(['someday'])
  })

  it('excludes completed tasks', () => {
    const all = [...g.overdue, ...g.today, ...g.upcoming, ...g.unplanned]
    expect(all.some((t) => t.text === 'done')).toBe(false)
  })
})
