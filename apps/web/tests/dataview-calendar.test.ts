// @vitest-environment jsdom

import type { DvCalendarEntry } from '@opal/core/dataview'
import {
  calendarHtml,
  captureCalendarState,
  createCalendar,
  mountCalendars,
} from '@opal/core/dataview/calendar'
import { afterEach, describe, expect, it, vi } from 'vitest'

function entry(date: string, label: string, target = `Vault/${label}`): DvCalendarEntry {
  return { date, page: { kind: 'link', path: `Vault/${label}.md`, target, label } }
}

function fixture(entries: DvCalendarEntry[]) {
  const root = document.createElement('div')
  document.body.append(root)
  root.innerHTML = calendarHtml(entries)
  return root
}

function control(root: HTMLElement, label: string) {
  return root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!
}

function day(root: HTMLElement, date: string) {
  return root.querySelector<HTMLButtonElement>(`button[data-date="${date}"]`)!
}

function press(button: HTMLButtonElement, key: string, shiftKey = false) {
  button.dispatchEvent(
    new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }),
  )
}

afterEach(() => {
  document.body.replaceChildren()
  vi.useRealTimers()
})

describe('Dataview calendar', () => {
  it('exports a static month and all dates with one safely escaped link per result', () => {
    vi.setSystemTime(new Date(2024, 1, 15, 12))
    const hostile = '"/><img src=x onerror=alert(1)> & <script>evil()</script>'
    const link = entry('2024-02-29', hostile, 'javascript:alert(1)#"quoted"')
    const root = fixture([
      entry('2023-12-29', 'Previous'),
      link,
      link,
      entry('2024-02-30', 'Invalid'),
    ])
    expect(root.querySelector('table')?.getAttribute('aria-label')).toBe('February 2024')
    expect(
      root.querySelector('table time[datetime="2024-02-29"]')?.getAttribute('aria-label'),
    ).toContain('2 notes')
    expect(root.querySelector('table time[datetime="2024-02-30"]')).toBeNull()
    expect(root.querySelector('button, img, script, [onerror]')).toBeNull()
    const links = [...root.querySelectorAll<HTMLAnchorElement>('.dv-cal-agenda a.internal-link')]
    expect(links.map((a) => a.textContent)).toEqual(['Previous', hostile, hostile])
    for (const a of links.slice(1)) {
      expect(a.getAttribute('href')).toBe('#')
      expect(a.dataset.path).toBe(link.page.path)
      expect(a.dataset.target).toBe(link.page.target)
      expect(a.dataset.href).toBe(link.page.target)
    }
  })

  it('uses the local date late at night and navigates over month and year boundaries', () => {
    // Under America/Los_Angeles this instant is already the following year in UTC.
    vi.setSystemTime(new Date(2024, 11, 31, 23, 55))
    const root = fixture([entry('2025-01-01', 'New year'), entry('2024-12-31', 'Old year')])
    mountCalendars(root)
    expect(day(root, '2024-12-31').getAttribute('aria-current')).toBe('date')
    expect(day(root, '2024-12-31').getAttribute('aria-pressed')).toBe('true')
    control(root, 'Next month').click()
    expect(root.querySelector('table')?.getAttribute('aria-label')).toBe('January 2025')
    expect(root.querySelector('.dv-cal-empty')?.textContent).toBe('No notes on this day.')
    day(root, '2025-01-01').click()
    expect(root.querySelector('.dv-cal-agenda a')?.textContent).toBe('New year')
    control(root, 'Previous month').click()
    expect(day(root, '2024-12-01').getAttribute('aria-pressed')).toBe('true')
    control(root, 'Today').click()
    expect(root.querySelector('.dv-cal-agenda a')?.textContent).toBe('Old year')
  })

  it('moves grid focus and selection with arrows, week edges, and month/year keys', () => {
    vi.setSystemTime(new Date(2024, 0, 31, 12))
    const root = fixture([entry('2024-01-31', 'January'), entry('2024-02-29', 'Leap day')])
    mountCalendars(root)
    const first = day(root, '2024-01-31')
    first.focus()
    press(first, 'PageDown')
    const leap = day(root, '2024-02-29')
    expect(document.activeElement).toBe(leap)
    expect(root.querySelector('.dv-cal-agenda a')?.textContent).toBe('Leap day')
    press(leap, 'ArrowRight')
    expect(document.activeElement).toBe(day(root, '2024-03-01'))
    press(day(root, '2024-03-01'), 'Home')
    expect(document.activeElement).toBe(day(root, '2024-02-26'))
    press(day(root, '2024-02-26'), 'End')
    expect(document.activeElement).toBe(day(root, '2024-03-03'))
    press(day(root, '2024-03-03'), 'PageUp', true)
    const selected = day(root, '2023-03-03')
    expect(document.activeElement).toBe(selected)
    expect(selected.getAttribute('aria-pressed')).toBe('true')
    expect([...root.querySelectorAll('.dv-cal-grid button[tabindex="0"]')]).toEqual([selected])
  })

  it('restores active selection and focus on a host rerender, including an empty result', () => {
    vi.setSystemTime(new Date(2024, 1, 15, 12))
    const root = document.createElement('div')
    document.body.append(root)
    root.append(createCalendar(document, [entry('2024-02-15', 'One')]))
    mountCalendars(root)
    const next = control(root, 'Next month')
    next.focus()
    next.click()
    const previous = captureCalendarState(root)
    expect(previous?.selected).toBe('2024-03-15')
    root.replaceChildren(createCalendar(document, []))
    expect(root.textContent).toContain('No results.')
    mountCalendars(root, previous)
    expect(document.activeElement).toBe(control(root, 'Next month'))
    expect(day(root, '2024-03-15').getAttribute('aria-pressed')).toBe('true')
    expect(root.querySelector('.dv-cal-empty')?.textContent).toBe('No results.')
    control(root, 'Today').click()
    expect(day(root, '2024-02-15').getAttribute('aria-pressed')).toBe('true')
  })

  it('reuses dense agenda nodes and does not intercept their link clicks or mount external lookalikes', () => {
    vi.setSystemTime(new Date(2024, 1, 15, 12))
    const dense = entry('2024-02-16', 'Duplicate')
    const root = fixture([
      entry('2024-02-15', 'Selected'),
      ...Array<DvCalendarEntry>(500).fill(dense),
    ])
    const external = fixture([entry('2024-02-15', 'External note HTML')])
    const links = [...root.querySelectorAll('.dv-cal-agenda a')]
    mountCalendars(root)
    mountCalendars(root)
    expect(root.querySelectorAll('.dv-cal-agenda a')).toHaveLength(1)
    expect(external.querySelector('button')).toBeNull()
    day(root, '2024-02-16').click()
    expect(root.querySelectorAll('.dv-cal-agenda a')).toHaveLength(500)
    expect(root.querySelector('.dv-cal-agenda a')).toBe(links[1])
    expect(day(root, '2024-02-16').getAttribute('aria-label')).toContain('500 notes')
    const open = vi.fn((event: Event) => event.preventDefault())
    root.addEventListener('click', open)
    ;(links[500] as HTMLAnchorElement).click()
    expect(open).toHaveBeenCalledOnce()
    day(root, '2024-02-15').click()
    expect(open).toHaveBeenCalledOnce()
    expect(root.querySelector('.dv-cal-agenda a')).toBe(links[0])
  })
})
