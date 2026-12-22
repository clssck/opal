import { DateTime } from 'luxon'
import { type Options, RRule } from 'rrule'
import type { TaskItem } from './tasks'

type Occurrence = Pick<TaskItem, 'due' | 'scheduled' | 'start' | 'reminder'>
type RuleOptions = Partial<Options> & Pick<Options, 'freq'>

const DAY_MS = 86_400_000
// Years, months, weeks, and days per Gregorian cycle (in rrule frequency order).
const CYCLE_PERIODS = [400, 4800, 20871, 146097]
const CHECK_DATE = new Date('2000-01-01T00:00:00Z')
const WEEKDAY_PREFIX =
  /^every (\d+ )?(?=(?:mo(?:n(?:day)?)?|tu(?:e(?:s(?:day)?)?)?|we(?:d(?:n(?:esday)?)?)?|th(?:u(?:r(?:sday)?)?)?|fr(?:i(?:day)?)?|sa(?:t(?:urday)?)?|su(?:n(?:day)?)?)\b)/

// Treat the local calendar fields as floating dates in UTC, never as instants in
// the machine's time zone. Crossing DST must not change a task's reminder time.
function calendarDate(value: string): Date {
  const date = new Date(`${value}T00:00:00Z`)
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new Error(`Invalid task date: ${value}`)
  }
  return date
}

function invalid(): never {
  throw new Error(
    'Invalid recurrence. Use a rule such as “every week on Monday” or “every month on the last”.',
  )
}

function numbers(value: number | number[] | null | undefined): number[] {
  return value == null ? [] : Array.isArray(value) ? value : [value]
}

function parse(rule: string) {
  if (rule.length > 512 || /[\r\n]/.test(rule)) invalid()
  let text = rule.trim().toLowerCase().replace(/\s+/g, ' ')
  const whenDone = text.endsWith(' when done')
  if (whenDone) text = text.slice(0, -' when done'.length)

  // Parse the limit separately: rrule uses host-dependent Date.parse and can
  // shift its date when converting back to text. The limit is a calendar day.
  const limit = / (?:un)?til (.+)$/.exec(text)
  let until: Date | undefined
  if (limit) {
    const value = limit[1]
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      until = calendarDate(value)
    } else {
      const date = DateTime.fromFormat(value, 'MMMM d, yyyy', { locale: 'en', zone: 'utc' })
      if (!date.isValid) invalid()
      until = date.toJSDate()
    }
    text = text.slice(0, limit.index)
  }

  // parseText silently accepts prefixes. Require it to consume a final marker;
  // actual counts aren't meaningful because Tasks stores no occurrence counter.
  if (
    !text.startsWith('every ') ||
    /^every (?:0\d*|[-+]\d+)\b/.test(text) ||
    /\b(?:for|until|til|hours?|minutes?)\b|\d{8}|(?:\b(?:on|in|the|and|or)|,)$/.test(text)
  )
    invalid()
  // Expand a leading weekday to use rrule's ordinary list grammar. Its separate
  // shorthand parser drops the token after a month day (“Friday the 13th”).
  text = text
    .replace(WEEKDAY_PREFIX, 'every $1week on ')
    .replace(/(, *|\b(?:and|or|on|in) )the /g, '$1')

  let options: Partial<Options>
  try {
    options = RRule.parseText(`${text} for 1 time`)
  } catch {
    invalid()
  }
  if (options?.count !== 1 || options.freq == null || options.freq > RRule.DAILY) invalid()
  delete options.count
  const { freq, interval = 1 } = options
  if (!Number.isSafeInteger(interval) || interval < 1 || interval > CYCLE_PERIODS[freq] * 25)
    invalid()
  if (numbers(options.byhour).some((hour) => hour > 23)) invalid()
  if (numbers(options.byweekno).some((week) => week > 53)) invalid()
  if (numbers(options.bymonthday).some((day) => Math.abs(day) > 31)) invalid()
  const maxOrdinal = freq === RRule.YEARLY && !options.bymonth ? 53 : 5
  if (
    Array.isArray(options.byweekday) &&
    options.byweekday.some(
      (day) => typeof day === 'object' && day.n && Math.abs(day.n) > maxOrdinal,
    )
  )
    invalid()
  return { options: { ...options, freq }, whenDone, until }
}

