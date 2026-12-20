// @vitest-environment jsdom

import { editTask, parseTasks, type TaskItem, type TaskPatch } from '@opal/core/tasks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderCalendar } from '../../../packages/core/src/planner/calendar'

function fixture(tasks: readonly TaskItem[], month = '2024-02', today = '2024-02-29') {
  const root = document.createElement('div')
  document.body.append(root)
  const edit = vi.fn<(task: TaskItem) => void>()
  const move = vi
    .fn<(task: TaskItem, patch: TaskPatch) => Promise<void>>()
    .mockResolvedValue(undefined)
  const notify = vi.fn<(message: string) => void>()
  const onMonth = vi.fn((next: string) => update({ month: next }))
  const state = { month, today, tasks }
  function update(patch: Partial<typeof state> = {}) {
    Object.assign(state, patch)
    renderCalendar(root, { ...state, onMonth, edit, move, notify })
  }
  update()
  return { root, edit, move, notify, update, onMonth }
}

function day(root: HTMLElement, value: string) {
  return root.querySelector<HTMLButtonElement>(`button[data-date="${value}"]`)!
}

function key(node: HTMLElement, name: string) {
  node.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }))
}

function fireDrag(node: HTMLElement, type: string, relatedTarget?: HTMLElement) {
  const transfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, relatedTarget })
  Object.defineProperty(event, 'dataTransfer', { value: transfer })
  node.dispatchEvent(event)
  return { transfer, event }
}

function row(root: HTMLElement, name: string) {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('button[aria-label^="Edit "]')).find(
    (button) => button.querySelector('.op-cal-name')?.textContent === name,
  )!
}

afterEach(() => document.body.replaceChildren())

