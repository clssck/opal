import { parseInlineExpression } from './parse'
import { type Snapshot, snapshotFor } from './snapshot'
import {
  DataviewError,
  type DvAst,
  type DvCell,
  type DvExternal,
  type DvLink,
  type DvPage,
  type DvProgress,
  type DvResult,
  type DvTaskBullet,
  type DvTaskResult,
} from './types'
import { fromInline, type IndexedTask } from './values'
import { type DataObject, Link, type Literal, Values, Widgets } from './vendor/data-model/value'
import { Context } from './vendor/expression/context'
import { type Field, Fields } from './vendor/expression/field'
import { DEFAULT_FUNCTIONS, type FunctionImpl } from './vendor/expression/functions'
import {
  executeCore,
  executeCoreExtract,
  type IdentifierMeaning,
  type Pagerow,
} from './vendor/query/engine'
import { DEFAULT_QUERY_SETTINGS } from './vendor/settings'
import { taskParts } from './task-markdown'

export function isDvLink(value: unknown): value is DvLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'link' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'label' in value &&
    typeof value.label === 'string' &&
    'target' in value &&
    typeof value.target === 'string' &&
    !/^(?:[a-z][a-z\d+.-]*:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(value.path)
  )
}

export function isDvExternal(value: unknown): value is DvExternal {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('kind' in value) ||
    value.kind !== 'external' ||
    !('url' in value) ||
    typeof value.url !== 'string' ||
    !('label' in value) ||
    typeof value.label !== 'string'
  )
    return false
  return /^(?:https?:\/\/|mailto:)/i.test(value.url) && URL.canParse(value.url)
}

export function isDvProgress(value: unknown): value is DvProgress {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'progress' &&
    'value' in value &&
    typeof value.value === 'number' &&
    Number.isFinite(value.value) &&
    'max' in value &&
    typeof value.max === 'number' &&
    Number.isFinite(value.max) &&
    value.max > 0
  )
}

const functions: Record<string, FunctionImpl> = {
  ...DEFAULT_FUNCTIONS,
  progress: (_context, value, max = 100) => {
    const result: DataObject = { kind: 'progress', value, max }
    if (!isDvProgress(result))
      throw new DataviewError('progress(value, max) needs numbers and a positive maximum')
    return result
  },
  contains: (context, ...args) => {
    const [items, search] = args
    // Opal also accepts bare tag names and case-insensitive tag searches.
    if (Array.isArray(items) && typeof search === 'string') {
      const tag = (search.startsWith('#') ? search : `#${search}`).toLowerCase()
      if (
        items.some(
          (item) => typeof item === 'string' && item.startsWith('#') && item.toLowerCase() === tag,
        )
      )
        return true
    }
    if (typeof items === 'string' && Values.isObject(search)) return false
    return DEFAULT_FUNCTIONS.contains(context, ...args)
  },
}

