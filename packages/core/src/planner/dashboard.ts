/// <reference lib="dom" />

import { makeFragment } from '@opal/dom'
import { isTaskDay, type TaskItem, type TaskPriority } from '../tasks'
import { renderCalendar } from './calendar'
import { markerLabel, openTaskEditor, priorityLabels, taskMarker } from './dashboard-editor'
import {
  confirmFilterDeletion,
  openFilterEditor,
  openGlobalQuery,
  openStatusManager,
  sameFilter,
} from './dashboard-settings'
import { controls, errorText } from './dashboard-ui'
import {
  statusFor,
  taskDate,
  taskIsOpen,
  type PlannerHost,
  type PlannerMount,
  type PlannerState,
  type SavedFilter,
  type TaskView,
} from './model'
import { queryTasks } from './query'

export { openTaskEditor } from './dashboard-editor'

const views: Record<Exclude<TaskView, 'calendar'>, string> = {
  all: 'All tasks',
  today: 'Today',
  overdue: 'Overdue',
  upcoming: 'Upcoming',
  unplanned: 'Unplanned',
  completed: 'Completed',
}
const emptyMessages: Record<Exclude<TaskView, 'calendar'>, string> = {
  all: 'No tasks in this vault. Add a checkbox task to a note to get started.',
  today: 'No open tasks dated today.',
  overdue: 'No overdue tasks.',
  upcoming: 'No open tasks with a future date.',
  unplanned: 'No open tasks without a date.',
  completed: 'No completed tasks.',
}
const priorityOrder: Record<TaskPriority, number> = {
  highest: 0,
  high: 1,
  medium: 2,
  none: 3,
  low: 4,
  lowest: 5,
}

function isInView(task: TaskItem, view: TaskView, today: string): boolean {
  if (view === 'all') return true
  if (view === 'completed') return task.status === 'done'
  if (!taskIsOpen(task)) return false
  if (view === 'calendar') return true
  const date = taskDate(task)
  if (!date || !isTaskDay(date)) return view === 'unplanned'
  if (view === 'unplanned') return false
  if (view === 'today') return date === today
  return view === 'overdue' ? date < today : date > today
}

function compareTasks(a: TaskItem, b: TaskItem): number {
  const open = Number(taskIsOpen(b)) - Number(taskIsOpen(a))
  if (open) return open
  const aDate = taskDate(a)
  const bDate = taskDate(b)
  if (aDate !== bDate) return !aDate ? 1 : !bDate ? -1 : aDate < bDate ? -1 : 1
  return (
    priorityOrder[a.priority] - priorityOrder[b.priority] ||
    a.path.localeCompare(b.path) ||
    a.line - b.line
  )
}

