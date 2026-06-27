import type { TaskItem } from '../metadata/types'

export class DataviewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataviewError'
  }
}

export interface DvPage {
  path: string
  /** Basename without extension. */
  name: string
  folder: string
  /** Vault path without the trailing .md extension. */
  link: string
  tags: string[]
  fields: Record<string, unknown>
  tasks: TaskItem[]
}

export type DvLiteral = string | number | boolean | null
export type DvBinaryOp = 'and' | 'or' | '=' | '!=' | '>' | '<' | '>=' | '<='

export type DvExpr =
  | { type: 'literal'; value: DvLiteral }
  | { type: 'field'; path: string[] }
  | { type: 'call'; name: 'contains'; args: DvExpr[] }
  | { type: 'unary'; op: 'not'; expr: DvExpr }
  | { type: 'binary'; op: DvBinaryOp; left: DvExpr; right: DvExpr }

export type DvSource =
  | { type: 'tag'; tag: string }
  | { type: 'folder'; folder: string }
  | { type: 'not'; source: DvSource }
  | { type: 'binary'; op: 'and' | 'or'; left: DvSource; right: DvSource }

export interface DvSortSpec {
  expr: DvExpr
  direction: 'asc' | 'desc'
}

export interface DvTableColumn {
  expr: DvExpr
  alias?: string
}

interface DvQueryBase {
  source?: DvSource
  where?: DvExpr
  sort: DvSortSpec[]
  limit?: number
}

export interface DvTableQuery extends DvQueryBase {
  kind: 'table'
  withoutId: boolean
  columns: DvTableColumn[]
}

export interface DvListQuery extends DvQueryBase {
  kind: 'list'
  expr?: DvExpr
}

export interface DvTaskQuery extends DvQueryBase {
  kind: 'task'
}

export type DvAst = DvTableQuery | DvListQuery | DvTaskQuery

export interface DvLink {
  kind: 'link'
  path: string
  target: string
  label: string
}

export type DvCell = DvLiteral | DvLink | DvCell[] | Record<string, unknown>

export interface DvTaskResult {
  task: TaskItem
  page: DvLink
}

export type DvResult =
  | { kind: 'table'; headers: string[]; rows: DvCell[][] }
  | { kind: 'list'; items: DvCell[] }
  | { kind: 'task'; tasks: DvTaskResult[] }
