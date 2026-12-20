import type { TaskField, TaskPriority } from '@opal/core/tasks'

export const TASK_CHIP_FIELDS = [
  'priority',
  'due',
  'scheduled',
  'start',
  'recurring',
  'reminder',
  'created',
  'done',
  'cancelled',
] as const satisfies readonly TaskField['key'][]

export type TaskChipKey = (typeof TASK_CHIP_FIELDS)[number]

export function isTaskChipKey(key: TaskField['key']): key is TaskChipKey {
  return TASK_CHIP_FIELDS.some((field) => field === key)
}

const PRIORITY_ICON: Record<TaskPriority, string> = {
  highest: '🔺',
  high: '⏫',
  medium: '🔼',
  low: '🔽',
  lowest: '⏬',
  none: '',
}

const FIELD_ICONS: Record<Exclude<TaskChipKey, 'priority'>, string> = {
  due: '📅',
  scheduled: '⏳',
  start: '🛫',
  recurring: '🔁',
  reminder: '⏰',
  created: '➕',
  done: '✅',
  cancelled: '❌',
}

export function taskChip(doc: Document, key: TaskChipKey, value: string): HTMLSpanElement {
  const emoji = key === 'priority' ? PRIORITY_ICON[value as TaskPriority] : FIELD_ICONS[key]
  const chip = doc.createElement('span')
  chip.className =
    key === 'priority'
      ? `task-chip task-chip-prio task-chip-prio-${value}`
      : `task-chip task-chip-${key}`
  const icon = doc.createElement('span')
  icon.className = 'task-chip-icon'
  icon.textContent = emoji
  chip.append(icon)
  if (key !== 'priority') {
    const label = doc.createElement('span')
    label.className = 'task-chip-label'
    label.textContent = key === 'reminder' ? value.replace('T', ' ') : value
    chip.append(label)
  }
  return chip
}
