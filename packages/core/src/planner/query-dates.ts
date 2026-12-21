import { en } from 'chrono-node'
import { DateTime } from 'luxon'
import type { TaskItem } from '../tasks'

export const dateFields = [
  'due',
  'done',
  'scheduled',
  'start',
  'created',
  'cancelled',
  'happens',
  'reminder',
] as const
export type DateField = (typeof dateFields)[number]
const happensFields = ['start', 'scheduled', 'due'] as const
const weekday = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const months = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
]
const isoDay = /^\d{4}-\d{2}-\d{2}$/
const millisecondsPerDay = 86_400_000
const priorityUrgency: Record<TaskItem['priority'], number> = {
  highest: 9,
  high: 6,
  medium: 3.9,
  none: 1.95,
  low: 0,
  lowest: -1.8,
}

// Sorting and grouping revalidate the same few day strings for every comparison.
const dayNumbers = new Map<string, number>()
const DAY_NUMBER_LIMIT = 4096

function parseDay(text: string): number {
  if (!isoDay.test(text)) return NaN
  const value = Date.parse(text)
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === text
    ? value / millisecondsPerDay
    : NaN
}

/** Work in whole civil days; daylight saving never affects range bounds or urgency. */
function dayNumber(text: string | undefined): number {
  if (text?.length !== 10) return NaN
  let value = dayNumbers.get(text)
  if (value === undefined) {
    value = parseDay(text)
    if (dayNumbers.size >= DAY_NUMBER_LIMIT) dayNumbers.clear()
    dayNumbers.set(text, value)
  }
  return value
}

export function isDay(text: string | undefined): text is string {
  return Number.isFinite(dayNumber(text))
}

export function dateValue(task: TaskItem, field: DateField): string | undefined {
  if (field === 'reminder') return task.reminder?.slice(0, 10)
  if (field !== 'happens') return task[field]
  let first: string | undefined
  for (const key of happensFields) {
    const value = task[key]
    if (isDay(value) && (!first || value < first)) first = value
  }
  return first
}

export function compareDate(a: string | undefined, b: string | undefined): number {
  if (a === b) return 0
  if (!a) return 1
  if (!b) return -1
  if (!isDay(a)) return isDay(b) ? -1 : 0
  if (!isDay(b)) return 1
  return a < b ? -1 : 1
}

export function dateHeading(value: string | undefined, field: DateField): string {
  if (!value) return `No ${field} date`
  if (!isDay(value)) return `Invalid ${field} date`
  return `${value} ${weekday[new Date(value).getUTCDay()]}`
}

export function urgency(task: TaskItem, today: string): number {
  const due = dayNumber(task.due)
  const now = dayNumber(today)
  const distance = Math.min(14, Math.max(-7, due - now))
  return (
    priorityUrgency[task.priority] +
    (Number.isFinite(distance) ? 8.8 - distance * (3.2 / 7) : 0) +
    (dayNumber(task.scheduled) <= now ? 5 : 0) -
    (dayNumber(task.start) > now ? 3 : 0)
  )
}

function range(start: DateTime, end: DateTime): [string, string] | undefined {
  if (start.year < 0 || start.year > 9999 || end.year < 0 || end.year > 9999) return undefined
  const a = start.toISODate()
  const b = end.toISODate()
  return a && b ? [a, b] : undefined
}

