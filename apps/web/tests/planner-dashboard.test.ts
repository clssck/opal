// @vitest-environment jsdom

import { TaskPlanner, type PlannerHost } from '@opal/core/planner'
import type { TaskItem } from '@opal/core/tasks'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const cleanups: (() => void)[] = []
const installedDialogMethods: string[] = []

// jsdom exposes the element and open attribute, but not the native top layer.
beforeAll(() => {
  const methods = {
    showModal(this: HTMLDialogElement) {
      this.open = true
    },
    close(this: HTMLDialogElement) {
      this.open = false
      this.dispatchEvent(new Event('close'))
    },
  }
  for (const [key, value] of Object.entries(methods)) {
    if (!(key in HTMLDialogElement.prototype)) {
      Object.defineProperty(HTMLDialogElement.prototype, key, { configurable: true, value })
      installedDialogMethods.push(key)
    }
  }
})
afterAll(() => {
  for (const key of installedDialogMethods) Reflect.deleteProperty(HTMLDialogElement.prototype, key)
})
afterEach(() => {
  for (const dispose of cleanups.splice(0)) dispose()
  document.body.replaceChildren()
  vi.useRealTimers()
})

function task(text: string, line: number, patch: Partial<TaskItem> = {}): TaskItem {
  return {
    path: 'Projects/Planning.md',
    line,
    text,
    raw: text,
    checked: false,
    status: 'todo',
    priority: 'none',
    tags: [],
    ...patch,
  }
}

function setup(tasks?: TaskItem[], stored?: unknown) {
  vi.setSystemTime(new Date(2026, 2, 10, 12))
  const edit = vi.fn<PlannerHost['edit']>().mockResolvedValue(undefined)
  const save = vi.fn<PlannerHost['save']>()
  const open = vi.fn<PlannerHost['open']>()
  const notify = vi.fn<PlannerHost['notify']>()
  const planner = new TaskPlanner({ save, edit, open, notify }, stored)
  cleanups.push(() => planner.destroy())
  planner.setEnabled(true)
  const root = document.createElement('div')
  document.body.append(root)
  planner.mount(root)
  if (tasks) planner.setTasks(tasks)
  return { root, planner, edit, save, open, notify }
}

function button(root: ParentNode, name: string) {
  const found = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => (item.getAttribute('aria-label') ?? item.textContent) === name,
  )
  if (!found) throw new Error(`Missing button: ${name}`)
  return found
}

function dialog(root: ParentNode) {
  const found = root.querySelector<HTMLDialogElement>('dialog[open]')
  if (!found) throw new Error('No open dialog')
  return found
}

function field<T extends HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(
  root: ParentNode,
  name: string,
) {
  const found = root.querySelector<T>(`[name="${name}"]`)
  if (!found) throw new Error(`Missing field: ${name}`)
  return found
}

