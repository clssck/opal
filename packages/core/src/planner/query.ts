import type { TaskItem } from '../tasks'
import type { TaskMarker } from './model'
import { QueryFields, type Compare, type Group } from './query-fields'
import {
  booleanFilter,
  instructions,
  layoutElements,
  type Predicate,
  type QueryOptions,
} from './query-syntax'

export { urgency } from './query-dates'

export interface TaskQueryResult {
  tasks: TaskItem[]
  total: number
  groups: { heading: string; headings: string[]; tasks: TaskItem[] }[]
  columns?: string
  hidden: Set<string>
  short: boolean
  explain?: string
}

const defaultSort = ['status.type', 'urgency', 'due', 'priority', 'path']

/** Compile before filtering: even an empty vault must report invalid instructions. */
export function queryTasks(
  source: string,
  tasks: readonly TaskItem[],
  today: string,
  statuses: readonly TaskMarker[],
  path = '',
  properties?: Readonly<Record<string, unknown>>,
  options?: QueryOptions,
): TaskQueryResult {
  const fields = new QueryFields(tasks, today, statuses)
  const filters: Predicate[] = []
  const hidden = new Set(['tree', 'urgency', 'group count'])
  const sorts: Compare[] = []
  const groups: Group[] = []
  const lines = instructions(source, today, path, properties, options)
  const explanation = lines.some(({ line }) => /^explain$/i.test(line))
    ? ['Explanation of this Tasks code block query:']
    : undefined
  let column: Group | undefined
  let limit: number | undefined
  let groupLimit: number | undefined
  let short = false

  for (const { line, origin } of lines) {
    try {
      const lower = line.toLowerCase().replace(/\s+/g, ' ')
      if (lower === 'explain' || lower === 'ignore global query') continue
      explanation?.push(origin === line ? line : `${origin} => ${line}`)
      if (lower === 'short mode' || lower === 'full mode') {
        short = lower === 'short mode'
      } else if (lower === 'view list') {
        column = undefined
      } else if (/^(hide|show) /.test(lower)) {
        const name = lower
          .slice(5)
          .trim()
          .replace(/backlinks$/, 'backlink')
        if (!Object.hasOwn(layoutElements, name)) throw new Error(`Unknown layout element: ${name}`)
        if (lower.startsWith('hide')) hidden.add(name)
        else hidden.delete(name)
      } else if (lower.startsWith('limit')) {
        const match = /^limit( groups)?(?: to)? (\d+)(?: tasks?)?$/.exec(lower)
        if (!match || !Number.isSafeInteger(Number(match[2])))
          throw new Error('Expected a non-negative task limit')
        if (match[1]) groupLimit = Number(match[2])
        else limit = Number(match[2])
      } else if (lower.startsWith('sort by ')) {
        sorts.push(fields.sort(lower.slice(8).trim()))
      } else if (lower.startsWith('group by ')) {
        if (groups.length >= 64) throw new Error('Too many nested groups')
        groups.push(fields.group(lower.slice(9).trim()))
      } else if (lower.startsWith('view columns by ')) {
        column = fields.group(lower.slice(16).trim())
      } else {
        const filter = booleanFilter(line, (atom) => fields.predicate(atom))
        filters.push(filter.matches)
        if (filter.description !== line) explanation?.push(`  => ${filter.description}`)
      }
    } catch (error) {
      throw new Error(
        `Tasks query: ${error instanceof Error ? error.message : String(error)}\n${line}`,
      )
    }
  }

  const candidate = options?.candidate
  const matches = tasks.filter(
    (task) => (!candidate || candidate(task)) && filters.every((test) => test(task)),
  )
  const total = matches.length
  if (total > 1) {
    for (const name of defaultSort) sorts.push(fields.sort(name))
    matches.sort((a, b) => {
      for (const compare of sorts) {
        const order = compare(a, b)
        if (order) return order
      }
      return 0
    })
  }
  if (limit !== undefined && matches.length > limit) matches.length = limit
  if (column) groups.unshift(column)
  const result: TaskQueryResult = { tasks: matches, total, groups: [], hidden, short }
  if (column) result.columns = column.name
  if (groups.length) {
    // Tag groups can overlap. Apply the per-group cap at the leaves, but preserve
    // the original sorted, unique selection for the dashboard and task count.
    const visible = groupLimit === undefined ? undefined : new Set<TaskItem>()
    // Multi-valued groups (tags or dependencies) can multiply result rows.
    let memberships = 0
    const budget = Math.max(100_000, matches.length * groups.length * 20)
    function partition(items: TaskItem[], headings: string[]) {
      const next = groups[headings.length]
      if (!next) {
        if (groupLimit !== undefined && items.length > groupLimit) items.length = groupLimit
        if (!items.length) return
        if (visible) for (const task of items) visible.add(task)
        result.groups.push({ heading: headings.join(' / '), headings, tasks: items })
        return
      }
      const buckets = new Map<string, TaskItem[]>()
      for (const task of items) {
        for (const key of next.keys(task)) {
          const bucket = buckets.get(key)
          if (bucket?.[bucket.length - 1] === task) continue
          if (++memberships > budget)
            throw new Error('Tasks query: grouping produces too many result rows')
          if (bucket) bucket.push(task)
          else buckets.set(key, [task])
        }
      }
      for (const key of [...buckets.keys()].sort(next.compare)) {
        partition(buckets.get(key)!, [...headings, key])
      }
    }
    partition(matches, [])
    if (visible) result.tasks = matches.filter((task) => visible.has(task))
  }
  if (explanation) {
    explanation.push(
      `Default tie-breaks: ${defaultSort.join(', ')}`,
      `${result.tasks.length} of ${total} tasks`,
    )
    result.explain = explanation.join('\n')
  }
  return result
}
