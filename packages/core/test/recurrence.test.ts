import { describe, expect, it } from 'bun:test'
import { nextOccurrence, recurrenceText, validateRecurrence } from '../src/recurrence'
import type { TaskItem } from '../src/tasks'

function task(recurring: string, fields: Partial<TaskItem> = {}): TaskItem {
  return {
    path: 'Tasks.md',
    line: 0,
    checked: false,
    status: 'todo',
    priority: 'none',
    raw: 'Repeat',
    text: 'Repeat',
    tags: [],
    recurring,
    ...fields,
  }
}

describe('Tasks recurrence syntax', () => {
  it.each([
    ['every 3 days', '2024-02-27', '2024-03-01'],
    ['every weekday', '2024-03-08', '2024-03-11'],
    ['every Sunday', '2021-04-25', '2021-05-02'],
    ['  EVERY  tue OR  FRI  ', '2024-01-02', '2024-01-05'],
    ['every week on Tuesday, Friday', '2024-01-02', '2024-01-05'],
    ['every 3 weeks on Friday', '2024-01-05', '2024-01-26'],
    ['every 3 weeks on Friday', '2028-01-30', '2028-02-18'],
    ['every 2 weeks', '2021-10-30', '2021-11-13'],
    ['every 2 months', '2024-01-31', '2024-03-31'],
    ['every month on the first', '2024-01-31', '2024-02-01'],
    ['every month on the last', '2024-01-31', '2024-02-29'],
    ['every month on the last Friday', '2023-01-27', '2023-02-24'],
    ['every month on the 2nd last Friday', '2023-01-20', '2023-02-17'],
    ['every 6 months on the 2nd Wednesday', '2024-01-10', '2024-07-10'],
    ['every January on the 15th', '2024-01-15', '2025-01-15'],
    ['every February on the last', '2023-02-28', '2024-02-29'],
    ['every April and December on the 1st and 24th', '2024-04-24', '2024-12-01'],
    ['every year in week 53 on Thursday', '2020-12-31', '2026-12-31'],
    ['every Friday the 13th', '2025-06-13', '2026-02-13'],
    ['every day at 9', '2024-04-01', '2024-04-02'],
  ])('advances %s from %s to %s', (rule, due, next) => {
    validateRecurrence(rule)
    expect(nextOccurrence(task(rule, { due }), '2024-05-01')).toEqual({ due: next })
  })

  it('standardizes recurrence shorthand for queries, retaining the completion suffix', () => {
    expect(recurrenceText('  EVERY  sun WHEN  DONE ')).toBe('every week on Sunday when done')
    expect(recurrenceText('every week on Monday typo')).toBeUndefined()
    expect(recurrenceText('every February on the 30th')).toBeUndefined()
  })

  it.each([
    '',
    'day',
    'every weekish',
    'every week on Friday and',
    'every month on',
    'every week on Tuesday something',
    'every week when done when done',
    'every second',
    'every 0 days',
    'every 00 weeks',
    'every 0 weeks',
    'every -2 weeks',
    'every 1000000000000 days',
    `every ${'1'.repeat(600)} months`,
    'every 2 hours on Monday',
    'every day at 25',
    'every month on the 32nd',
    'every year in week 54',
    'every February on the 30th',
    'every year in February on week 40',
    'every week for 5 times',
    'every week until 2024-02-30',
  ])('rejects invalid or unsupported rule %s', (rule) => {
    expect(() => validateRecurrence(rule)).toThrow()
  })

  it('rejects an impossible interval phase without treating valid leap-day rules as invalid', () => {
    const rule = 'every 4 years in February on the 29th'
    expect(nextOccurrence(task(rule, { due: '2024-02-29' }), '2024-01-01')).toEqual({
      due: '2028-02-29',
    })
    expect(() => nextOccurrence(task(rule, { due: '2023-02-28' }), '2024-01-01')).toThrow(
      'Invalid recurrence',
    )
  })
})

