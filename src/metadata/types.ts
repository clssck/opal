// Compact, derived metadata kept per note by the index. Deliberately NOT the
// note's text — the main-thread store stays content-light; raw content lives
// only in the worker's search cache.

export interface Heading {
  level: number
  text: string
  /** 0-based line index in the full file. */
  line: number
  slug: string
}

export interface LinkRef {
  /** Raw target as written, e.g. "Note", "folder/Note", "Note#Heading". */
  target: string
  /** Alias/display text from [[target|alias]] or [text](url). */
  display?: string
  embed: boolean
  line: number
}

export interface FileMeta {
  path: string
  /** frontmatter.title -> first H1 -> basename. */
  title: string
  frontmatter: Record<string, unknown> | null
  /** Frontmatter plus Dataview inline fields; inline fields override same-name frontmatter keys. */
  fields: Record<string, unknown>
  tags: string[]
  headings: Heading[]
  links: LinkRef[]
}

export interface SearchHit {
  path: string
  title: string
  excerpt: string
  /** [start, end) offsets within excerpt to highlight. */
  ranges: [number, number][]
  score: number
  /** 0-based line of the match (for "open at line"). */
  line: number
}

export interface BacklinkContext {
  line: number
  text: string
}

export interface Backlink {
  from: string
  title: string
  contexts: BacklinkContext[]
}

export interface TagCount {
  tag: string
  count: number
}

export type GraphMode = 'sampled' | 'full'

export interface GraphNode {
  id: string
  title: string
  degree: number
}

export interface GraphEdge {
  source: string
  target: string
}

export interface GraphBudget {
  /** Number of unique source notes considered before sampling. */
  sourceNodes: number
  /** Number of resolved, deduplicated, non-self source edges before sampling. */
  sourceEdges: number
  nodeLimit: number
  edgeLimit: number
  sampled: boolean
}

export interface GraphData {
  nodes: GraphNode[]
  edges: GraphEdge[]
  budget: GraphBudget
}

export interface IndexProgress {
  indexed: number
  total: number
  done: boolean
}

export type TaskPriority = 'highest' | 'high' | 'medium' | 'low' | 'lowest' | 'none'

export type TaskStatus = 'todo' | 'doing' | 'done' | 'cancelled'

export interface TaskItem {
  path: string
  /** 0-based source line. */
  line: number
  checked: boolean
  status: TaskStatus
  /** Display text with emoji metadata stripped. */
  text: string
  /** Raw text after the checkbox (with emoji), for fidelity. */
  raw: string
  due?: string
  done?: string
  scheduled?: string
  start?: string
  created?: string
  recurring?: string
  priority: TaskPriority
  tags: string[]
}