function validateSelectors(options: RuleOptions): void {
  if (options.bymonthday || options.byweekday || options.byweekno) {
    // With no reference date, try all interval phases by checking interval 1.
    // A real task's reference date may still make its own phase impossible.
    nextDate(CHECK_DATE, { ...options, interval: 1 })
  }
}

export function validateRecurrence(rule: string): void {
  validateSelectors(parse(rule).options)
}

/** Tasks queries compare the standardized English form, not the original shorthand. */
export function recurrenceText(rule: string): string | undefined {
  try {
    const { options, whenDone, until } = parse(rule)
    validateSelectors(options)
    const text = new RRule(until ? { ...options, until } : options, true).toText()
    return whenDone ? `${text} when done` : text
  } catch {
    return undefined
  }
}

function gcd(a: number, b: number): number {
  while (b) {
    const remainder = a % b
    a = b
    b = remainder
  }
  return a
}

function nextDate(base: Date, options: RuleOptions): Date | null {
  const { freq, interval = 1 } = options
  // An implicit day clips to the end of the month. Explicit days instead skip
  // invalid occurrences (Jan 31 → Mar 31 for “every month on the 31st”).
  if (
    (freq === RRule.MONTHLY || freq === RRule.YEARLY) &&
    !options.byweekday &&
    !options.bymonthday &&
    !options.byweekno &&
    !options.bymonth
  ) {
    const date = DateTime.fromJSDate(base, { zone: 'utc' })
    return date.plus(freq === RRule.MONTHLY ? { months: interval } : { years: interval }).toJSDate()
  }

  // rrule checks `until` only when a candidate matches. For contradictory
  // selectors it otherwise scans to 9999. Move the search by whole Gregorian
  // cycles, preserving enough cycles for the interval's phase to repeat too.
  const cycleYears = (400 * interval) / gcd(CYCLE_PERIODS[freq], interval)
  const shift = Math.max(0, Math.floor((9999 - base.getUTCFullYear() - cycleYears) / 400) * 400)
  const dtstart = new Date(base)
  dtstart.setUTCFullYear(dtstart.getUTCFullYear() + shift)
  const rule = new RRule({ ...options, dtstart }, true)
  // The task has a date, not a time. Even an explicit “at 9” must advance
  // beyond the day being completed rather than reproducing that same date.
  const next = rule.after(new Date(dtstart.getTime() + DAY_MS - 1))
  if (!next) {
    if (base.getUTCFullYear() + cycleYears <= 9999) invalid()
    return null
  }
  next.setUTCFullYear(next.getUTCFullYear() - shift)
  next.setUTCHours(0, 0, 0, 0)
  return next
}

export function nextOccurrence(task: TaskItem, today: string): Occurrence | null {
  if (!task.recurring) return null
  const { options, whenDone, until } = parse(task.recurring)
  if (
    task.reminder != null &&
    !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/.test(task.reminder)
  ) {
    throw new Error(`Invalid task reminder: ${task.reminder}`)
  }
  const reminderDay = task.reminder?.slice(0, 10)
  const reference = task.due ?? task.scheduled ?? task.start ?? reminderDay ?? today
  const original = calendarDate(reference)
  const base = whenDone ? calendarDate(today) : original
  if (until && base >= until) return null
  const next = nextDate(base, options)
  if (
    !next ||
    !Number.isFinite(next.getTime()) ||
    next.getUTCFullYear() > 9999 ||
    (until && next > until)
  ) {
    return null
  }

  // Shift every field from the original reference, even for an early or late
  // completion. An undated recurrence stays undated; don't invent a due date.
  const nextDay = next.toISOString().slice(0, 10)
  const delta = next.getTime() - original.getTime()
  function shift(value: string): string {
    if (value === reference) return nextDay
    const date = new Date(calendarDate(value).getTime() + delta)
    if (date.getUTCFullYear() < 0 || date.getUTCFullYear() > 9999) {
      throw new Error('Recurring task date is out of range.')
    }
    return date.toISOString().slice(0, 10)
  }
  const result: Occurrence = {}
  for (const field of ['due', 'scheduled', 'start'] as const) {
    const date = task[field]
    if (date != null) result[field] = shift(date)
  }
  if (task.reminder && reminderDay) result.reminder = shift(reminderDay) + task.reminder.slice(10)
  return result
}
