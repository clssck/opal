/// <reference lib="dom" />
import {
  isTaskMarker,
  statusToChar,
  type TaskItem,
  type TaskPatch,
  type TaskStatus,
} from '../tasks'

export interface TaskMarker {
  marker: string
  name: string
  status: TaskStatus | 'on-hold' | 'non-task'
  next: string
}

export type TaskView =
  'all' | 'today' | 'overdue' | 'upcoming' | 'unplanned' | 'completed' | 'calendar'
export interface SavedFilter {
  name: string
  query: string
  view: TaskView
}
export interface PlannerSettings {
  statuses: TaskMarker[]
  filters: SavedFilter[]
  globalQuery?: string
}
export interface PlannerHost {
  save(settings: PlannerSettings): void
  edit(task: TaskItem, patch: TaskPatch): Promise<void>
  open(task: TaskItem): void
  notify(message: string): void
  properties?(path: string): Record<string, unknown> | undefined
  link?(target: string, fromPath: string): void
}
export interface PlannerState {
  tasks: readonly TaskItem[] | undefined
  settings: PlannerSettings
  today: string
  error?: string
}
export interface PlannerMount {
  update(state: PlannerState): void
  destroy(): void
}

const defaults: TaskMarker[] = [
  { marker: ' ', name: 'Todo', status: 'todo', next: 'x' },
  { marker: 'x', name: 'Done', status: 'done', next: ' ' },
  { marker: '/', name: 'In progress', status: 'doing', next: 'x' },
  { marker: '-', name: 'Cancelled', status: 'cancelled', next: ' ' },
]
const kinds: TaskMarker['status'][] = ['todo', 'doing', 'done', 'cancelled', 'on-hold', 'non-task']
const views: TaskView[] = [
  'all',
  'today',
  'overdue',
  'upcoming',
  'unplanned',
  'completed',
  'calendar',
]

export function validateStatuses(statuses: readonly TaskMarker[]): void {
  const symbols = new Set<string>()
  for (const row of statuses) {
    if (!row || typeof row.marker !== 'string' || !isTaskMarker(row.marker)) {
      throw new Error('Use one printable checkbox character other than a bracket.')
    }
    if (symbols.has(row.marker)) throw new Error(`The [${row.marker}] marker is already in use.`)
    symbols.add(row.marker)
    if (typeof row.name !== 'string' || !row.name.trim() || !kinds.includes(row.status)) {
      throw new Error(`Choose a name and a type for [${row.marker}].`)
    }
  }
  for (const item of defaults) {
    if (!statuses.some((row) => row.marker === item.marker && row.status === item.status)) {
      throw new Error(`The built-in [${item.marker}] status is required.`)
    }
  }
  for (const row of statuses) {
    if (!symbols.has(row.next)) throw new Error(`Choose an existing next status for ${row.name}.`)
  }
}

export function readPlannerSettings(value: unknown): PlannerSettings {
  const stored = value as Partial<PlannerSettings> | undefined
  let statuses = defaults.map((row) => ({ ...row }))
  if (Array.isArray(stored?.statuses)) {
    try {
      validateStatuses(stored.statuses)
      statuses = stored.statuses.map(({ marker, name, status, next }) => ({
        marker,
        name,
        status,
        next,
      }))
    } catch {
      // A broken transition graph cannot be used to rewrite a source checkbox.
    }
  }
  const filters: SavedFilter[] = []
  if (Array.isArray(stored?.filters)) {
    for (const row of stored.filters) {
      if (
        typeof row?.name !== 'string' ||
        !row.name.trim() ||
        typeof row.query !== 'string' ||
        !views.includes(row.view)
      )
        continue
      filters.push({ name: row.name, query: row.query, view: row.view })
    }
  }
  const globalQuery = typeof stored?.globalQuery === 'string' ? stored.globalQuery.trim() : ''
  return globalQuery ? { statuses, filters, globalQuery } : { statuses, filters }
}

export function localDay(date = new Date()): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function taskDate(task: TaskItem): string | undefined {
  return task.due ?? task.scheduled ?? task.start
}

export function statusFor(task: TaskItem, statuses: readonly TaskMarker[]): TaskMarker {
  const marker = task.marker ?? statusToChar(task.status)
  return (
    statuses.find((row) => row.marker === marker) ??
    (marker === 'X' ? statuses.find((row) => row.marker === 'x') : undefined) ??
    defaults.find((row) => row.marker === marker.toLowerCase()) ?? {
      marker,
      name: 'Unknown',
      status: 'todo',
      next: 'x',
    }
  )
}

export function taskTogglePatch(
  task: TaskItem,
  statuses: readonly TaskMarker[],
): TaskPatch | undefined {
  const status = statusFor(task, statuses)
  // Leave the host's checklist behavior alone for symbols configured as non-tasks.
  if (status.status !== 'non-task') return { marker: status.next }
}

export function withTaskStatuses(
  tasks: readonly TaskItem[],
  statuses: readonly TaskMarker[],
  includeNonTasks = false,
): TaskItem[] {
  const result: TaskItem[] = []
  for (const task of tasks) {
    const kind = statusFor(task, statuses).status
    if (kind === 'non-task' && !includeNonTasks) continue
    // NON_TASK is closed for `done` queries, but not a completion with a done stamp.
    const status = kind === 'on-hold' ? 'todo' : kind === 'non-task' ? 'cancelled' : kind
    result.push(status === task.status ? task : { ...task, status, checked: status === 'done' })
  }
  return result
}

export function taskIsOpen(task: TaskItem): boolean {
  return !task.checked && task.status !== 'cancelled' && task.status !== 'done'
}
