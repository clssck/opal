import { splitFrontmatter } from './frontmatter'
import type { TaskMarker } from './planner/model'
import { nextOccurrence, validateRecurrence } from './recurrence'
import {
  BLOCK_ID,
  patchTaskFields,
  taskDescription,
  taskSyntax,
  taskTags,
  type FieldPatch,
  type TaskPriority,
} from './task-fields'
import { forEachListLine, matchTaskLine, type ListLine } from './task-lines'

export { taskFields, type TaskField, type TaskPriority } from './task-fields'

export type TaskStatus = 'todo' | 'doing' | 'done' | 'cancelled'

export interface TaskMeta {
  /** Description without task metadata. */
  text: string
  due?: string
  done?: string
  scheduled?: string
  start?: string
  created?: string
  cancelled?: string
  recurring?: string
  /** Local date and time in YYYY-MM-DDTHH:mm. */
  reminder?: string
  id?: string
  dependsOn?: string[]
  onCompletion?: 'keep' | 'delete'
  /** An Obsidian block link, including the leading caret. */
  blockLink?: string
  priority: TaskPriority
  tags: string[]
  /** Source-ordered Tasks tags when numeric-only tags are present. */
  queryTags?: string[]
}

export interface TaskItem extends TaskMeta {
  path: string
  /** 0-based source line. */
  line: number
  checked: boolean
  status: TaskStatus
  /** Exact source marker, including uppercase X and custom statuses. */
  marker?: string
  /** Exact source text after the bracket and its single separating space/tab. */
  raw: string
  /** Exact source line without its line terminator. */
  source?: string
  heading?: string
  /** Line of the nearest enclosing task, skipping ordinary list items. */
  parent?: number
  isSubItem?: boolean
  bullets?: { line: number; text: string; depth: number }[]
}

export interface TaskPatch {
  marker?: string
  priority?: TaskPriority
  due?: string
  scheduled?: string
  start?: string
  recurring?: string
  reminder?: string
}

const STATUS_CYCLE: TaskStatus[] = ['todo', 'doing', 'done', 'cancelled']

export function statusFromChar(char: string): TaskStatus {
  return char === 'x' || char === 'X'
    ? 'done'
    : char === '/'
      ? 'doing'
      : char === '-'
        ? 'cancelled'
        : 'todo'
}

export function statusToChar(status: TaskStatus): ' ' | '/' | 'x' | '-' {
  switch (status) {
    case 'doing':
      return '/'
    case 'done':
      return 'x'
    case 'cancelled':
      return '-'
    case 'todo':
      return ' '
  }
}

export interface TaskLine {
  /** 0-based absolute line index in the full file content. */
  line: number
  checked: boolean
  status: TaskStatus
}

export function parseTaskMeta(raw: string): TaskMeta {
  const syntax = taskSyntax(raw)
  const tags = taskTags(syntax.masked)
  const meta: TaskMeta = {
    text: taskDescription(raw, syntax),
    priority: 'none',
    tags,
  }
  if (tags.some((tag) => !/[\p{L}_/-]/u.test(tag))) {
    meta.tags = tags.filter((tag) => /[\p{L}_/-]/u.test(tag))
    meta.queryTags = tags
  }
  if (syntax.block) meta.blockLink = syntax.block.value
  for (const { key, value, invalid } of syntax.fields) {
    if (invalid) continue
    if (key === 'priority') meta.priority = value as TaskPriority
    else if (key === 'dependsOn') meta.dependsOn = value.split(',')
    else if (key === 'onCompletion') meta.onCompletion = value as TaskMeta['onCompletion']
    else meta[key] = value
  }
  return meta
}

function taskItem(
  path: string,
  line: number,
  marker: string,
  source: string,
  raw: string,
): TaskItem {
  const status = statusFromChar(marker)
  return {
    path,
    line,
    checked: status === 'done',
    status,
    marker,
    source,
    raw,
    ...parseTaskMeta(raw),
  }
}

// Parses an already identified task line. Use parseTasks to resolve Markdown
// context (list ancestry, fences, comments and headings).
export function parseTaskLine(path: string, line: number, text: string): TaskItem | undefined {
  const match = matchTaskLine(text)
  if (match) return taskItem(path, line, match.marker, text, text.slice(match.textStart))
}