function parseRange(input: string, today: string): [string, string] | undefined {
  if (input.length > 256) return undefined
  const relative = /^(last|this|next)\s+(week|month|quarter|year)$/i.exec(input)
  if (relative) {
    const current = DateTime.fromISO(today, { zone: 'utc' })
    const unit = relative[2].toLowerCase() as 'week' | 'month' | 'quarter' | 'year'
    const offset = relative[1].toLowerCase()
    const period = current.plus({ [unit]: offset === 'last' ? -1 : offset === 'next' ? 1 : 0 })
    return range(period.startOf(unit), period.endOf(unit))
  }
  const numbered = /^(\d{4})(?:-(?:W(\d{2})|(\d{2})|Q(\d)))?$/i.exec(input)
  if (numbered) {
    const [, y, w, m, q] = numbered
    const year = Number(y)
    if (w) {
      const week = DateTime.fromObject(
        { weekYear: year, weekNumber: Number(w), weekday: 1 },
        { zone: 'utc' },
      )
      return range(week, week.endOf('week'))
    }
    if (q && (Number(q) < 1 || Number(q) > 4)) return undefined
    const period = DateTime.fromObject(
      { year, month: q ? Number(q) * 3 - 2 : m ? Number(m) : 1, day: 1 },
      { zone: 'utc' },
    )
    return range(period, period.endOf(q ? 'quarter' : m ? 'month' : 'year'))
  }
  const iso = /^(\d{4}-\d{2}-\d{2})(?:\s+(?:(?:to|through|-)\s+)?(\d{4}-\d{2}-\d{2}))?$/i.exec(
    input,
  )
  if (iso) {
    const [, a, b] = iso
    if (!isDay(a)) return isDay(b) ? [b, b] : undefined
    if (!isDay(b)) return [a, a]
    return a <= b ? [a, b] : [b, a]
  }
  if (/^(now|today)$/i.test(input)) return [today, today]
  const month = months.indexOf(input.toLowerCase())
  if (month >= 0) {
    const value = DateTime.fromObject(
      { year: Number(today.slice(0, 4)), month: month + 1, day: 1 },
      { zone: 'utc' },
    )
    return range(value, value)
  }
  // Chrono's date interpretation is relative to the same *local* date as the planner.
  // Use components rather than converting any embedded time zone to a different day.
  const reference = new Date(`${today}T12:00:00`)
  const results = en.parse(input, reference)
  if (!results.length || results.length > 2 || results[0].index !== 0) return undefined
  const last = results[results.length - 1]
  if (last.index + last.text.length !== input.length) return undefined
  if (
    results.length === 2 &&
    !/^\s*(?:to|through|and|-)?\s*$/i.test(input.slice(results[0].text.length, last.index))
  )
    return undefined
  const asDay = (components: typeof last.start) =>
    DateTime.fromObject(
      {
        year: components.get('year')!,
        month: components.get('month')!,
        day: components.get('day')!,
      },
      { zone: 'utc' },
    )
  const a = asDay(results[0].start)
  const b = asDay(last.end ?? last.start)
  return a <= b ? range(a, b) : range(b, a)
}

export function dateFilter(field: DateField, expression: string, today: string) {
  const [, operator, input] =
    /^(?:(on or before|on or after|in or before|in or after|before|after|on|in)\s+)?(.+)$/i.exec(
      expression,
    )!
  const op = operator?.toLowerCase()
  // `in` can be a range operator or the start of a natural date ("in two weeks").
  const bounds =
    parseRange(input, today) ?? (op === 'in' ? parseRange(expression, today) : undefined)
  if (!bounds) throw new Error(`Invalid date or date range: ${input}`)
  const [first, last] = bounds
  const includes = (value: string | undefined) => {
    if (!isDay(value)) return false
    if (op === 'before') return value < first
    if (op === 'after') return value > last
    if (op === 'on or before' || op === 'in or before') return value <= last
    if (op === 'on or after' || op === 'in or after') return value >= first
    return value >= first && value <= last
  }
  return {
    matches: (task: TaskItem) =>
      field === 'happens'
        ? happensFields.some((key) => includes(task[key]))
        : (field === 'start' && task.start === undefined) || includes(dateValue(task, field)),
    description: `${field} ${op ?? (first === last ? 'on' : 'in')} ${first}${first === last ? '' : ` through ${last}`}${field === 'start' ? ' OR no start date' : ''}`,
  }
}

export function hasDate(task: TaskItem, field: DateField): boolean {
  return field === 'happens'
    ? happensFields.some((key) => task[key] !== undefined)
    : dateValue(task, field) !== undefined
}
