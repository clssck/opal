/// <reference lib="dom" />

import { validateRecurrence } from '../recurrence'
import { statusToChar, type TaskItem, type TaskPatch, type TaskPriority } from '../tasks'
import { controls, plannerDialog } from './dashboard-ui'
import { statusFor, type PlannerHost, type PlannerState, type TaskMarker } from './model'

export const priorityLabels: Record<TaskPriority, string> = {
  highest: '🔺 Highest',
  high: '⏫ High',
  medium: '🔼 Medium',
  none: 'None',
  low: '🔽 Low',
  lowest: '⏬ Lowest',
}

export function taskMarker(task: TaskItem): string {
  return task.marker ?? statusToChar(task.status)
}

export function markerLabel(marker: string): string {
  return `[${marker}]`
}

export function statusLabel(status: Pick<TaskMarker, 'marker' | 'name'>): string {
  return `${markerLabel(status.marker)} ${status.name}`
}

export function openTaskEditor(
  root: HTMLElement,
  task: TaskItem,
  state: PlannerState,
  host: PlannerHost,
): void {
  const { element, field, button, input, select, option } = controls(root)
  const { body, footer, show, close } = plannerDialog(root, 'Edit task', 'Save changes')
  const { statuses } = state.settings
  const marker = taskMarker(task)
  const markerInput = select('marker', {}, marker)
  if (!statuses.some((status) => status.marker === marker)) {
    markerInput.append(option(marker, `${markerLabel(marker)} ${statusFor(task, statuses).name}`))
  }
  for (const status of statuses) markerInput.append(option(status.marker, statusLabel(status)))
  markerInput.value = marker
  const priorityInput = select('priority', priorityLabels, task.priority)
  const dateFields = [
    ['due', 'Due date'],
    ['scheduled', 'Scheduled date'],
    ['start', 'Start date'],
    ['reminder', 'Reminder'],
  ] as const
  const summary = element('div', 'op-editor-summary')
  const title = element('div', 'op-task-title', task.text || 'Untitled task')
  title.dir = 'auto'
  const source = element('div', 'op-muted', `${task.path}:${task.line + 1}`)
  source.dir = 'auto'
  summary.append(title, source)
  const grid = element('div', 'op-editor-grid')
  grid.append(field('Status', markerInput), field('Priority', priorityInput))
  const dates = dateFields.map(([key, label]) => {
    const control = input(key, task[key], key === 'reminder' ? 'datetime-local' : 'date')
    const clear = button(
      'Clear',
      () => {
        control.value = ''
        control.focus()
        clear.disabled = true
      },
      'op-clear-date',
    )
    clear.setAttribute('aria-label', `Clear ${label.toLowerCase()}`)
    clear.disabled = !control.value
    control.addEventListener('input', () => {
      clear.disabled = !control.value
    })
    const group = element('div', 'op-date-field')
    group.append(field(label, control), clear)
    grid.append(group)
    return { key, control, initial: control.value }
  })
  const recurrence = input('recurring', task.recurring)
  recurrence.placeholder = 'e.g. every week on Monday'
  recurrence.spellcheck = false
  body.append(summary, grid, field('Recurrence', recurrence))
  footer.prepend(
    button(
      'Open note',
      () => {
        close()
        host.open(task)
      },
      'op-source-action',
    ),
  )

  show(() => {
    const patch: TaskPatch = {}
    if (markerInput.value !== marker) patch.marker = markerInput.value
    if (priorityInput.value !== task.priority) patch.priority = priorityInput.value as TaskPriority
    for (const { key, control, initial } of dates) {
      if (control.value !== initial) patch[key] = control.value
    }
    if (recurrence.value !== (task.recurring ?? '')) {
      const rule = recurrence.value.trim()
      if (rule) validateRecurrence(rule)
      patch.recurring = rule
    }
    if (Object.keys(patch).length) return host.edit(task, patch)
  })
}