export function mountDashboard(root: HTMLElement, host: PlannerHost): PlannerMount {
  const { element, button, field, select, option } = controls(root)
  const shell = element('div', 'op-dashboard')
  const header = element('header', 'op-dashboard-header')
  const heading = element('h1', 'op-heading', 'Tasks')
  const settings = button('Task statuses', () => {
    if (state) openStatusManager(shell, () => state!, host)
  })
  settings.setAttribute('aria-haspopup', 'dialog')
  header.append(heading, settings)
  const nav = element('nav', 'op-views')
  nav.setAttribute('aria-label', 'Task views')
  const viewButtons = new Map<TaskView, HTMLButtonElement>()
  for (const [value, label] of Object.entries(views)) {
    const next = value as Exclude<TaskView, 'calendar'>
    const control = button(label, () => changeView(next))
    viewButtons.set(next, control)
    nav.append(control)
  }
  const calendar = button(
    'Calendar',
    () => changeView(view === 'calendar' ? listView : 'calendar', true),
    'op-calendar-toggle',
  )
  viewButtons.set('calendar', calendar)
  nav.append(calendar)

  const tools = element('div', 'op-filter-tools')
  const filter = button('Edit filter', () => {
    if (state) openFilterEditor(shell, () => state!, host, view, query, selected, applyFilter)
  })
  filter.setAttribute('aria-haspopup', 'dialog')
  filter.dataset.opFocusFallback = ''
  const filters = select('saved-filter', {}, '')
  filters.addEventListener('change', () => {
    const saved = filters.value === '' ? undefined : state?.settings.filters[Number(filters.value)]
    if (saved) {
      view = saved.view
      if (view !== 'calendar') listView = view
    }
    applyFilter(saved?.query ?? '', saved)
  })
  const deleteFilter = button('Delete filter', () => {
    if (state && selected)
      confirmFilterDeletion(
        shell,
        () => state!,
        host,
        selected,
        () => applyFilter(''),
      )
  })
  const clearFilter = button('Clear filter', () => {
    applyFilter('')
    filter.focus()
  })
  deleteFilter.setAttribute('aria-haspopup', 'dialog')
  const global = button('Global query', () => {
    if (state) openGlobalQuery(shell, () => state!, host)
  })
  global.setAttribute('aria-haspopup', 'dialog')
  tools.append(field('Saved filters', filters), filter, deleteFilter, clearFilter, global)

  const resultBar = element('div', 'op-result-bar')
  const count = element('span', 'op-muted')
  count.setAttribute('role', 'status')
  const queryLabel = element('span', 'op-active-filter')
  resultBar.append(count, queryLabel)
  const error = element('p', 'op-error op-state')
  error.setAttribute('role', 'alert')
  const empty = element('p', 'op-state')
  const list = element('ul', 'op-task-list')
  list.setAttribute('aria-label', 'Task results')
  const calendarRoot = element('div', 'op-dashboard-calendar')
  shell.append(header, nav, tools, resultBar, error, empty, list, calendarRoot)
  const hasPlannerClass = root.classList.contains('opal-planner')
  root.classList.add('opal-planner')
  root.replaceChildren(shell)

  let state: PlannerState | undefined
  let view: TaskView = 'all'
  let listView: Exclude<TaskView, 'calendar'> = 'all'
  let month = ''
  let query = ''
  let selected: SavedFilter | undefined
  let filterOptions: readonly SavedFilter[] | undefined
  let destroyed = false
  const pending = new Map<string, HTMLButtonElement>()

  function changeView(next: TaskView, preserveFilter = false) {
    if (view === next) return
    view = next
    if (next !== 'calendar') listView = next
    if (!preserveFilter && selected?.view !== next) selected = undefined
    render()
  }

  function applyFilter(source: string, saved?: SavedFilter) {
    query = source
    selected = saved
    render()
  }

  function openEditor(task: TaskItem) {
    if (state) openTaskEditor(shell, task, state, host)
  }

  async function advance(task: TaskItem, next: string, key: string, control: HTMLButtonElement) {
    if (pending.has(key)) return
    pending.set(key, control)
    control.setAttribute('aria-disabled', 'true')
    try {
      await host.edit(task, { marker: next })
    } catch (reason) {
      if (!destroyed) host.notify(errorText(reason))
    } finally {
      pending.get(key)?.removeAttribute('aria-disabled')
      pending.delete(key)
    }
  }

  function renderRow(task: TaskItem, current: PlannerState, key: string) {
    const status = statusFor(task, current.settings.statuses)
    const marker = taskMarker(task)
    const text = task.text || 'Untitled task'
    const row = element('li', 'op-task-row')
    row.dataset.opRow = key
    row.dataset.status = status.status
    const toggle = button(
      markerLabel(marker),
      () => void advance(task, status.next, key, toggle),
      'op-marker',
    )
    toggle.dataset.opTaskAction = 'status'
    toggle.disabled = marker === status.next
    if (pending.has(key)) {
      toggle.setAttribute('aria-disabled', 'true')
      pending.set(key, toggle)
    }
    const next = current.settings.statuses.find((item) => item.marker === status.next)
    toggle.setAttribute(
      'aria-label',
      toggle.disabled
        ? `${status.name}: ${text}`
        : `Change status of ${text} from ${status.name} to ${next?.name ?? markerLabel(status.next)}`,
    )
    toggle.title = toggle.getAttribute('aria-label') ?? ''
    const body = element('div', 'op-task-body')
    const title = element('span', 'op-task-title', text)
    title.dir = 'auto'
    const metadata = element('span', 'op-task-meta')
    const date = taskDate(task)
    if (taskIsOpen(task) && date && isTaskDay(date) && date < current.today)
      metadata.append(element('span', 'op-overdue', 'Overdue'))
    if (marker !== ' ') metadata.append(element('span', 'op-status-label', status.name))
    if (task.priority !== 'none')
      metadata.append(element('span', 'op-priority', priorityLabels[task.priority]))
    for (const [label, value] of [
      ['Due', task.due],
      ['Scheduled', task.scheduled],
      ['Starts', task.start],
      ['Done', task.done],
      ['Cancelled', task.cancelled],
      ['Reminder', task.reminder],
    ] as const) {
      if (!value) continue
      if (!isTaskDay(value.slice(0, 10))) {
        metadata.append(
          element('span', 'op-overdue', `Invalid ${label.toLowerCase()} date: ${value}`),
        )
        continue
      }
      const timestamp = element('time', '', `${label} ${value.replace('T', ' ')}`)
      timestamp.dateTime = value
      metadata.append(timestamp)
    }
    if (task.recurring) metadata.append(element('span', '', `Repeats ${task.recurring}`))
    const source = button(task.path, () => host.open(task), 'op-task-source')
    source.dir = 'auto'
    source.dataset.opTaskAction = 'source'
    source.title = `${task.path}:${task.line + 1}`
    source.setAttribute('aria-label', `Open ${task.path}, line ${task.line + 1}`)
    body.append(title, source)
    if (metadata.childElementCount) body.append(metadata)
    const edit = button('Edit', () => openEditor(task), 'op-task-edit')
    edit.dataset.opTaskAction = 'edit'
    edit.setAttribute('aria-label', `Edit ${text}`)
    row.append(toggle, body, edit)
    return row
  }

  function renderResults() {
    if (!state || destroyed) return
    const current = state
    const { tasks, today } = current
    const active = root.ownerDocument.activeElement
    const activeRow = list.contains(active)
      ? active?.closest<HTMLElement>('[data-op-row]')
      : undefined
    const action = activeRow ? active?.getAttribute('data-op-task-action') : undefined
    const activeKey = activeRow?.dataset.opRow
    list.replaceChildren()
    list.hidden = true
    error.textContent = current.error ?? ''
    empty.hidden = true
    if (!tasks) {
      calendarRoot.hidden = true
      count.textContent = current.error ? 'Tasks unavailable' : 'Loading tasks…'
      return
    }
    let matches: TaskItem[]
    const candidate = (task: TaskItem) => isInView(task, view, today)
    try {
      if (query || current.settings.globalQuery) {
        const presets = Object.fromEntries(
          current.settings.filters.map((filter) => [filter.name, filter.query]),
        )
        matches = queryTasks(query, tasks, today, current.settings.statuses, '', undefined, {
          candidate,
          presets,
          globalQuery: current.settings.globalQuery,
        }).tasks
      } else {
        matches = tasks.filter(candidate).sort(compareTasks)
      }
    } catch (reason) {
      calendarRoot.hidden = true
      count.textContent = 'Filter not applied'
      error.textContent = errorText(reason)
      return
    }
    const result = `${matches.length} ${matches.length === 1 ? 'task' : 'tasks'}`
    if (count.textContent !== result) count.textContent = result
    calendarRoot.hidden = view !== 'calendar'
    if (view === 'calendar') {
      month ||= today.slice(0, 7)
      renderCalendar(calendarRoot, {
        tasks: matches,
        today,
        month,
        onMonth: (next) => {
          month = next
          renderResults()
        },
        edit: openEditor,
        move: (task, patch) => host.edit(task, patch),
        notify: (message) => host.notify(message),
      })
    } else if (matches.length) {
      const rows = makeFragment(root.ownerDocument)
      let focus: HTMLElement | null | undefined
      for (const task of matches) {
        const key = `${task.path}\n${task.line}`
        const row = renderRow(task, current, key)
        if (key === activeKey && action)
          focus = row.querySelector(`[data-op-task-action="${action}"]`)
        rows.append(row)
      }
      list.append(rows)
      list.hidden = false
      focus?.focus()
    } else {
      empty.textContent = query
        ? 'No tasks match this filter. Edit or clear the filter to broaden the results.'
        : emptyMessages[view]
      empty.hidden = false
    }
    if (activeKey && root.ownerDocument.activeElement === root.ownerDocument.body) {
      viewButtons.get(view)?.focus()
    }
  }

  function render() {
    if (!state || destroyed) return
    for (const [key, control] of viewButtons)
      control.setAttribute('aria-pressed', String(view === key))
    const saved = state.settings.filters
    if (saved !== filterOptions) {
      filters.replaceChildren(option('', saved.length ? 'Select saved filter' : 'No saved filters'))
      for (const [index, item] of saved.entries()) filters.append(option(String(index), item.name))
      filterOptions = saved
    }
    const activeFilter = selected
    const selectedIndex = activeFilter
      ? saved.findIndex((item) => sameFilter(item, activeFilter))
      : -1
    if (selectedIndex < 0) selected = undefined
    filters.value = selectedIndex < 0 ? '' : String(selectedIndex)
    filters.disabled = saved.length === 0
    deleteFilter.hidden = !selected
    clearFilter.hidden = !query && !selected
    filter.classList.toggle('is-active', Boolean(query))
    global.classList.toggle('is-active', Boolean(state.settings.globalQuery))
    global.textContent = state.settings.globalQuery ? 'Global query: on' : 'Global query'
    queryLabel.textContent = selected?.name ?? (query ? 'Custom filter active' : '')
    renderResults()
  }

  return {
    update(next) {
      if (destroyed) return
      state = next
      render()
    },
    destroy() {
      destroyed = true
      shell.remove()
      if (!hasPlannerClass) root.classList.remove('opal-planner')
    },
  }
}