/** Collect Tasks from the existing metadata list traversal, without a second note scan. */
export function collectTaskLines(path: string, tasks: TaskItem[]) {
  const byLine = new Map<number, TaskItem>()
  return (
    source: string,
    masked: string,
    line: number,
    textStart: number,
    node?: ListLine,
  ): void => {
    if (!node) return
    if (node.line === line && node.marker !== undefined) {
      const task = taskItem(path, line, node.marker, source, source.slice(textStart))
      if (node.section !== undefined) task.heading = node.section
      if (node.parent !== undefined) task.isSubItem = true
      if (node.parentTask !== undefined) task.parent = node.parentTask
      tasks.push(task)
      byLine.set(line, task)
    } else if (node.marker === undefined && node.line === line && node.parentTask !== undefined) {
      const parent = byLine.get(node.parentTask)
      if (parent) {
        const block = BLOCK_ID.exec(masked.slice(textStart))
        ;(parent.bullets ??= []).push({
          line,
          text: source.slice(textStart, block ? textStart + block.index : undefined).trim(),
          depth: node.taskDepth,
        })
      }
    } else if (node.marker !== undefined) {
      const task = byLine.get(node.line)
      if (task && !task.blockLink) {
        const block = BLOCK_ID.exec(masked.slice(textStart))
        if (block) task.blockLink = block[1]
      }
    }
  }
}

export function parseTasks(path: string, content: string): TaskItem[] {
  const { body, lineOffset } = splitFrontmatter(content)
  const out: TaskItem[] = []
  const collect = collectTaskLines(path, out)
  forEachListLine(body, lineOffset, (raw, masked, line, _offset, textStart, node) => {
    collect(raw, masked, line, textStart, node)
  })
  return out
}

// Task lines in document order with absolute source indices.
export function scanTaskLines(content: string): TaskLine[] {
  const { body, lineOffset } = splitFrontmatter(content)
  const out: TaskLine[] = []
  forEachListLine(body, lineOffset, (_raw, _masked, line, _offset, _textStart, node) => {
    if (node?.line !== line || node.marker === undefined) return
    const status = statusFromChar(node.marker)
    out.push({ line, checked: status === 'done', status })
  })
  return out
}

interface TaskSource {
  source: string
  marker: string
  from: number
  to: number
  markerStart: number
  textStart: number
}

function locateTask(content: string, target: number): TaskSource | undefined {
  const { body, lineOffset } = splitFrontmatter(content)
  if (!Number.isInteger(target) || target < lineOffset) return undefined
  const bodyStart = content.length - body.length
  let found: TaskSource | undefined
  forEachListLine(body, lineOffset, (source, _masked, line, offset, textStart, node) => {
    if (line < target) return
    if (line === target && node?.line === line && node.marker !== undefined) {
      const from = bodyStart + offset
      const markerStart = textStart - node.marker.length - (source[textStart - 1] === ']' ? 1 : 2)
      found = {
        source,
        marker: node.marker,
        from,
        to: from + source.length,
        markerStart,
        textStart,
      }
    }
    return false
  })
  return found
}

function replaceMarker(content: string, found: TaskSource, marker: string): string {
  if (marker === found.marker) return content
  const from = found.from + found.markerStart
  return content.slice(0, from) + marker + content.slice(from + found.marker.length)
}

type TaskIdentity = Pick<TaskItem, 'line' | 'raw' | 'marker' | 'status' | 'source'>

function matchingTask(content: string, task: TaskIdentity): TaskSource {
  const found = locateTask(content, task.line)
  if (
    !found ||
    found.marker !== (task.marker ?? statusToChar(task.status)) ||
    found.source.slice(found.textStart) !== task.raw ||
    (task.source !== undefined && task.source !== found.source)
  ) {
    throw new Error('The task changed. Refresh the query before editing it.')
  }
  return found
}

