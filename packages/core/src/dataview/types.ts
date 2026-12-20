import type { TaskItem } from '../tasks'
import type { Query } from './vendor/query/query'

export class DataviewError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'DataviewError'
  }
}

interface DvPosition {
  line: number
  col: number
  offset: number
}

/** Structured-cloneable list metadata. Links between items use source lines. */
export interface DvListItem {
  line: number
  lineCount: number
  parent?: number
  section?: string
  blockId?: string
  symbol: string
  text: string
  raw?: string
  status?: string
  tags: string[]
  outlinks?: { target: string; display?: string }[]
  inline?: Record<string, string[]>
  position?: { start: DvPosition; end: DvPosition }
}

export interface DvPage {
  path: string
  name: string
  folder: string
  /** Vault path without the trailing .md extension. */
  link: string
  tags: string[]
  fields: Record<string, unknown>
  tasks: TaskItem[]
  ctime?: number
  mtime?: number
  size?: number
  starred?: boolean
  outlinks?: string[]
  frontmatter?: Record<string, unknown>
  lists?: DvListItem[]
  inline?: Record<string, string[]>
  /** CSV inputs are only visible through an explicit csv() source. */
  csv?: Record<string, string>[]
}

export type DvAst = Query

export interface DvLink {
  kind: 'link'
  embed?: boolean
  path: string
  target: string
  label: string
}

export interface DvExternal {
  kind: 'external'
  url: string
  label: string
}

export interface DvProgress {
  kind: 'progress'
  value: number
  max: number
}

export type DvCell =
  | string
  | number
  | boolean
  | null
  | DvLink
  | DvExternal
  | DvProgress
  | DvCell[]
  | Record<string, unknown>

export type DvTaskPart =
  string | DvLink | DvExternal | { tag: 'strong' | 'em' | 's' | 'code'; children: DvTaskPart[] }

export interface DvTaskBullet {
  text: string
  parts?: DvTaskPart[]
  children?: (DvTaskResult | DvTaskBullet)[]
}

export interface DvTaskResult {
  task: TaskItem & { marker?: string }
  parts?: DvTaskPart[]
  page: DvLink
  groups?: DvCell[]
  children?: (DvTaskResult | DvTaskBullet)[]
}

export interface DvCalendarEntry {
  date: string
  page: DvLink
}

export type DvResult =
  | { kind: 'table'; headers: string[]; rows: DvCell[][] }
  | { kind: 'list'; items: DvCell[]; ids?: DvCell[] }
  | { kind: 'task'; tasks: DvTaskResult[] }
  | { kind: 'calendar'; entries: DvCalendarEntry[] }
