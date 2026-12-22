/// <reference lib="dom" />

import { statusLabel } from './dashboard-editor'
import { controls, plannerDialog } from './dashboard-ui'
import {
  validateStatuses,
  type PlannerHost,
  type PlannerState,
  type SavedFilter,
  type TaskMarker,
  type TaskView,
} from './model'
import { queryTasks } from './query'

const statusTypes: Record<TaskMarker['status'], string> = {
  todo: 'Todo',
  doing: 'In progress',
  'on-hold': 'On hold',
  done: 'Done',
  cancelled: 'Cancelled',
  'non-task': 'Non-task',
}
const builtInMarkers = [' ', 'x', '/', '-']

export function openStatusManager(
  root: HTMLElement,
  state: () => PlannerState,
  host: PlannerHost,
): void {
  const { element, button, field, input, select, option } = controls(root)
  const { body, show } = plannerDialog(root, 'Task statuses', 'Save statuses')
  const original = state().settings.statuses
  const baseline = JSON.stringify(original)
  const list = element('div', 'op-status-list')
  const rows: StatusRow[] = []
  let nextId = 0

  interface StatusRow {
    id: string
    heading: HTMLLegendElement
    marker: HTMLInputElement
    name: HTMLInputElement
    type: HTMLSelectElement
    next: HTMLSelectElement
    remove?: HTMLButtonElement
  }

  function refreshTransitions() {
    for (const { marker, name, heading, remove } of rows) {
      const label = statusLabel({ marker: marker.value, name: name.value || 'New status' })
      heading.textContent = label
      remove?.setAttribute('aria-label', `Remove ${label}`)
    }
    for (const { next } of rows) {
      const selected = next.value
      next.replaceChildren()
      const exists = rows.some((row) => row.id === selected)
      if (!exists) next.append(option('', 'Choose a next status'))
      for (const { id, heading } of rows) next.append(option(id, heading.textContent ?? ''))
      next.value = exists ? selected : ''
    }
  }

  function addRow(value: TaskMarker, builtIn = false) {
    const id = String(nextId++)
    const row = element('fieldset', 'op-status-row')
    const heading = element('legend', 'op-sr-only')
    const marker = input('status-marker', value.marker)
    const name = input('status-name', value.name)
    const type = select('status-type', statusTypes, value.status)
    const next = select('status-next', {}, '')
    marker.readOnly = builtIn
    marker.spellcheck = false
    marker.autocapitalize = 'off'
    type.disabled = builtIn
    row.append(
      heading,
      field('Marker', marker),
      field('Name', name),
      field('Type', type),
      field('Next', next),
    )
    const item: StatusRow = { id, heading, marker, name, type, next }
    if (!builtIn) {
      item.remove = button(
        'Remove',
        () => {
          const index = rows.indexOf(item)
          rows.splice(index, 1)
          row.remove()
          refreshTransitions()
          const focus = rows[index]?.marker ?? add
          focus.focus()
        },
        'op-status-remove',
      )
      row.append(item.remove)
    }
    marker.addEventListener('input', refreshTransitions)
    name.addEventListener('input', refreshTransitions)
    rows.push(item)
    list.append(row)
    return item
  }

  const add = button('Add status', () => {
    const row = addRow({ marker: '', name: '', status: 'todo', next: 'x' })
    refreshTransitions()
    row.next.value = rows.find((status) => status.marker.value === 'x')?.id ?? ''
    row.marker.focus()
  })
  for (const status of original) addRow(status, builtInMarkers.includes(status.marker))
  refreshTransitions()
  for (const [index, status] of original.entries()) {
    rows[index].next.value = rows.find((row) => row.marker.value === status.next)?.id ?? ''
  }

  body.append(
    element(
      'p',
      'op-muted',
      'Use one character inside the checkbox. Next controls what happens when you click its marker. Renaming or removing a marker does not rewrite notes.',
    ),
    list,
    add,
  )
  show(() => {
    const current = state().settings
    if (JSON.stringify(current.statuses) !== baseline) {
      throw new Error(
        'Statuses changed in another view. Reopen this dialog to edit the latest settings.',
      )
    }
    const markers = new Map(rows.map(({ id, marker }) => [id, marker.value]))
    const statuses = rows.map(({ marker, name, type, next }): TaskMarker => ({
      marker: marker.value,
      name: name.value.trim(),
      status: type.value as TaskMarker['status'],
      next: markers.get(next.value) ?? '',
    }))
    validateStatuses(statuses)
    host.save({ ...current, statuses })
  })
}