describe('Recurrence calendar dates', () => {
  it('clips implicit monthly and yearly dates, but skips explicit nonexistent dates', () => {
    const due = '2024-01-31'
    expect(nextOccurrence(task('every month', { due }), due)).toEqual({ due: '2024-02-29' })
    expect(nextOccurrence(task('every 3 months', { due }), due)).toEqual({ due: '2024-04-30' })
    expect(nextOccurrence(task('every month on the 31st', { due }), due)).toEqual({
      due: '2024-03-31',
    })
    expect(nextOccurrence(task('every year', { due: '2024-02-29' }), due)).toEqual({
      due: '2025-02-28',
    })
    expect(nextOccurrence(task('every February on the 29th', { due: '2096-02-29' }), due)).toEqual({
      due: '2104-02-29',
    })
  })

  it('uses due, then scheduled, then start as the recurrence anchor and preserves offsets', () => {
    const rule = 'every Sunday'
    const dates = { due: '2024-03-08', scheduled: '2024-03-06', start: '2024-03-01' }
    expect(nextOccurrence(task(rule, dates), '2024-03-01')).toEqual({
      due: '2024-03-10',
      scheduled: '2024-03-08',
      start: '2024-03-03',
    })
    expect(
      nextOccurrence(task(rule, { scheduled: dates.scheduled, start: dates.start }), '2024-03-01'),
    ).toEqual({
      scheduled: '2024-03-10',
      start: '2024-03-05',
    })
    expect(nextOccurrence(task(rule, { start: dates.start }), '2024-03-01')).toEqual({
      start: '2024-03-03',
    })
  })

  it('anchors to completion only for when done, with early and late completions', () => {
    const dates = { due: '2024-08-20', scheduled: '2024-08-18' }
    const rule = 'every week when done'
    expect(nextOccurrence(task(rule, dates), '2024-08-01')).toEqual({
      due: '2024-08-08',
      scheduled: '2024-08-06',
    })
    expect(nextOccurrence(task(rule, dates), '2024-09-20')).toEqual({
      due: '2024-09-27',
      scheduled: '2024-09-25',
    })
    expect(nextOccurrence(task('every week', dates), '2024-09-20')).toEqual({
      due: '2024-08-27',
      scheduled: '2024-08-25',
    })
    expect(nextOccurrence(task('every month when done', dates), '2024-01-31')).toEqual({
      due: '2024-02-29',
      scheduled: '2024-02-27',
    })
  })

  it('preserves local reminder times through daylight-saving changes', () => {
    expect(
      nextOccurrence(
        task('every Monday', {
          due: '2024-03-09',
          reminder: '2024-03-08T02:30',
        }),
        '2024-03-09',
      ),
    ).toEqual({ due: '2024-03-11', reminder: '2024-03-10T02:30' })
    expect(
      nextOccurrence(
        task('every week when done', {
          scheduled: '2024-10-20',
          reminder: '2024-10-21T01:15',
        }),
        '2024-10-26',
      ),
    ).toEqual({ scheduled: '2024-11-02', reminder: '2024-11-03T01:15' })
  })

  it('does not invent dates for tasks without plan dates', () => {
    expect(nextOccurrence(task('every day'), '2024-03-01')).toEqual({})
    expect(nextOccurrence(task('every day when done'), '2024-03-01')).toEqual({})
    expect(
      nextOccurrence(task('every week', { reminder: '2024-03-01T22:15' }), '2024-03-04'),
    ).toEqual({
      reminder: '2024-03-08T22:15',
    })
  })

  it('returns no next task after the inclusive end date or the last representable day', () => {
    const rule = 'every 2 days until 2024-02-28'
    expect(nextOccurrence(task(rule, { due: '2024-02-26' }), '2024-02-26')).toEqual({
      due: '2024-02-28',
    })
    expect(nextOccurrence(task(rule, { due: '2024-02-27' }), '2024-02-27')).toBeNull()
    expect(nextOccurrence(task(rule, { due: '2024-02-28' }), '2024-02-28')).toBeNull()
    expect(
      nextOccurrence(task('every day until February 29, 2024 when done'), '2024-02-29'),
    ).toBeNull()
    expect(nextOccurrence(task('every day', { due: '9999-12-31' }), '9999-12-31')).toBeNull()
  })

  it('rejects invalid dates rather than normalizing them or using a lower-priority date', () => {
    expect(() =>
      nextOccurrence(
        task('every day', {
          due: '2023-02-29',
          scheduled: '2023-02-28',
        }),
        '2023-02-28',
      ),
    ).toThrow('Invalid task date')
    expect(() =>
      nextOccurrence(task('every day', { reminder: '2024-02-30T09:30' }), '2024-02-28'),
    ).toThrow('Invalid task date')
    expect(() =>
      nextOccurrence(task('every day', { reminder: '2024-02-28T24:00' }), '2024-02-28'),
    ).toThrow('Invalid task reminder')
  })
})
