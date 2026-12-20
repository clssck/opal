import {
  focusGroups,
  parseTasks,
  setTaskStatusLine,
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

  it('skips tasks in frontmatter and fenced code, with absolute line numbers', () => {
    const content = '---\nfoo: bar\n---\n- [ ] real\n```\n- [ ] fake\n```\n- [x] also real\n'
    const tasks = parseTasks('b.md', content)
    expect(tasks.map((t) => t.text)).toEqual(['real', 'also real'])
    expect(tasks[0].line).toBe(3)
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
    expect(setTaskStatusLine('- [ ] task', 0, 'cancelled', today)).toBe('- [-] task')
  })

  it('preserves an existing done stamp when selecting done again', () => {
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'done', today)).toBe(
      '- [x] task ✅ 2026-06-01',
    )
  })

  it('strips existing done stamps from every non-done status', () => {
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'todo', today)).toBe('- [ ] task')
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'doing', today)).toBe('- [/] task')
    expect(setTaskStatusLine('- [x] task ✅ 2026-06-01', 0, 'cancelled', today)).toBe('- [-] task')
  })

  it('returns null for a non-task line', () => {
    expect(setTaskStatusLine('not a task', 0, 'done', today)).toBeNull()
  })
})

describe('focusGroups', () => {
  const items = parseTasks(
    'f.md',
    [
      '- [ ] overdue 📅 2026-06-20',
      '- [ ] today 📅 2026-06-25',
      '- [ ] upcoming 📅 2026-07-01',
      '- [ ] someday',
      '- [x] done 📅 2026-06-20',
    ].join('\n'),
  )
  const g = focusGroups(items, '2026-06-25')

  it('buckets incomplete tasks by due date', () => {
    expect(g.overdue.map((t) => t.text)).toEqual(['overdue'])
    expect(g.today.map((t) => t.text)).toEqual(['today'])
    expect(g.upcoming.map((t) => t.text)).toEqual(['upcoming'])
    expect(g.unplanned.map((t) => t.text)).toEqual(['someday'])
  })

  it('excludes completed tasks', () => {
    const all = [...g.overdue, ...g.today, ...g.upcoming, ...g.unplanned]
    expect(all.some((t) => t.text === 'done')).toBe(false)
  })
})
