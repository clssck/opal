import {
  localDay,
  type PlannerSettings,
  readPlannerSettings,
  validateStatuses,
} from './planner/model'
import { queryTasks } from './planner/query'
import { readTemplateSettings, type TemplateSettings } from './templates'

export const PREFERENCES_PATH = 'opal-preferences.json'
export const PREFERENCES_HELP = `Save task statuses, saved filters and folder template rules to ${PREFERENCES_PATH}. Loading replaces these local settings. Only load a file you trust: rules apply to new notes.`

export interface PortablePreferences {
  version: 1
  planner: Pick<PlannerSettings, 'statuses' | 'filters'>
  templates: TemplateSettings
}

// A portable file is a complete replacement, not a local settings migration.
// Never silently default a broken section or discard fields from a newer file.
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    throw new Error(`Invalid ${PREFERENCES_PATH}: expected ${keys.join(', ')}.`)
}

function rows(value: unknown, keys: string[]): asserts value is Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(`Invalid list in ${PREFERENCES_PATH}.`)
  for (const row of value) fields(row, keys)
}

function checkPreferences(value: unknown): asserts value is PortablePreferences {
  fields(value, ['version', 'planner', 'templates'])
  if (value.version !== 1) throw new Error(`Unsupported ${PREFERENCES_PATH} version.`)
  const { planner, templates } = value
  fields(planner, ['statuses', 'filters'])
  rows(planner.statuses, ['marker', 'name', 'status', 'next'])
  validateStatuses(planner.statuses as unknown as PlannerSettings['statuses'])
  rows(planner.filters, ['name', 'query', 'view'])
  const { filters, statuses } = readPlannerSettings(planner)
  if (filters.length !== planner.filters.length)
    throw new Error(`Invalid saved filter in ${PREFERENCES_PATH}.`)
  if (new Set(filters.map(({ name }) => name.trim().toLowerCase())).size !== filters.length)
    throw new Error('Saved filter names must be unique.')
  const presets = Object.fromEntries(filters.map(({ name, query }) => [name, query]))
  const today = localDay()
  for (const { query } of filters)
    queryTasks(query, [], today, statuses, '', undefined, { presets })

  fields(templates, ['folder', 'rules'])
  rows(templates.rules, ['folder', 'template'])
  const library = readTemplateSettings(templates)
  if (library.folder !== templates.folder || library.rules.length !== templates.rules.length)
    throw new Error(`Invalid template library or folder rule in ${PREFERENCES_PATH}.`)
}

const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`

export function describePreferences({ planner, templates }: PortablePreferences): string {
  const statuses = count(planner.statuses.length, 'status', 'statuses')
  const filters = count(planner.filters.length, 'saved filter', 'saved filters')
  const rules = count(templates.rules.length, 'template rule', 'template rules')
  return `${statuses}, ${filters} and ${rules}`
}

export function parsePreferences(source: string): PortablePreferences {
  let value: unknown
  try {
    value = JSON.parse(source)
  } catch {
    throw new Error(`${PREFERENCES_PATH} is not valid JSON.`)
  }
  checkPreferences(value)
  return value
}

/** Pass null only for exclusive creation. Never overwrite another file or a newer format. */
export function serializePreferences(
  { statuses, filters }: PlannerSettings,
  templates: TemplateSettings,
  previous: string | null,
): string {
  if (previous !== null) parsePreferences(previous)
  const value = { version: 1, planner: { statuses, filters }, templates }
  checkPreferences(value)
  return `${JSON.stringify(value, null, 2)}\n`
}