export function sameFilter(a: SavedFilter, b: SavedFilter): boolean {
  return a.name === b.name && a.query === b.query && a.view === b.view
}

export function openGlobalQuery(
  root: HTMLElement,
  state: () => PlannerState,
  host: PlannerHost,
): void {
  const { element, field } = controls(root)
  const { body, show } = plannerDialog(root, 'Global query', 'Save global query')
  const original = state().settings.globalQuery
  const text = element('textarea', 'op-input op-query-input')
  text.name = 'global-query'
  text.rows = 7
  text.autofocus = true
  text.spellcheck = false
  text.value = original ?? ''
  text.placeholder = 'path does not include Templates/'
  body.append(
    element(
      'p',
      'op-muted',
      'Run these instructions before each Tasks query and dashboard filter in this vault. Use “ignore global query” in a query to skip them. Clear this field to turn it off.',
    ),
    field('Tasks instructions', text),
  )
  show(() => {
    const { today, settings } = state()
    if (settings.globalQuery !== original)
      throw new Error('The global query changed in another view. Reopen this dialog.')
    const globalQuery = text.value.trim()
    const presets = Object.fromEntries(settings.filters.map(({ name, query }) => [name, query]))
    queryTasks('', [], today, settings.statuses, '', undefined, { globalQuery, presets })
    host.save({ ...settings, globalQuery })
  })
}

export function openFilterEditor(
  root: HTMLElement,
  state: () => PlannerState,
  host: PlannerHost,
  view: TaskView,
  query: string,
  selected: SavedFilter | undefined,
  apply: (query: string, saved?: SavedFilter) => void,
): void {
  const { element, field, input } = controls(root)
  const { body, footer, show } = plannerDialog(root, 'Task filter', 'Apply filter')
  const instructions = element(
    'p',
    'op-muted',
    'Use one Tasks instruction per line. Clear the query to show all tasks for this view. Note JavaScript is not run.',
  )
  const text = element('textarea', 'op-input op-query-input')
  text.name = 'query'
  text.value = query
  text.spellcheck = false
  text.rows = 7
  text.placeholder = 'not done\npriority is high'
  text.autofocus = true
  const name = input('filter-name', selected?.name)
  const save = element('button', 'op-button', 'Save filter')
  save.type = 'submit'
  footer.append(save)
  body.append(instructions, field('Tasks query', text), field('Saved filter name', name))
  show(({ submitter }) => {
    const source = text.value.trim()
    const current = state()
    let filters = current.settings.filters
    let saved: SavedFilter | undefined
    if (submitter === save) {
      const filterName = name.value.trim()
      if (!filterName) throw new Error('Enter a name to save this filter.')
      const index = selected ? filters.findIndex((filter) => sameFilter(filter, selected)) : -1
      const nameMatch = filters.findIndex(
        (filter) => filter.name.trim().toLowerCase() === filterName.toLowerCase(),
      )
      if (nameMatch !== -1 && nameMatch !== index)
        throw new Error('A saved filter already uses that name.')
      saved = { name: filterName, query: source, view }
      filters = filters.slice()
      if (index >= 0) filters[index] = saved
      else filters.push(saved)
    }
    if (source) {
      const presets = Object.fromEntries(filters.map((filter) => [filter.name, filter.query]))
      queryTasks(source, [], current.today, current.settings.statuses, '', undefined, {
        presets,
        globalQuery: current.settings.globalQuery,
      })
    }
    if (saved) host.save({ ...current.settings, filters })
    apply(source, saved ?? (selected?.query === source ? selected : undefined))
  })
}

export function confirmFilterDeletion(
  root: HTMLElement,
  state: () => PlannerState,
  host: PlannerHost,
  selected: SavedFilter,
  deleted: () => void,
): void {
  const { element } = controls(root)
  const { body, show } = plannerDialog(root, 'Delete saved filter', 'Delete filter')
  body.append(element('p', '', `Delete “${selected.name}”? This does not change any tasks.`))
  show(() => {
    const settings = state().settings
    const index = settings.filters.findIndex((filter) => sameFilter(filter, selected))
    if (index >= 0)
      host.save({
        ...settings,
        filters: settings.filters.filter((_, position) => position !== index),
      })
    deleted()
  })
}
