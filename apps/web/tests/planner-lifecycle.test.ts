// @vitest-environment jsdom
import {
  TaskPlanner,
  localDay,
  readPlannerSettings,
  type PlannerHost,
  type PlannerSettings,
} from '@opal/core/planner'
import { editTask, parseTasks, type TaskItem, type TaskPatch } from '@opal/core/tasks'
import { afterEach, describe, expect, it, vi } from 'vitest'

function setup(initial: string, settings?: PlannerSettings) {
  vi.useFakeTimers()
  vi.setSystemTime(new Date(2028, 1, 28, 23, 59, 59))
  const root = document.createElement('div')
  document.body.append(root)
  const path = 'Work/Board.md'
  let content = initial
  const edit = vi.fn(async (task: TaskItem, patch: TaskPatch) => {
    content = editTask(content, task, patch, localDay(), planner.settings.statuses)
    planner.setTasks(parseTasks(path, content))
  })
  const host: PlannerHost = { edit, save: vi.fn(), open: vi.fn(), link: vi.fn(), notify: vi.fn() }
  const planner = new TaskPlanner(host, settings)
  planner.setEnabled(true)
  planner.setTasks(parseTasks(path, content))
  return { planner, root, host, content: () => content }
}

afterEach(() => {
  vi.useRealTimers()
  document.body.replaceChildren()
})

describe('Tasks & Calendar across mounted panes', () => {
  it('does not deliver a reminder rolled onto the next month by Date', () => {
    const { planner, host } = setup('- [ ] Bad ⏰ 2001-02-29 12:00\n- [ ] Good ⏰ 2001-03-01 12:00')
    expect(host.notify).toHaveBeenCalledExactlyOnceWith('Reminder: Good · Work/Board.md')
    planner.destroy()
  })

  it('fires local reminders once, even with no visible view, and recomputes relative dates at midnight', () => {
    const source = [
      '- [ ] Leap (@2028-02-29 00:00) 📅 2028-02-29',
      '- [-] Skipped (@2028-02-29 00:00)',
      '- [x] Already done (@2028-02-29 00:00)',
    ].join('\n')
    const { planner, root, host } = setup(source)
    const close = planner.query(root, 'not done\ndue today', 'Today.md')
    vi.advanceTimersByTime(999)
    expect(root.textContent).not.toContain('Leap')
    expect(host.notify).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(root.textContent).toContain('Leap')
    expect(host.notify).toHaveBeenCalledWith('Reminder: Leap · Work/Board.md')
    close()
    planner.setTasks(
      parseTasks('Work/Board.md', `# Section\n${source}\n- [ ] Later (@2028-02-29 00:01)`),
    )
    vi.advanceTimersByTime(60000)
    expect(host.notify).toHaveBeenCalledTimes(2)
    expect(host.notify).toHaveBeenLastCalledWith('Reminder: Later · Work/Board.md')
    planner.destroy()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('cancels a changed reminder, suppresses deliveries while disabled, and tears down subscriptions', () => {
    const { planner, root, host } = setup('- [ ] First (@2028-02-29 00:00)')
    planner.query(root, '', 'List.md')
    planner.setTasks(parseTasks('B.md', '- [ ] Replacement (@2028-02-29 00:01)'))
    vi.advanceTimersByTime(1000)
    expect(host.notify).not.toHaveBeenCalled()
    planner.setEnabled(false)
    expect(root.querySelector('input')).toBeNull()
    vi.advanceTimersByTime(60000)
    expect(host.notify).not.toHaveBeenCalled()
    planner.destroy()
    expect(root.textContent).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('classifies custom statuses before filters and follows their configured transitions in two open views', () => {
    const settings = readPlannerSettings(undefined)
    settings.statuses.push(
      { name: 'Waiting', marker: '?', status: 'on-hold', next: '!' },
      { name: 'Shipped', marker: '!', status: 'done', next: ' ' },
      { name: 'Note', marker: 'i', status: 'non-task', next: ' ' },
    )
    const { planner, root, content } = setup(
      '- [?] Ship 🔁 every day 📅 2028-02-28\r\n- [i] Just text',
      settings,
    )
    const other = document.createElement('div')
    planner.query(root, 'not done', 'Open.md')
    planner.query(other, 'done', 'Done.md')
    expect(root.textContent).not.toContain('Just text')
    const notes = document.createElement('div')
    planner.query(notes, 'status.type is NON_TASK', 'Annotations.md')
    expect(notes.textContent).toContain('Just text')
    expect(planner.state.tasks?.map((task) => task.text)).toEqual(['Ship'])
    expect(root.textContent).toContain('Waiting')
    root.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
    expect(content()).toBe(
      '- [ ] Ship 🔁 every day 📅 2028-02-29\r\n- [!] Ship 🔁 every day 📅 2028-02-28 ✅ 2028-02-28\r\n- [i] Just text',
    )
    expect(other.textContent).toContain('Shipped')
    expect(root.textContent).toContain('2028-02-29')
    planner.destroy()
  })

  it('keeps task Markdown and plain children inert, with static query results for export', () => {
    const { planner, root, host } = setup(
      '- [ ] **Report** [[Work|Read]] #office\n  - plain child\n  - [x] <script>bad()</script>',
    )
    const source =
      'not done\nshow tree\nhide tags\nhide backlink\nhide task count\nhide edit button\nhide toolbar'
    planner.query(root, source, 'Dashboard.md')
    expect(root.querySelector('strong')?.textContent).toBe('Report')
    expect(root.querySelector('script')).toBeNull()
    expect(root.textContent).not.toContain('#office')
    expect(root.textContent).toContain('plain child')
    expect(root.textContent).toContain('<script>bad()</script>')
    root.querySelector<HTMLButtonElement>('button[aria-label="Open Work"]')!.click()
    expect(host.link).toHaveBeenCalledWith('Work', 'Work/Board.md')
    const pdf = document.createElement('div')
    planner.query(pdf, source, 'Dashboard.md', true)()
    expect(pdf.textContent).toContain('Report')
    expect(pdf.querySelector('button,input,script')).toBeNull()
    planner.setTasks([])
    expect(root.textContent).not.toContain('Report')
    expect(pdf.textContent).toContain('Report')
    planner.destroy()
  })

  it('makes a postponed date a guarded source edit and rejects executable query expressions', () => {
    const { planner, root, content, host } = setup('- [ ] Ship 📅 2028-02-20 ^anchor')
    const dispose = planner.query(root, 'not done\ndue before today', 'Home.md')
    root
      .querySelector<HTMLButtonElement>('button[aria-label="Postpone due date to 2028-02-29"]')!
      .click()
    expect(content()).toBe('- [ ] Ship 📅 2028-02-29 ^anchor')
    expect(root.querySelector('input[type=checkbox]')).toBeNull()
    dispose()
    planner.query(root, 'filter by function (document.body.id="code-ran")', 'Home.md')
    expect(root.querySelector('[role=alert]')?.textContent).toContain('Tasks:')
    expect(document.body.id).not.toBe('code-ran')
    expect(host.edit).toHaveBeenCalledTimes(1)
    planner.destroy()
  })
})
