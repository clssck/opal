/// <reference lib="dom" />

import { makeElement } from '@opal/dom'
import type { DvCalendarEntry, DvLink } from './types'

const monthName = new Intl.DateTimeFormat('en', { month: 'long', year: 'numeric' })
const fullDate = new Intl.DateTimeFormat('en', { dateStyle: 'full' })
const shortDate = new Intl.DateTimeFormat('en', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})
const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

// A DQL date represents a civil day, not a UTC instant. Noon avoids midnight DST changes.
function localDate(key: string) {
  return new Date(`${key}T12:00:00`)
}

function dateKey(date: Date) {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${year}-${month}-${String(date.getDate()).padStart(2, '0')}`
}

function validDate(key: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(key) && dateKey(localDate(key)) === key
}

function lowerBound(dates: string[], key: string) {
  let start = 0
  let end = dates.length
  while (start < end) {
    const mid = (start + end) >>> 1
    if (dates[mid] < key) start = mid + 1
    else end = mid
  }
  return start
}

function initialDate(dates: string[], today: string) {
  if (!dates.length) return today
  const index = lowerBound(dates, today)
  if (!index) return dates[0]
  if (index === dates.length) return dates[index - 1]
  const now = localDate(today).getTime()
  return now - localDate(dates[index - 1]).getTime() < localDate(dates[index]).getTime() - now
    ? dates[index - 1]
    : dates[index]
}

function escapeHtml(text: string) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

function noteLink(page: DvLink) {
  const path = escapeHtml(page.path)
  const target = escapeHtml(page.target)
  return `<a class="internal-link" href="#" dir="auto" data-path="${path}" data-href="${target}" data-target="${target}" title="${path}">${escapeHtml(page.label || page.target)}</a>`
}

function noteCount(count: number) {
  return `${count} ${count === 1 ? 'note' : 'notes'}`
}

function monthGrid(selected: string, today: string, count: (day: string) => number, live: boolean) {
  const date = localDate(selected)
  const month = date.getMonth()
  const name = monthName.format(date)
  date.setDate(1)
  let column = (date.getDay() + 6) % 7
  let cells = '<tr>' + '<td></td>'.repeat(column)
  while (date.getMonth() === month) {
    const key = dateKey(date)
    const notes = count(key)
    const label = `${fullDate.format(date)}, ${noteCount(notes)}`
    const current = key === today ? ' aria-current="date"' : ''
    const marks = notes ? `<span aria-hidden="true">${'•'.repeat(Math.min(notes, 3))}</span>` : ''
    const content = `${date.getDate()}${marks}`
    const attrs = `class="dv-cal-day" aria-label="${label}" title="${label}"${current}`
    cells += live
      ? `<td><button type="button" ${attrs} data-date="${key}" aria-pressed="${selected === key}" tabindex="${selected === key ? 0 : -1}">${content}</button></td>`
      : `<td><time ${attrs} datetime="${key}">${content}</time></td>`
    date.setDate(date.getDate() + 1)
    if (++column === 7 && date.getMonth() === month) {
      column = 0
      cells += '</tr><tr>'
    }
  }
  const head = weekdays
    .map((day) => `<th scope="col" abbr="${day}">${day.slice(0, 2)}</th>`)
    .join('')
  return `<table class="dv-cal-grid" dir="ltr" aria-label="${name}"${live ? ' role="grid"' : ''}><thead><tr>${head}</tr></thead><tbody>${cells}${'<td></td>'.repeat(7 - column)}</tr></tbody></table>`
}

/** Export keeps all dates and note links, with no inert navigation buttons or second data payload. */
export function calendarHtml(entries: readonly DvCalendarEntry[]): string {
  const days = new Map<string, DvLink[]>()
  for (const { date, page } of entries) {
    const pages = days.get(date)
    if (pages) pages.push(page)
    else if (validDate(date)) days.set(date, [page])
  }
  const dates = [...days.keys()].sort()
  const today = dateKey(new Date())
  const selected = initialDate(dates, today)
  const grid = monthGrid(selected, today, (key) => days.get(key)?.length ?? 0, false)
  let agenda = ''
  for (const date of dates) {
    const pages = days.get(date)!
    agenda += `<div class="dv-cal-group"><time datetime="${date}">${shortDate.format(localDate(date))} · ${noteCount(pages.length)}</time>`
    for (const page of pages) agenda += noteLink(page)
    agenda += '</div>'
  }
  return `<div class="dv-calendar" role="group" aria-label="Dataview calendar"><div class="dv-cal-picker"><div class="dv-cal-heading"><strong>${monthName.format(localDate(selected))}</strong></div>${grid}</div><div class="dv-cal-agenda">${agenda || '<div class="dv-cal-empty">No results.</div>'}</div></div>`
}

// Only parse markup produced above, never note HTML or HTML read back from a mounted view.
function parseElement(doc: Document, html: string) {
  const Parser = doc.defaultView?.DOMParser ?? DOMParser
  const parsed = new Parser().parseFromString(html, 'text/html')
  return doc.adoptNode(parsed.body.firstElementChild as HTMLElement)
}

export function createCalendar(doc: Document, entries: readonly DvCalendarEntry[]): HTMLElement {
  return parseElement(doc, calendarHtml(entries))
}

export interface CalendarState {
  selected: string
  focus?: string
}

const mounted = new WeakMap<HTMLElement, () => CalendarState>()

export function captureCalendarState(root: HTMLElement): CalendarState | undefined {
  const calendar = root.matches('.dv-calendar')
    ? root
    : root.querySelector<HTMLElement>('.dv-calendar')
  if (calendar) return mounted.get(calendar)?.()
}

function shiftedMonth(date: Date, delta: number) {
  const day = date.getDate()
  date.setDate(1)
  date.setMonth(date.getMonth() + delta + 1, 0)
  date.setDate(Math.min(day, date.getDate()))
  return dateKey(date)
}

/** The host passes only its own rendered query DOM, never the surrounding note. */
export function mountCalendars(root: HTMLElement, previous?: CalendarState): void {
  if (root.matches('.dv-calendar')) mountCalendar(root, previous)
  else {
    root.querySelectorAll<HTMLElement>('.dv-calendar').forEach((calendar) => {
      mountCalendar(calendar, previous)
    })
  }
}

function mountCalendar(calendar: HTMLElement, previous?: CalendarState) {
  if (mounted.has(calendar)) return
  const picker = calendar.querySelector(':scope > .dv-cal-picker')
  const heading = picker?.querySelector(':scope > .dv-cal-heading')
  const title = heading?.querySelector('strong')
  const agenda = calendar.querySelector(':scope > .dv-cal-agenda')
  const staticGrid = picker?.querySelector(':scope > .dv-cal-grid')
  if (!heading || !title || !staticGrid || !agenda) return
  let grid = staticGrid

  // Keep the existing link nodes, including duplicates. Only the selected day's
  // group stays in the document after mount; there is no hidden copy or JSON payload.
  const groups = new Map<string, HTMLElement>()
  for (const group of Array.from(agenda.children)) {
    if (!group.matches('.dv-cal-group')) continue
    const key = group.firstElementChild?.getAttribute('datetime')
    if (key && validDate(key)) groups.set(key, group as HTMLElement)
  }
  const doc = calendar.ownerDocument
  const todayKey = () => dateKey(new Date())
  let today = todayKey()
  let selected =
    previous && validDate(previous.selected)
      ? previous.selected
      : initialDate([...groups.keys()], today)
  const count = (key: string) => (groups.get(key)?.childElementCount ?? 1) - 1
  const dayButton = (key: string) =>
    grid.querySelector<HTMLButtonElement>(`button[data-date="${key}"]`)

  const nav = makeElement(doc, 'div')
  nav.className = 'dv-cal-nav'
  nav.dir = 'ltr'
  const controls = new Map<string, HTMLButtonElement>()
  function addControl(action: string, label: string, text: string) {
    const button = makeElement(doc, 'button')
    button.type = 'button'
    button.textContent = text
    button.setAttribute('aria-label', label)
    button.title = label
    nav.append(button)
    controls.set(action, button)
    return button
  }
  const back = addControl('prev', 'Previous month', '‹')
  const current = addControl('today', 'Today', 'Today')
  const forward = addControl('next', 'Next month', '›')
  heading.append(nav)

  const status = makeElement(doc, 'span')
  status.className = 'dv-cal-status'
  status.setAttribute('role', 'status')
  agenda.after(status)

  const empty = makeElement(doc, 'div')
  empty.className = 'dv-cal-group'
  const emptyDate = makeElement(doc, 'time')
  const emptyMessage = makeElement(doc, 'div')
  emptyMessage.className = 'dv-cal-empty'
  empty.append(emptyDate, emptyMessage)

  function updateAgenda() {
    const date = shortDate.format(localDate(selected))
    const group = groups.get(selected)
    if (!group) {
      emptyDate.dateTime = selected
      emptyDate.textContent = `${date} · 0 notes`
      emptyMessage.textContent = groups.size ? 'No notes on this day.' : 'No results.'
    }
    agenda!.replaceChildren(group ?? empty)
    status.textContent = `${date}, ${noteCount(count(selected))}`
  }

  function updateGrid() {
    const replacement = parseElement(doc, monthGrid(selected, today, count, true))
    grid.replaceWith(replacement)
    grid = replacement
    title!.textContent = monthName.format(localDate(selected))
    back.disabled = selected.startsWith('0000-01-')
    forward.disabled = selected.startsWith('9999-12-')
  }

  function select(key: string, focusDay = false) {
    if (!validDate(key)) return
    const old = selected
    const newToday = todayKey()
    const reloadGrid = old.slice(0, 7) !== key.slice(0, 7) || newToday !== today
    selected = key
    today = newToday
    if (reloadGrid) updateGrid()
    else if (old !== key) {
      const was = dayButton(old)!
      const next = dayButton(key)!
      was.setAttribute('aria-pressed', 'false')
      was.tabIndex = -1
      next.setAttribute('aria-pressed', 'true')
      next.tabIndex = 0
    }
    if (old !== key) updateAgenda()
    if (focusDay) dayButton(key)?.focus()
  }

  function getDayControl(event: Event) {
    const target = event.target as Element | null
    const button = target?.closest?.<HTMLButtonElement>('button[data-date]')
    return button && grid.contains(button) ? button : undefined
  }

  calendar.addEventListener('click', (event) => {
    const day = getDayControl(event)
    if (day) select(day.dataset.date!, true)
    else if (event.target === back) select(shiftedMonth(localDate(selected), -1))
    else if (event.target === forward) select(shiftedMonth(localDate(selected), 1))
    else if (event.target === current) select(todayKey())
    else return // Note links still bubble to the host's internal-link handler.
    event.stopPropagation()
  })

  calendar.addEventListener('keydown', (event) => {
    const button = getDayControl(event)
    if (!button || event.altKey || event.ctrlKey || event.metaKey) return
    const date = localDate(button.dataset.date!)
    const day = date.getDate()
    const weekday = (date.getDay() + 6) % 7
    let next: string | undefined
    switch (event.key) {
      case 'ArrowLeft':
        date.setDate(day - 1)
        break
      case 'ArrowRight':
        date.setDate(day + 1)
        break
      case 'ArrowUp':
        date.setDate(day - 7)
        break
      case 'ArrowDown':
        date.setDate(day + 7)
        break
      case 'Home':
        date.setDate(day - weekday)
        break
      case 'End':
        date.setDate(day + 6 - weekday)
        break
      case 'PageUp':
        next = shiftedMonth(date, event.shiftKey ? -12 : -1)
        break
      case 'PageDown':
        next = shiftedMonth(date, event.shiftKey ? 12 : 1)
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
    select(next ?? dateKey(date), true)
  })

  mounted.set(calendar, () => {
    const active = doc.activeElement
    let focus: string | undefined
    if (active && calendar.contains(active)) {
      focus = active.getAttribute('data-date') ?? selected
      for (const [action, button] of controls) {
        if (button === active) focus = action
      }
    }
    return { selected, focus }
  })
  calendar.classList.add('dv-calendar-live')
  updateGrid()
  updateAgenda()
  if (previous?.focus) {
    ;(controls.get(previous.focus) ?? dayButton(selected))?.focus({ preventScroll: true })
  }
}
