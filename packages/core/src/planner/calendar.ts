/// <reference lib="dom" />

import { isTaskDay, type TaskItem, type TaskPatch } from '../tasks'
import { controls, errorText } from './dashboard-ui'
import { taskDate } from './model'

interface CalendarOptions {
  tasks: readonly TaskItem[]
  today: string
  month: string
  onMonth: (month: string) => void
  edit: (task: TaskItem) => void
  move: (task: TaskItem, patch: TaskPatch) => Promise<void>
  notify: (message: string) => void
}

const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric', timeZone: 'UTC' })
const fullDate = new Intl.DateTimeFormat('en', { dateStyle: 'full', timeZone: 'UTC' })
const agendaDate = new Intl.DateTimeFormat('en', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
})
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const dateLabels = { due: 'Due', scheduled: 'Scheduled', start: 'Start' }
const writes = new WeakMap<HTMLElement, Set<string>>()

// Move the displayed date only. Scheduling an undated task doesn't create a deadline.
function dateField(task: TaskItem) {
  if (task.due) return 'due'
  if (task.scheduled || !task.start) return 'scheduled'
  return 'start'
}

// Task dates are civil days. UTC arithmetic on their ISO keys keeps them
// fixed even across local clock changes; the caller supplies the local Today.
function shiftMonth(day: string, delta: number) {
  const date = new Date(day)
  const original = date.getUTCDate()
  date.setUTCMonth(date.getUTCMonth() + delta + 1, 0)
  date.setUTCDate(Math.min(original, date.getUTCDate()))
  return date.toISOString().slice(0, 10)
}