function fill(root: ParentNode, name: string, value: string) {
  const input = field(root, name)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

function choose(select: HTMLSelectElement, label: string) {
  const option = [...select.options].find((item) => item.textContent === label)
  if (!option) throw new Error(`Missing option: ${label}`)
  select.value = option.value
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

function shownTasks(root: ParentNode) {
  return [...root.querySelectorAll('[aria-label="Task results"] .op-task-title')].map(
    (item) => item.textContent,
  )
}

describe('Tasks dashboard', () => {
  it('keeps impossible dates out of relative views and allows repair from Unplanned', () => {
    const { root, planner } = setup([task('Bad', 0, { due: '2030-02-30' })])
    vi.setSystemTime(new Date(2030, 2, 8, 12))
    planner.setTasks([task('Bad', 0, { due: '2030-02-30' })])
    for (const view of ['Overdue', 'Today', 'Upcoming']) {
      button(root, view).click()
      expect(shownTasks(root)).toEqual([])
    }
    button(root, 'Unplanned').click()
    expect(shownTasks(root)).toEqual(['Bad'])
    expect(root.textContent).toContain('Invalid due date')
  })

  it('shares a global query with note fences, supports bypass, and refreshes when cleared', () => {
    const tasks = [task('Keep #go', 0, { tags: ['go'] }), task('Other #no', 1, { tags: ['no'] })]
    const { root, planner, save } = setup(tasks, { globalQuery: 'tag includes #go' })
    const normal = document.createElement('div')
    const bypass = document.createElement('div')
    planner.query(normal, 'not done', 'Tasks.md')
    planner.query(bypass, 'not done\nignore global query', 'Tasks.md')
    expect(shownTasks(root)).toEqual(['Keep #go'])
    expect(normal.textContent).not.toContain('Other')
    expect(bypass.textContent).toContain('Other')
    button(root, 'Global query: on').click()
    fill(dialog(root), 'global-query', '')
    button(dialog(root), 'Save global query').click()
    expect(save).toHaveBeenCalledOnce()
    expect(normal.textContent).toContain('Other')
    expect(shownTasks(root)).toEqual(['Keep #go', 'Other #no'])
  })

  it('distinguishes loading, index error and an empty vault', () => {
    const { planner, root } = setup()
    expect(root.querySelector('[role="status"]')?.textContent).toBe('Loading tasks…')
    planner.setTasks(undefined, 'The vault could not be indexed.')
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('could not be indexed')
    planner.setTasks([])
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('')
    expect(root.textContent).toContain('Add a checkbox task to a note')
  })

  it('uses due, scheduled, then start with separate open and completed date views', () => {
    const overdue = task('Due wins over schedule', 0, {
      due: '2026-03-09',
      scheduled: '2026-03-11',
    })
    const today = task('Scheduled wins over start', 1, {
      scheduled: '2026-03-10',
      start: '2026-03-11',
    })
    const upcoming = task('Future start', 2, { start: '2026-03-11' })
    const undated = task('<img src=x onerror=alert(1)>', 3, { path: 'Folder/<long> source.md' })
    const completed = task('Completed today', 4, {
      marker: 'X',
      due: '2026-03-10',
      status: 'done',
      checked: true,
    })
    const cancelled = task('Cancelled today', 5, {
      marker: '-',
      due: '2026-03-10',
      status: 'cancelled',
    })
    const { root, open } = setup([overdue, today, upcoming, undated, completed, cancelled])
    expect(shownTasks(root)).toHaveLength(6)
    for (const [view, expected] of [
      ['Overdue', overdue],
      ['Today', today],
      ['Upcoming', upcoming],
      ['Completed', completed],
      ['Unplanned', undated],
    ] as const) {
      const control = button(root, view)
      control.click()
      expect(control.getAttribute('aria-pressed')).toBe('true')
      expect(shownTasks(root)).toEqual([expected.text])
    }
    expect(root.querySelector('img, [onerror]')).toBeNull()
    button(root, 'Open Folder/<long> source.md, line 4').click()
    expect(open).toHaveBeenCalledWith(undated)
  })

  it('keeps exact marker, untouched dates, and a draft after a rejected write', async () => {
    const original = task('Review estimates', 2, {
      marker: 'X',
      status: 'done',
      checked: true,
      priority: 'lowest',
      due: '2026-03-11',
      start: '2026-03-09',
      reminder: '2026-03-10T09:30',
      recurring: 'every week',
    })
    const { root, planner, edit } = setup([original])
    edit.mockRejectedValueOnce(new Error('The task changed on disk.'))
    expect(button(root, 'Change status of Review estimates from Done to Todo').textContent).toBe(
      '[X]',
    )
    button(root, 'Edit Review estimates').click()
    const editor = dialog(root)
    expect(field(editor, 'marker').value).toBe('X')
    choose(field(editor, 'priority'), '🔺 Highest')
    button(editor, 'Clear due date').click()
    button(editor, 'Clear reminder').click()
    fill(editor, 'recurring', 'not a recurrence rule')
    button(editor, 'Save changes').click()
    expect(edit).not.toHaveBeenCalled()
    expect(editor.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    fill(editor, 'recurring', 'every day')
    planner.setTasks([original, task('Another note changed', 4)])
    expect(dialog(root)).toBe(editor)
    button(editor, 'Save changes').click()
    await vi.waitFor(() =>
      expect(editor.querySelector('[role="alert"]')?.textContent).toContain('changed on disk'),
    )
    const patch = { priority: 'highest', due: '', reminder: '', recurring: 'every day' }
    expect(edit).toHaveBeenNthCalledWith(1, original, patch)
    expect(field(editor, 'start').value).toBe('2026-03-09')
    expect(field(editor, 'recurring').value).toBe('every day')
    button(editor, 'Save changes').click()
    await vi.waitFor(() => expect(root.querySelector('dialog[open]')).toBeNull())
    expect(edit).toHaveBeenNthCalledWith(2, original, patch)
  })

  it('keeps the query editor mounted when its fenced results update', async () => {
    const original = task('Review query edit', 1)
    const { planner, edit } = setup([original])
    const queryRoot = document.createElement('div')
    document.body.append(queryRoot)
    planner.query(queryRoot, 'not done', 'Project.md')
    button(queryRoot, 'Edit Review query edit').click()
    const editor = dialog(queryRoot)
    fill(editor, 'reminder', '2026-03-10T10:15')
    planner.setTasks([original, task('Another query task', 2)])
    expect(dialog(queryRoot)).toBe(editor)
    button(editor, 'Save changes').click()
    await vi.waitFor(() => expect(queryRoot.querySelector('dialog[open]')).toBeNull())
    expect(edit).toHaveBeenCalledExactlyOnceWith(original, { reminder: '2026-03-10T10:15' })
  })

  it('validates distinct markers and next references before changing the status graph', async () => {
    const draft = task('Draft response', 1)
    const { root, planner, edit, save } = setup([draft])
    button(root, 'Task statuses').click()
    const manager = dialog(root)
    button(manager, 'Add status').click()
    const added = [...manager.querySelectorAll('fieldset')].at(-1)!
    fill(added, 'status-marker', 'x')
    fill(added, 'status-name', 'Waiting')
    choose(field(added, 'status-type'), 'On hold')
    button(manager, 'Save statuses').click()
    expect(manager.querySelector('[role="alert"]')?.textContent).toContain('already in use')
    expect(save).not.toHaveBeenCalled()
    fill(added, 'status-marker', '?')
    choose(field(manager, 'status-next'), '[?] Waiting')
    button(manager, 'Save statuses').click()
    expect(planner.settings.statuses).toContainEqual({
      marker: '?',
      name: 'Waiting',
      status: 'on-hold',
      next: 'x',
    })
    button(root, 'Change status of Draft response from Todo to Waiting').click()
    await vi.waitFor(() => expect(edit).toHaveBeenCalledExactlyOnceWith(draft, { marker: '?' }))
    button(root, 'Task statuses').click()
    const reopened = dialog(root)
    button(reopened, 'Remove [?] Waiting').click()
    button(reopened, 'Save statuses').click()
    expect(reopened.querySelector('[role="alert"]')?.textContent).toContain('existing next status')
    expect(save).toHaveBeenCalledTimes(1)
    choose(field(reopened, 'status-next'), '[x] Done')
    button(reopened, 'Save statuses').click()
    expect(planner.settings.statuses.some((status) => status.marker === '?')).toBe(false)
  })

  it('keeps discarded status drafts isolated and hides a committed non-task marker', () => {
    const { root, save } = setup([
      task('Decorative marker', 0, { marker: '!' }),
      task('Real task', 1),
    ])
    const addNonTask = () => {
      button(root, 'Task statuses').click()
      const manager = dialog(root)
      button(manager, 'Add status').click()
      const added = [...manager.querySelectorAll('fieldset')].at(-1)!
      fill(added, 'status-marker', '!')
      fill(added, 'status-name', 'Decoration')
      choose(field(added, 'status-type'), 'Non-task')
      return manager
    }
    button(addNonTask(), 'Cancel').click()
    expect(save).not.toHaveBeenCalled()
    expect(shownTasks(root)).toEqual(['Decorative marker', 'Real task'])
    button(addNonTask(), 'Save statuses').click()
    expect(shownTasks(root)).toEqual(['Real task'])
  })

  it('saves and restores a scoped filter without accepting a recursive preset', () => {
    const { root, planner, save } = setup([
      task('Early alphabet, wrong view', 0, { due: '2026-03-09' }),
      task('Later today', 1, { due: '2026-03-10' }),
      task('First today', 2, { due: '2026-03-10' }),
    ])
    button(root, 'Today').click()
    button(root, 'Edit filter').click()
    const editor = dialog(root)
    fill(editor, 'filter-name', 'Focus')
    fill(editor, 'query', 'preset Focus')
    button(editor, 'Save filter').click()
    expect(editor.querySelector('[role="alert"]')?.textContent).toContain('Circular preset')
    expect(save).not.toHaveBeenCalled()
    fill(editor, 'query', 'sort by description\nlimit 1')
    button(editor, 'Save filter').click()
    expect(planner.settings.filters).toEqual([
      { name: 'Focus', query: 'sort by description\nlimit 1', view: 'today' },
    ])
    expect(shownTasks(root)).toEqual(['First today'])
    button(root, 'All tasks').click()
    expect(shownTasks(root)).toEqual(['Early alphabet, wrong view'])
    choose(field(root, 'saved-filter'), 'Focus')
    expect(button(root, 'Today').getAttribute('aria-pressed')).toBe('true')
    expect(shownTasks(root)).toEqual(['First today'])
    button(root, 'Delete filter').click()
    button(dialog(root), 'Delete filter').click()
    expect(planner.settings.filters).toEqual([])
    expect(shownTasks(root)).toEqual(['Later today', 'First today'])
  })

  it('switches to a filtered calendar without dropping undated tasks or navigation focus', () => {
    const { root } = setup(
      [
        task('Team unscheduled', 0),
        task('Team closed', 1, { status: 'done', checked: true, marker: 'x' }),
        task('Personal unscheduled', 2),
      ],
      { filters: [{ name: 'Team', query: 'description includes Team', view: 'unplanned' }] },
    )
    choose(field(root, 'saved-filter'), 'Team')
    expect(shownTasks(root)).toEqual(['Team unscheduled'])
    button(root, 'Calendar').click()
    const unscheduled = root.querySelector('[aria-label="Unscheduled"]')
    expect(unscheduled?.textContent).toContain('Team unscheduled')
    expect(unscheduled?.textContent).not.toMatch(/Team closed|Personal unscheduled/)
    const next = button(root, 'Next month')
    next.focus()
    next.click()
    expect(root.querySelector('[aria-label="April 2026"]')).not.toBeNull()
    expect(document.activeElement).toBe(button(root, 'Next month'))
    button(root, 'Calendar').click()
    expect(shownTasks(root)).toEqual(['Team unscheduled'])
    expect(field<HTMLSelectElement>(root, 'saved-filter').selectedOptions[0].textContent).toBe(
      'Team',
    )
  })
})