/** Dataview toggles the marker only, even when the task has a recurrence rule. */
export function setTaskChecked(content: string, task: TaskIdentity, checked: boolean): string {
  return replaceMarker(content, matchingTask(content, task), checked ? 'x' : ' ')
}

export function toggleTaskLine(content: string, line: number): string | null {
  const found = locateTask(content, line)
  return found
    ? replaceMarker(content, found, statusFromChar(found.marker) === 'done' ? ' ' : 'x')
    : null
}

function markerStatus(marker: string, statuses: readonly TaskMarker[]): TaskMarker['status'] {
  return (
    (
      statuses.find((row) => row.marker === marker) ??
      (marker === 'X' ? statuses.find((row) => row.marker === 'x') : undefined)
    )?.status ?? statusFromChar(marker)
  )
}

function recurrenceMarker(done: string, statuses: readonly TaskMarker[]): string {
  const next = new Map(statuses.map((row) => [row.marker, row.next]))
  let marker = next.get(done) ?? (done === 'X' ? next.get('x') : undefined) ?? ' '
  const immediate = markerStatus(marker, statuses)
  if (immediate === 'todo' || immediate === 'doing') return marker
  const seen = new Set([done])
  let doing: string | undefined
  while (!seen.has(marker)) {
    seen.add(marker)
    const kind = markerStatus(marker, statuses)
    if (kind === 'todo') return marker
    if (kind === 'doing') doing ??= marker
    marker = next.get(marker) ?? ' '
  }
  return doing ?? ' '
}

export function isTaskDay(value: string): boolean {
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

function assertDay(value: string): void {
  if (!isTaskDay(value)) throw new Error(`Invalid task date: ${value}`)
}

function validatedFields(patch: TaskPatch): FieldPatch {
  const { due, start, scheduled, reminder, priority } = patch
  for (const day of [due, start, scheduled]) if (day) assertDay(day)
  if (reminder) {
    if (!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(reminder)) {
      throw new Error(`Invalid task reminder: ${reminder}`)
    }
    assertDay(reminder.slice(0, 10))
  }
  if (
    priority !== undefined &&
    !['highest', 'high', 'medium', 'low', 'lowest', 'none'].includes(priority)
  ) {
    throw new Error(`Invalid task priority: ${priority}`)
  }
  const recurring = patch.recurring?.trim()
  if (recurring) {
    if (/[\r\n]/.test(recurring)) throw new Error('A recurrence rule must fit on one line.')
    validateRecurrence(recurring)
  }
  return { priority, start, scheduled, due, recurring, reminder }
}

export function isTaskMarker(marker: string): boolean {
  return /^(?: |[^\p{C}\s[\]])$/u.test(marker)
}

function editSource(
  content: string,
  found: TaskSource,
  patch: TaskPatch,
  today: string,
  statuses: readonly TaskMarker[],
): string {
  const { source, marker: current, markerStart, textStart, from, to } = found
  let raw = patchTaskFields(source.slice(textStart), validatedFields(patch))
  const marker = patch.marker ?? current
  if (patch.marker !== undefined && !isTaskMarker(marker)) {
    throw new Error('Use one printable checkbox character other than a bracket.')
  }
  const prefix = source.slice(0, markerStart)
  const suffix = source.slice(markerStart + current.length, textStart)
  const line = (symbol: string, text: string) =>
    prefix + symbol + suffix + (text && suffix === ']' ? ' ' : '') + text
  const before = content.slice(0, from)
  const after = content.slice(to)
  if (patch.marker === undefined) return before + line(marker, raw) + after
  const kind = markerStatus(marker, statuses)
  const previous = markerStatus(current, statuses)
  if (kind === 'non-task' || previous === 'non-task') return before + line(marker, raw) + after
  const stamped = parseTaskMeta(raw)
  const done = kind === 'done'
  const cancelled = kind === 'cancelled'
  if (done || cancelled) assertDay(today)
  const completed = done && previous !== 'done'
  const next =
    completed && stamped.recurring
      ? nextOccurrence(
          { path: '', line: 0, raw, marker, checked: true, status: 'done', ...stamped },
          today,
        )
      : null
  const remove = completed && stamped.onCompletion === 'delete'
  const newLine = after.startsWith('\r\n') || (!after && before.endsWith('\r\n')) ? '\r\n' : '\n'
  let occurrence = ''
  if (next) {
    const nextRaw = patchTaskFields(
      raw,
      {
        ...next,
        id: '',
        dependsOn: '',
        done: '',
        cancelled: '',
        created: stamped.created ? today : undefined,
      },
      !remove,
    )
    occurrence = line(recurrenceMarker(marker, statuses), nextRaw)
  }
  if (remove) return before + (next ? occurrence + after : after.slice(newLine.length))
  raw = patchTaskFields(raw, {
    done: done ? (completed || stamped.done === undefined ? today : undefined) : '',
    cancelled: cancelled
      ? previous !== 'cancelled' || stamped.cancelled === undefined
        ? today
        : undefined
      : '',
  })
  return before + (next ? occurrence + newLine : '') + line(marker, raw) + after
}

export function editTask(
  content: string,
  task: TaskItem,
  patch: TaskPatch,
  today: string,
  statuses: readonly TaskMarker[] = [],
): string {
  return editSource(content, matchingTask(content, task), patch, today, statuses)
}

export function toggleTaskDone(content: string, line: number, today: string): string | null {
  const found = locateTask(content, line)
  return found
    ? editSource(
        content,
        found,
        { marker: statusFromChar(found.marker) === 'done' ? ' ' : 'x' },
        today,
        [],
      )
    : null
}

export function setTaskStatusLine(
  content: string,
  line: number,
  status: TaskStatus,
  today: string,
): string | null {
  const found = locateTask(content, line)
  return found ? editSource(content, found, { marker: statusToChar(status) }, today, []) : null
}

export function cycleTaskLine(content: string, line: number, today: string): string | null {
  const found = locateTask(content, line)
  if (!found) return null
  const current = statusFromChar(found.marker)
  const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(current) + 1) % STATUS_CYCLE.length]
  return editSource(content, found, { marker: statusToChar(next) }, today, [])
}