function renderLink(link: Link): DvLink {
  const name = link.path.slice(link.path.lastIndexOf('/') + 1).replace(/\.md$/i, '')
  const label = link.display ?? (link.subpath ? `${name} > ${link.subpath}` : name)
  const target = link.obsidianLink().replace(/\.md(?=#|$)/i, '')
  const result: DvLink = { kind: 'link', path: link.path, target, label }
  if (link.embed) result.embed = true
  return result
}

class Evaluation {
  readonly snapshot: Snapshot
  readonly context: Context

  constructor(
    pages: readonly DvPage[],
    readonly origin: string,
  ) {
    this.snapshot = snapshotFor(pages)
    const handler = this.snapshot.handlers(origin)
    this.context = new Context(
      handler,
      DEFAULT_QUERY_SETTINGS,
      { this: origin ? (handler.resolve(origin) ?? {}) : {} },
      undefined,
      functions,
    )
  }

  // Don't leak Luxon internals, live functions, DOM nodes or executable HTML to either host.
  cell(value: Literal, depth = 0): DvCell {
    if (value == null || typeof value === 'function') return null
    if (typeof value !== 'object') return value
    if (Values.isLink(value)) return renderLink(this.snapshot.link(value, this.origin))
    if (Values.isDate(value) || Values.isDuration(value))
      return Values.toString(value, DEFAULT_QUERY_SETTINGS)
    if (Values.isWidget(value) && Widgets.isExternalLink(value)) {
      const external = { kind: 'external', url: value.url, label: value.display ?? value.url }
      return isDvExternal(external) ? external : external.label
    }
    if (depth >= DEFAULT_QUERY_SETTINGS.maxRecursiveRenderDepth) return '…'
    if (Array.isArray(value)) return value.map((item) => this.cell(item, depth + 1))
    const result = Object.create(null) as Record<string, DvCell>
    if (Values.isObject(value))
      for (const [key, item] of Object.entries(value)) result[key] = this.cell(item, depth + 1)
    return result
  }
}

export function evaluateInline(expression: string, pages: readonly DvPage[], origin = ''): DvCell {
  const evaluation = new Evaluation(pages, origin)
  const value = evaluation.context.evaluate(parseInlineExpression(expression))
  if (!value.successful) throw new DataviewError(value.error)
  return evaluation.cell(value.value)
}

export function inlineValue(value: string, pages: readonly DvPage[], origin = ''): DvCell {
  const evaluation = new Evaluation(pages, origin)
  return evaluation.cell(fromInline(value, (link) => evaluation.snapshot.link(link, origin)))
}

// A projection may overwrite path, file, line or any other DQL field. Keep
// write authority attached to the original task, outside the query namespace.
const sourceTask = Symbol('source task')
type TaskRow = DataObject & { [sourceTask]: IndexedTask }

function taskResult(
  record: IndexedTask,
  snapshot: Snapshot,
  selected: Map<IndexedTask, DataObject>,
): DvTaskResult {
  const page = renderLink(Link.file(record.task.path))
  const resolve = (link: Link) => renderLink(snapshot.link(link, record.task.path))
  // Walk the original list, not the filtered rows. Plain bullets can be
  // parents of nested checkboxes but never acquire a write control themselves.
  function populate(result: DvTaskResult | DvTaskBullet, data: DataObject) {
    const parts = taskParts('task' in result ? result.task.text : result.text, resolve)
    if (parts) result.parts = parts
    const children = data.children as DataObject[]
    if (children.length)
      result.children = children.map((child) => {
        const nested = record.byLine.get(child.line as number)
        if (nested) return taskNode(nested)
        const bullet: DvTaskBullet = { text: child.text as string }
        populate(bullet, child)
        return bullet
      })
  }
  function taskNode(source: IndexedTask): DvTaskResult {
    const visual = selected.get(source)?.visual
    const task = typeof visual === 'string' ? { ...source.task, text: visual } : source.task
    const result = { task, page }
    populate(result, source.data)
    return result
  }
  return taskNode(record)
}

function collectTasks(
  evaluation: Evaluation,
  meaning: IdentifierMeaning,
  rows: DataObject[],
  groups: DvCell[],
  out: DvTaskResult[],
) {
  if (meaning.type === 'group') {
    for (const group of rows) {
      if (!Array.isArray(group.rows)) continue
      collectTasks(
        evaluation,
        meaning.on,
        group.rows as DataObject[],
        [...groups, evaluation.cell(group.key)],
        out,
      )
    }
    return
  }
  const selected = new Map(rows.map((row) => [(row as TaskRow)[sourceTask], row]))
  for (const record of selected.keys()) {
    if (!record) continue
    let parent = record.parent
    while (parent && !selected.has(parent)) parent = parent.parent
    if (parent) continue
    const item = taskResult(record, evaluation.snapshot, selected)
    if (groups.length) item.groups = groups
    out.push(item)
  }
}

export function evaluate(ast: DvAst, pages: readonly DvPage[], origin = ''): DvResult {
  const evaluation = new Evaluation(pages, origin)
  const { snapshot, context } = evaluation
  const { header, operations } = ast
  const rows: Pagerow[] = []
  for (const page of snapshot.select(ast.source, origin)) {
    if (page.csv) {
      if (header.type !== 'task') {
        snapshot
          .csvRows(page)
          .forEach((data, index) => rows.push({ id: `${page.path}#${index}`, data }))
      }
      continue
    }
    const row = snapshot.get(page)
    if (header.type === 'task') {
      const { data, tasks } = row
      for (const record of tasks.values()) {
        const task: TaskRow = { ...data, ...record.data, [sourceTask]: record }
        rows.push({ id: `${page.path}#${record.task.line}`, data: task })
      }
    } else rows.push({ id: Link.file(page.path), data: row.data })
  }
  if (header.type === 'task') {
    const result = executeCore(rows, context, operations)
    if (!result.successful) throw new DataviewError(result.error)
    const tasks: DvTaskResult[] = []
    collectTasks(
      evaluation,
      result.value.idMeaning,
      result.value.data.map((row) => row.data),
      [],
      tasks,
    )
    return { kind: 'task', tasks }
  }
  // Project by ordinal so repeated headings and hostile aliases never collide.
  const fields = Object.create(null) as Record<string, Field>
  if (header.type === 'table')
    header.fields.forEach((field, index) => {
      fields[index] = field.field
    })
  if (header.type === 'list' && header.format) fields.value = header.format
  if (header.type === 'calendar') {
    fields.date = header.field.field
    fields.link = Fields.indexVariable('file.link')
  }
  const result = executeCoreExtract(rows, context, operations, fields)
  if (!result.successful) throw new DataviewError(result.error)
  const { data, idMeaning } = result.value
  switch (header.type) {
    case 'table': {
      const headers = header.fields.map((col) => col.name)
      if (header.showId)
        headers.unshift(
          idMeaning.type === 'group' ? idMeaning.name : DEFAULT_QUERY_SETTINGS.tableIdColumnName,
        )
      return {
        kind: 'table',
        headers,
        rows: data.map((row) => {
          const cells = header.fields.map((_, i) => evaluation.cell(row.data[i]))
          if (header.showId) cells.unshift(evaluation.cell(row.id))
          return cells
        }),
      }
    }
    case 'list': {
      const items = data.map((row) => evaluation.cell(header.format ? row.data.value : row.id))
      if (header.format && header.showId)
        return { kind: 'list', items, ids: data.map((row) => evaluation.cell(row.id)) }
      return { kind: 'list', items }
    }
    case 'calendar': {
      const entries = []
      for (const {
        data: { date, link },
      } of data) {
        if (!Values.isDate(date) || !Values.isLink(link)) continue
        const day = date.toISODate()
        if (day) entries.push({ date: day, page: renderLink(link) })
      }
      return { kind: 'calendar', entries }
    }
  }
}