export function renderCalendar(root: HTMLElement, options: CalendarOptions): void {
  const { month, today, tasks } = options
  const { element, button } = controls(root)
  const active = root.ownerDocument.activeElement
  const focus = active && root.contains(active) ? active.getAttribute('data-cal-focus') : null
  const focusedTask = focus === 'task' ? active?.getAttribute('data-cal-task') : null
  const pendingWrites = writes.get(root) ?? new Set<string>()
  writes.set(root, pendingWrites)
  const calendar = element('div', 'op-calendar')
  const header = element('div', 'op-cal-heading')
  const nav = element('div', 'op-cal-nav')
  const body = element('div', 'op-cal-body')
  const grid = element('div', 'op-cal-grid')
  const agenda = element('div', 'op-cal-agenda')
  const dayList = element('section', 'op-cal-section')
  const backlog = element('section', 'op-cal-section')
  const days = new Map<string, TaskItem[]>()
  const buttons = new Map<string, HTMLButtonElement>()
  const unscheduled: TaskItem[] = []
  const invalidDates = new Set<TaskItem>()

  const date = new Date(`${month}-01`)
  const title = monthName.format(date)
  const monthIndex = date.getUTCMonth()
  const start = (date.getUTCDay() + 6) % 7
  date.setUTCDate(1 - start)
  do {
    days.set(date.toISOString().slice(0, 10), [])
    date.setUTCDate(date.getUTCDate() + 1)
  } while (date.getUTCMonth() === monthIndex || date.getUTCDay() !== 1)

  for (const task of tasks) {
    const day = taskDate(task)
    if (day) {
      const entries = days.get(day)
      if (entries) {
        entries.push(task)
        continue
      }
      if (isTaskDay(day)) continue
      invalidDates.add(task)
    }
    unscheduled.push(task)
  }
  const previous = root.dataset.calendarDate
  let selected = previous?.startsWith(month)
    ? previous
    : today.startsWith(month)
      ? today
      : `${month}-01`
  if (!previous?.startsWith(month) && !today.startsWith(month)) {
    for (const [day, list] of days) {
      if (day.startsWith(month) && list.length) {
        selected = day
        break
      }
    }
  }

  let dragged: { task: TaskItem; key: string } | undefined
  let target: HTMLButtonElement | undefined
  let restoreTaskFocus: HTMLButtonElement | undefined
  function clearDrag() {
    target?.classList.remove('op-cal-target')
    target = undefined
    dragged = undefined
  }

  function enableDrag(node: HTMLElement, task: TaskItem, key: string) {
    node.draggable = true
    node.addEventListener('dragstart', (event) => {
      if (pendingWrites.has(key)) {
        event.preventDefault()
        return
      }
      // Only a drag originating in this calendar may write. Never transfer note contents.
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('application/x-opal-task', 'move')
      }
      dragged = { task, key }
      event.stopPropagation()
    })
    node.addEventListener('dragend', clearDrag)
  }

  async function moveTask(task: TaskItem, key: string, day: string) {
    if (taskDate(task) === day || pendingWrites.has(key)) return
    pendingWrites.add(key)
    try {
      await options.move(task, { [dateField(task)]: day })
    } catch (reason) {
      options.notify(`Could not reschedule task: ${errorText(reason)}`)
    } finally {
      pendingWrites.delete(key)
    }
  }

  function taskRow(task: TaskItem) {
    const text = task.text || 'Untitled task'
    const dateLabel = dateLabels[dateField(task)]
    const label = invalidDates.has(task)
      ? `Invalid ${dateLabel.toLowerCase()} date`
      : taskDate(task)
        ? dateLabel
        : ''
    const source = `${task.path}:${task.line + 1}`
    const key = `${task.path}\n${task.line}`
    const row = button(
      '',
      () => {
        if (!pendingWrites.has(key)) options.edit(task)
      },
      'op-cal-task',
    )
    row.dataset.calFocus = 'task'
    row.dataset.calTask = key
    row.setAttribute('aria-label', `Edit ${text}, ${label ? `${label}, ` : ''}${source}`)
    const name = element('span', 'op-cal-name', text)
    const path = element('span', 'op-cal-path', source)
    name.dir = path.dir = 'auto'
    const meta = element('span', 'op-cal-meta')
    if (label) meta.append(element('span', 'op-cal-kind', label))
    meta.append(path)
    row.append(name, meta)
    enableDrag(row, task, key)
    if (focusedTask === key) restoreTaskFocus = row
    return row
  }

  function showList(section: HTMLElement, heading: string, list: TaskItem[]) {
    const name = element('div', 'op-cal-list-heading', heading)
    name.append(element('span', 'op-cal-total', String(list.length)))
    name.setAttribute('aria-live', 'polite')
    section.setAttribute('aria-label', heading)
    section.replaceChildren(name)
    if (!list.length) {
      section.append(
        element(
          'div',
          'op-cal-empty',
          section === backlog ? 'No unscheduled tasks.' : 'No tasks for this day.',
        ),
      )
      return
    }
    const rows = element('div', 'op-cal-rows')
    section.append(rows)
    let shown = 0
    const more = button('', () => appendPage(20, true), 'op-cal-more')
    function appendPage(count: number, focusNew: boolean) {
      const first = shown
      const end = Math.min(shown + count, list.length)
      for (; shown < end; shown++) rows.append(taskRow(list[shown]))
      if (shown < list.length) {
        more.textContent = `Show ${Math.min(20, list.length - shown)} more`
        rows.append(more)
      } else more.remove()
      if (focusNew) (rows.children[first] as HTMLElement).focus()
    }
    const focusIndex =
      focusedTask == null
        ? -1
        : list.findIndex((task) => focusedTask === `${task.path}\n${task.line}`)
    appendPage(Math.max(20, Math.ceil((focusIndex + 1) / 20) * 20), false)
  }

  function select(day: string, focusDay = false) {
    root.dataset.calendarDate = day
    if (!day.startsWith(month)) {
      if (focusDay) buttons.get(day)?.focus()
      options.onMonth(day.slice(0, 7))
      return
    }
    const old = buttons.get(selected)!
    old.tabIndex = -1
    old.setAttribute('aria-pressed', 'false')
    selected = day
    const current = buttons.get(day)!
    current.tabIndex = 0
    current.setAttribute('aria-pressed', 'true')
    if (focusDay) current.focus()
    showList(dayList, agendaDate.format(new Date(day)), days.get(day)!)
  }

  const prev = button('‹', () => select(shiftMonth(selected, -1)))
  const next = button('›', () => select(shiftMonth(selected, 1)))
  const current = button('Today', () => select(today))
  prev.setAttribute('aria-label', 'Previous month')
  next.setAttribute('aria-label', 'Next month')
  prev.dataset.calFocus = 'prev'
  next.dataset.calFocus = 'next'
  current.dataset.calFocus = 'today'
  nav.setAttribute('role', 'group')
  nav.setAttribute('aria-label', `${title} navigation`)
  nav.append(prev, current, next)
  const heading = element('strong', '', title)
  heading.setAttribute('aria-live', 'polite')
  header.append(heading, nav)
  grid.dir = 'ltr'
  grid.setAttribute('role', 'group')
  grid.setAttribute('aria-label', title)
  grid.setAttribute('aria-description', 'Use the arrow keys to select a day.')
  for (const weekday of weekdays) {
    const label = element('span', 'op-cal-weekday', weekday)
    label.setAttribute('aria-hidden', 'true')
    grid.append(label)
  }

  for (const [day, list] of days) {
    const cell = button('', () => select(day, true), 'op-cal-day')
    const value = new Date(day)
    const count = list.length
    cell.dataset.date = day
    cell.dataset.calFocus = 'date'
    cell.tabIndex = -1
    cell.setAttribute('aria-pressed', 'false')
    cell.setAttribute(
      'aria-label',
      `${fullDate.format(value)}, ${count} ${count === 1 ? 'task' : 'tasks'}`,
    )
    if (!day.startsWith(month)) cell.classList.add('op-cal-other')
    if (day === today) cell.setAttribute('aria-current', 'date')
    const caption = element('span', 'op-cal-caption')
    caption.append(element('span', 'op-cal-number', String(value.getUTCDate())))
    if (count) caption.append(element('span', 'op-cal-count', count > 99 ? '99+' : String(count)))
    cell.append(caption)
    for (let i = 0; i < Math.min(2, count); i++) {
      const task = list[i]
      const text = task.text || 'Untitled task'
      const preview = element('span', 'op-cal-preview', text)
      preview.dir = 'auto'
      preview.title = text
      preview.setAttribute('aria-hidden', 'true')
      enableDrag(preview, task, `${task.path}\n${task.line}`)
      cell.append(preview)
    }
    cell.addEventListener('dragover', (event) => {
      if (!dragged) return
      event.preventDefault()
      event.stopPropagation()
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move'
      if (target === cell) return
      target?.classList.remove('op-cal-target')
      target = cell
      cell.classList.add('op-cal-target')
    })
    cell.addEventListener('dragleave', (event) => {
      const related = event.relatedTarget as Node | null
      if (target !== cell || (related?.nodeType && cell.contains(related))) return
      cell.classList.remove('op-cal-target')
      target = undefined
    })
    cell.addEventListener('drop', (event) => {
      if (!dragged) return
      event.preventDefault()
      event.stopPropagation()
      const { task, key } = dragged
      clearDrag()
      void moveTask(task, key, day)
    })
    buttons.set(day, cell)
    grid.append(cell)
  }

  grid.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return
    const value = new Date(selected)
    const column = (value.getUTCDay() + 6) % 7
    const offsets: Record<string, number> = {
      ArrowLeft: -1,
      ArrowRight: 1,
      ArrowUp: -7,
      ArrowDown: 7,
      Home: -column,
      End: 6 - column,
    }
    let day: string
    if (event.key === 'PageUp' || event.key === 'PageDown') {
      day = shiftMonth(selected, (event.key === 'PageUp' ? -1 : 1) * (event.shiftKey ? 12 : 1))
    } else if (Object.hasOwn(offsets, event.key)) {
      value.setUTCDate(value.getUTCDate() + offsets[event.key])
      day = value.toISOString().slice(0, 10)
    } else return
    event.preventDefault()
    event.stopPropagation()
    select(day, true)
  })

  select(selected)
  showList(backlog, 'Unscheduled', unscheduled)
  agenda.append(dayList, backlog)
  body.append(grid, agenda)
  const hint = element('p', 'op-cal-hint', 'Drag a task to a day or open it to edit dates.')
  calendar.append(header, hint, body)
  root.replaceChildren(calendar)
  if (focus) {
    const selectedButton = buttons.get(selected)
    const control =
      focus === 'task'
        ? (restoreTaskFocus ?? selectedButton)
        : focus === 'date'
          ? selectedButton
          : nav.querySelector<HTMLElement>(`[data-cal-focus="${focus}"]`)
    control?.focus({ preventScroll: true })
  }
}