let relativeTime: Intl.RelativeTimeFormat | undefined

/** Both dates are local calendar days. Compare in UTC so DST cannot skew the difference. */
export function relativeDue(due: string, today: string): string {
  if (!isTaskDay(due)) return 'invalid date'
  const [ay, am, ad] = due.split('-').map(Number)
  const [by, bm, bd] = today.split('-').map(Number)
  const days = Math.round((Date.UTC(ay, am - 1, ad) - Date.UTC(by, bm - 1, bd)) / 86_400_000)
  const format = (relativeTime ??= new Intl.RelativeTimeFormat('en-US', { numeric: 'auto' }))
  if (Math.abs(days) < 31) return format.format(days, 'day')
  const months = Math.round(days / 30)
  if (Math.abs(months) < 12) return format.format(months, 'month')
  return format.format(Math.round(days / 365), 'year')
}

export function taskBreadcrumb(path: string): string {
  const parts = path.split('/')
  const note = parts[parts.length - 1].replace(/\.md$/i, '')
  return parts.length > 1 ? `${parts[parts.length - 2]} › ${note}` : note
}

export interface FocusGroups {
  overdue: TaskItem[]
  today: TaskItem[]
  upcoming: TaskItem[]
  unplanned: TaskItem[]
}

export function focusGroups(items: readonly TaskItem[], today: string): FocusGroups {
  const groups: FocusGroups = { overdue: [], today: [], upcoming: [], unplanned: [] }
  const date = (task: TaskItem) => task.due ?? task.scheduled ?? task.start
  for (const task of items) {
    if (task.checked || task.status === 'cancelled' || task.status === 'done') continue
    const when = date(task)
    if (!when || !isTaskDay(when)) groups.unplanned.push(task)
    else if (when < today) groups.overdue.push(task)
    else if (when === today) groups.today.push(task)
    else groups.upcoming.push(task)
  }
  const byDate = (a: TaskItem, b: TaskItem) => (date(a) ?? '').localeCompare(date(b) ?? '')
  groups.overdue.sort(byDate)
  groups.today.sort(byDate)
  groups.upcoming.sort(byDate)
  return groups
}
