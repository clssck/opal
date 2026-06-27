import type { TaskItem } from '../metadata/types'
import type {
  DvAst,
  DvBinaryOp,
  DvCell,
  DvExpr,
  DvLink,
  DvPage,
  DvResult,
  DvSortSpec,
  DvSource,
} from './types'

type Scope = Record<string, unknown>

interface Sortable<T> {
  item: T
  index: number
  scope: Scope
}

interface TaskRow {
  page: DvPage
  task: TaskItem
}

const NUMBER_VALUE = /^[+-]?(?:\d+\.?\d*|\.\d+)$/

export function evaluate(ast: DvAst, pages: readonly DvPage[]): DvResult {
  if (ast.kind === 'task') return evaluateTasks(ast, pages)

  const filtered = pages.filter(
    (page) =>
      matchesSource(ast.source, page) &&
      (!ast.where || truthy(evalExpr(ast.where, pageScope(page)))),
  )
  const sorted = sortItems(filtered, ast.sort, pageScope)
  const limited = applyLimit(sorted, ast.limit)

  if (ast.kind === 'list') {
    return {
      kind: 'list',
      items: limited.map((page) =>
        toCell(ast.expr ? projectValue(ast.expr, page, pageScope(page)) : pageLink(page)),
      ),
    }
  }

  const headers = ast.columns.map((col) => col.alias ?? exprLabel(col.expr))
  if (!ast.withoutId) headers.unshift('File')
  const rows = limited.map((page) => {
    const scope = pageScope(page)
    const cells = ast.columns.map((col) => toCell(projectValue(col.expr, page, scope)))
    return ast.withoutId ? cells : [pageLink(page), ...cells]
  })
  return { kind: 'table', headers, rows }
}

export function exprLabel(expr: DvExpr): string {
  switch (expr.type) {
    case 'literal':
      return expr.value === null ? 'null' : String(expr.value)
    case 'field':
      return expr.path.join('.')
    case 'call':
      return `${expr.name}(${expr.args.map(exprLabel).join(', ')})`
    case 'unary':
      return `${expr.op} ${exprLabel(expr.expr)}`
    case 'binary':
      return `${exprLabel(expr.left)} ${expr.op} ${exprLabel(expr.right)}`
  }
}

function evaluateTasks(ast: Extract<DvAst, { kind: 'task' }>, pages: readonly DvPage[]): DvResult {
  const rows: TaskRow[] = []
  for (const page of pages) {
    if (!matchesSource(ast.source, page)) continue
    for (const task of page.tasks) {
      if (!ast.where || truthy(evalExpr(ast.where, taskScope(page, task))))
        rows.push({ page, task })
    }
  }
  const sorted = sortItems(rows, ast.sort, (row) => taskScope(row.page, row.task))
  const limited = applyLimit(sorted, ast.limit)
  return {
    kind: 'task',
    tasks: limited.map((row) => ({ task: row.task, page: pageLink(row.page) })),
  }
}

function sortItems<T>(items: T[], specs: DvSortSpec[], scopeFor: (item: T) => Scope): T[] {
  if (specs.length === 0) return items
  return items
    .map<Sortable<T>>((item, index) => ({ item, index, scope: scopeFor(item) }))
    .sort((a, b) => compareSortRows(a, b, specs))
    .map((row) => row.item)
}

function compareSortRows<T>(a: Sortable<T>, b: Sortable<T>, specs: DvSortSpec[]): number {
  for (const spec of specs) {
    const left = evalExpr(spec.expr, a.scope)
    const right = evalExpr(spec.expr, b.scope)
    const nullOrder = compareNullsLast(left, right)
    if (nullOrder !== 0) return nullOrder
    const cmp = compareKnown(left, right)
    if (cmp !== 0) return spec.direction === 'desc' ? -cmp : cmp
  }
  return a.index - b.index
}

function compareNullsLast(left: unknown, right: unknown): number {
  const aNull = left === null || left === undefined
  const bNull = right === null || right === undefined
  if (aNull && bNull) return 0
  if (aNull) return 1
  if (bNull) return -1
  return 0
}

function applyLimit<T>(items: T[], limit: number | undefined): T[] {
  return limit === undefined ? items : items.slice(0, limit)
}

function projectValue(expr: DvExpr, page: DvPage, scope: Scope): unknown {
  return isFieldPath(expr, ['file', 'link']) ? pageLink(page) : evalExpr(expr, scope)
}

function evalExpr(expr: DvExpr, scope: Scope): unknown {
  switch (expr.type) {
    case 'literal':
      return expr.value
    case 'field':
      return resolvePath(scope, expr.path)
    case 'call':
      return evalCall(expr.name, expr.args, scope)
    case 'unary':
      return !truthy(evalExpr(expr.expr, scope))
    case 'binary':
      return evalBinary(expr.op, expr.left, expr.right, scope)
  }
}

function evalCall(_name: 'contains', args: DvExpr[], scope: Scope): boolean {
  const haystack = evalExpr(args[0], scope)
  const needle = evalExpr(args[1], scope)
  if (Array.isArray(haystack)) return haystack.some((item) => valuesEqual(item, needle))
  const scalar = scalarValue(haystack)
  if (typeof scalar === 'string') return scalar.includes(String(scalarValue(needle) ?? ''))
  return false
}