describe('planner calendar', () => {
  it('anchors leap-month weeks to local weekdays and opens the corresponding agenda', () => {
    const due = '2024-02-29'
    const task = parseTasks('Home.md', `- [ ] Leap day 📅 ${due}`)[0]
    const { root, edit } = fixture([task], '2024-02', '2024-02-28')
    expect(
      Array.from(
        root.querySelectorAll<HTMLButtonElement>('button[data-date]'),
        (b) => b.dataset.date,
      ),
    ).toEqual([
      '2024-01-29',
      '2024-01-30',
      '2024-01-31',
      '2024-02-01',
      '2024-02-02',
      '2024-02-03',
      '2024-02-04',
      '2024-02-05',
      '2024-02-06',
      '2024-02-07',
      '2024-02-08',
      '2024-02-09',
      '2024-02-10',
      '2024-02-11',
      '2024-02-12',
      '2024-02-13',
      '2024-02-14',
      '2024-02-15',
      '2024-02-16',
      '2024-02-17',
      '2024-02-18',
      '2024-02-19',
      '2024-02-20',
      '2024-02-21',
      '2024-02-22',
      '2024-02-23',
      '2024-02-24',
      '2024-02-25',
      '2024-02-26',
      '2024-02-27',
      '2024-02-28',
      '2024-02-29',
      '2024-03-01',
      '2024-03-02',
      '2024-03-03',
    ])
    expect(day(root, '2024-02-28').getAttribute('aria-current')).toBe('date')
    const selected = day(root, due)
    expect(selected.getAttribute('aria-label')).toContain('Thursday, February 29, 2024, 1 task')
    selected.click()
    row(root, 'Leap day').click()
    expect(edit).toHaveBeenCalledOnce()
    expect(edit).toHaveBeenCalledWith(task)
  })

  it('moves focus across year boundaries and clamps navigation to leap day', () => {
    const { root, onMonth, update } = fixture([], '2023-12', '2023-12-31')
    const december = day(root, '2023-12-31')
    december.focus()
    key(december, 'ArrowRight')
    expect(document.activeElement).toBe(day(root, '2024-01-01'))
    expect(onMonth).toHaveBeenLastCalledWith('2024-01')

    day(root, '2024-01-31').click()
    const next = root.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!
    next.focus()
    next.click()
    expect(day(root, '2024-02-29').getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement).toBe(root.querySelector('button[aria-label="Next month"]'))
    root.querySelector<HTMLButtonElement>('button[data-cal-focus="today"]')!.click()
    expect(day(root, '2023-12-31').getAttribute('aria-pressed')).toBe('true')

    update({ month: '2021-02' })
    expect(root.querySelectorAll('button[data-date]')).toHaveLength(28)
    expect(day(root, '2021-03-01')).toBeNull()
  })

  it('keeps every task reachable on crowded days and preserves the expanded focus across refresh', () => {
    const due = '2024-02-29'
    const title = '<img src=x onerror=alert(1)> ' + 'A'.repeat(140)
    const markdown = Array.from(
      { length: 41 },
      (_, i) => `- [ ] ${i === 40 ? title : `Task ${i + 1}`} 📅 ${due}`,
    ).join('\n')
    const tasks = parseTasks('Crowded.md', markdown)
    const { root, update, edit } = fixture(tasks)
    expect(day(root, due).getAttribute('aria-label')).toContain('41 tasks')
    expect(row(root, title)).toBeUndefined()
    root.querySelector<HTMLButtonElement>('.op-cal-more')!.click()
    root.querySelector<HTMLButtonElement>('.op-cal-more')!.click()
    expect(document.activeElement).toBe(row(root, title))
    expect(root.querySelector('img, [onerror]')).toBeNull()

    update({ tasks: tasks.map((task) => ({ ...task })) })
    expect(document.activeElement).toBe(row(root, title))
    row(root, title).click()
    expect(edit).toHaveBeenCalledWith(tasks[40])
  })

  it.each([
    {
      markdown: '- [ ] Change date 📅 2024-02-29 ⏳ 2024-02-27 🛫 2024-02-01',
      patch: { due: '2024-03-02' },
    },
    {
      markdown: '- [ ] Change date ⏳ 2024-02-29 🛫 2024-02-01',
      patch: { scheduled: '2024-03-02' },
    },
    { markdown: '- [ ] Change date 🛫 2024-02-29', patch: { start: '2024-03-02' } },
  ])('moves only the date represented in the month grid: $markdown', ({ markdown, patch }) => {
    const task = parseTasks('Work.md', markdown)[0]
    const { root, move, update } = fixture([task])
    let written = markdown
    move.mockImplementationOnce(async (updated, changes) => {
      written = editTask(markdown, updated, changes, '2024-02-29')
      update({ tasks: parseTasks('Work.md', written) })
    })
    const preview = day(root, '2024-02-29').querySelector<HTMLElement>('[draggable="true"]')!
    const destination = day(root, '2024-03-02')
    fireDrag(preview, 'dragstart')
    fireDrag(destination, 'drop')
    expect(move).toHaveBeenCalledExactlyOnceWith(task, patch)
    expect(written).toBe(markdown.replace('2024-02-29', '2024-03-02'))
    expect(day(root, '2024-03-02').getAttribute('aria-label')).toContain('1 task')
    expect(day(root, '2024-02-29').getAttribute('aria-label')).toContain('0 tasks')
  })

  it('keeps an invalid note date visible and correctable in the unscheduled section', () => {
    const [task] = parseTasks('Inbox.md', '- [ ] Fix this deadline 📅 2024-02-30')
    const { root, move } = fixture([task])
    const source = row(root, 'Fix this deadline')
    expect(source.textContent).toContain('Invalid due date')
    fireDrag(source, 'dragstart')
    fireDrag(day(root, '2024-02-29'), 'drop')
    expect(move).toHaveBeenCalledExactlyOnceWith(task, { due: '2024-02-29' })
  })

  it('uses the editor from the unscheduled row and schedules an undated task via drag and drop', () => {
    const task = parseTasks('Ideas.md', '- [ ] Try a new route')[0]
    const { root, edit, move, update } = fixture([task])
    const source = row(root, 'Try a new route')
    const unscheduled = root.querySelector<HTMLElement>('section[aria-label="Unscheduled"]')!
    expect(unscheduled.contains(source)).toBe(true)
    source.focus()
    source.click()
    expect(edit).toHaveBeenCalledExactlyOnceWith(task)

    const date = '2024-02-10'
    move.mockImplementationOnce(async (updated, patch) =>
      update({ tasks: [{ ...updated, ...patch }] }),
    )
    const destination = day(root, date)
    fireDrag(source, 'dragstart')
    expect(fireDrag(destination, 'dragover').event.defaultPrevented).toBe(true)
    fireDrag(destination, 'drop')
    expect(move).toHaveBeenCalledExactlyOnceWith(task, { scheduled: date })
    expect(root.querySelector('section[aria-label="Unscheduled"]')?.textContent).toContain(
      'No unscheduled tasks.',
    )
    day(root, date).click()
    expect(row(root, 'Try a new route').textContent).toContain('Scheduled')
  })

  it('ignores external and same-day drops, and clears drag feedback on cancellation', () => {
    const today = '2024-02-29'
    const task = parseTasks('Home.md', `- [ ] Read 📅 ${today}`)[0]
    const { root, move } = fixture([task])
    const source = row(root, 'Read')
    const destination = day(root, '2024-02-28')
    expect(fireDrag(destination, 'dragover').event.defaultPrevented).toBe(false)
    expect(fireDrag(destination, 'drop').event.defaultPrevented).toBe(false)
    fireDrag(source, 'dragstart')
    fireDrag(day(root, today), 'drop')
    fireDrag(source, 'dragstart')
    fireDrag(destination, 'dragover')
    expect(destination.classList.contains('op-cal-target')).toBe(true)
    fireDrag(destination, 'dragleave', destination.firstElementChild as HTMLElement)
    expect(destination.classList.contains('op-cal-target')).toBe(true)
    fireDrag(source, 'dragend')
    expect(destination.classList.contains('op-cal-target')).toBe(false)
    fireDrag(destination, 'drop')
    expect(move).not.toHaveBeenCalled()
  })

  it('prevents a duplicate write during refresh, reports rejection, and permits retry', async () => {
    const task = parseTasks('Home.md', '- [ ] Read 📅 2024-02-29')[0]
    const { root, move, notify, update } = fixture([task])
    const { promise, reject } = Promise.withResolvers<void>()
    move.mockReturnValueOnce(promise)
    const destination = '2024-02-20'
    fireDrag(row(root, 'Read'), 'dragstart')
    fireDrag(day(root, destination), 'drop')
    update({ tasks: [{ ...task }] })
    expect(fireDrag(row(root, 'Read'), 'dragstart').event.defaultPrevented).toBe(true)
    fireDrag(day(root, destination), 'drop')
    expect(move).toHaveBeenCalledOnce()

    reject(new Error('Task changed in the note.'))
    await Promise.resolve()
    expect(notify).toHaveBeenCalledExactlyOnceWith(
      'Could not reschedule task: Task changed in the note.',
    )
    expect(day(root, destination).getAttribute('aria-label')).toContain('0 tasks')
    expect(day(root, '2024-02-29').getAttribute('aria-label')).toContain('1 task')
    fireDrag(row(root, 'Read'), 'dragstart')
    fireDrag(day(root, destination), 'drop')
    expect(move).toHaveBeenCalledTimes(2)
  })
})