function evalBinary(op: DvBinaryOp, leftExpr: DvExpr, rightExpr: DvExpr, scope: Scope): boolean {
  if (op === 'and') return truthy(evalExpr(leftExpr, scope)) && truthy(evalExpr(rightExpr, scope))
  if (op === 'or') return truthy(evalExpr(leftExpr, scope)) || truthy(evalExpr(rightExpr, scope))

  const left = evalExpr(leftExpr, scope)
  const right = evalExpr(rightExpr, scope)
  if (op === '=') return valuesEqual(left, right)
  if (op === '!=') return !valuesEqual(left, right)
  const nullOrder = compareNullsLast(left, right)
  if (nullOrder !== 0) return false
  const cmp = compareKnown(left, right)
  if (op === '>') return cmp > 0
  if (op === '<') return cmp < 0
  if (op === '>=') return cmp >= 0
  return cmp <= 0
}

function resolvePath(root: unknown, path: readonly string[]): unknown {
  let current = root
  for (const part of path) {
    if (current === null || current === undefined) return null
    if (Array.isArray(current) && /^\d+$/.test(part)) {
      current = current[Number(part)]
      continue
    }
    if (typeof current !== 'object') return null
    const exact = Object.hasOwn(current, part) ? part : undefined
    const key =
      exact ??
      Object.keys(current).find((candidate) => candidate.toLowerCase() === part.toLowerCase())
    if (key === undefined) return null
    current = Reflect.get(current, key)
  }
  return current ?? null
}

function pageScope(page: DvPage): Scope {
  return { ...page.fields, file: fileObject(page) }
}

function taskScope(page: DvPage, task: TaskItem): Scope {
  return { ...page.fields, ...task, task, file: fileObject(page) }
}

function fileObject(page: DvPage): Scope {
  return {
    name: page.name,
    path: page.path,
    link: page.link,
    folder: page.folder,
    tags: page.tags,
    tasks: page.tasks,
  }
}

function pageLink(page: DvPage): DvLink {
  return { kind: 'link', path: page.path, target: page.link, label: page.name }
}

function matchesSource(source: DvSource | undefined, page: DvPage): boolean {
  if (!source) return true
  switch (source.type) {
    case 'tag':
      return hasTag(page, source.tag)
    case 'folder':
      return inFolder(page, source.folder)
    case 'not':
      return !matchesSource(source.source, page)
    case 'binary':
      return source.op === 'and'
        ? matchesSource(source.left, page) && matchesSource(source.right, page)
        : matchesSource(source.left, page) || matchesSource(source.right, page)
  }
}

function hasTag(page: DvPage, tag: string): boolean {
  const wanted = tag.replace(/^#/, '').toLowerCase()
  return page.tags.some((value) => {
    const current = value.replace(/^#/, '').toLowerCase()
    return current === wanted || current.startsWith(`${wanted}/`)
  })
}

function inFolder(page: DvPage, folder: string): boolean {
  const wanted = normalizeFolder(folder)
  if (wanted === '') return page.folder === ''
  const current = normalizeFolder(page.folder)
  return current === wanted || current.startsWith(`${wanted}/`)
}

function normalizeFolder(folder: string): string {
  return folder.replace(/^\/+|\/+$/g, '').toLowerCase()
}

function truthy(value: unknown): boolean {
  if (value === null || value === undefined) return false
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value)
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return true
}

function valuesEqual(left: unknown, right: unknown): boolean {
  const a = comparableValue(left)
  const b = comparableValue(right)
  if (typeof a === 'number' && typeof b === 'number') return Object.is(a, b)
  return a === b
}

function compareKnown(left: unknown, right: unknown): number {
  const a = comparableValue(left)
  const b = comparableValue(right)
  if (typeof a === 'number' && typeof b === 'number') return a - b
  return String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' })
}

function comparableValue(value: unknown): unknown {
  const scalar = scalarValue(value)
  if (scalar instanceof Date) return scalar.toISOString()
  if (typeof scalar === 'number') return scalar
  if (typeof scalar === 'string') {
    const trimmed = scalar.trim()
    return NUMBER_VALUE.test(trimmed) ? Number(trimmed) : trimmed
  }
  if (typeof scalar === 'boolean') return scalar ? 1 : 0
  return scalar
}

function scalarValue(value: unknown): unknown {
  return isDvLink(value) ? value.target : value
}

function toCell(value: unknown): DvCell {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  )
    return value
  if (isDvLink(value)) return value
  if (Array.isArray(value)) return value.map(toCell)
  if (value instanceof Date) return value.toISOString()
  if (isRecord(value)) return value
  return String(value)
}

function isDvLink(value: unknown): value is DvLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    value.kind === 'link' &&
    'path' in value &&
    typeof value.path === 'string' &&
    'target' in value &&
    typeof value.target === 'string' &&
    'label' in value &&
    typeof value.label === 'string'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isFieldPath(expr: DvExpr, path: readonly string[]): boolean {
  return (
    expr.type === 'field' &&
    expr.path.length === path.length &&
    expr.path.every((part, i) => part.toLowerCase() === path[i])
  )
}
