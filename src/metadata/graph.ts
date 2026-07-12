import { buildResolveIndex, resolveLink } from './resolve'
import type { GraphData, GraphEdge, GraphMode, GraphNode } from './types'

export interface GraphSourceNote {
  path: string
  title: string
}

export interface GraphSourceLink {
  source: string
  target: string
}

export interface GraphLimits {
  nodeLimit: number
  edgeLimit: number
}

export const GRAPH_BUDGET = {
  nodeLimit: 800,
  edgeLimit: 2500,
} as const satisfies GraphLimits

function lexical(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function canonicalEdge(a: string, b: string): GraphEdge {
  return lexical(a, b) < 0 ? { source: a, target: b } : { source: b, target: a }
}

function uniqueNotes(notes: readonly GraphSourceNote[]): GraphSourceNote[] {
  const ordered = [...notes].sort((a, b) => lexical(a.path, b.path) || lexical(a.title, b.title))
  const unique: GraphSourceNote[] = []
  for (const note of ordered) {
    if (unique.at(-1)?.path !== note.path) unique.push(note)
  }
  return unique
}

/**
 * Resolves raw note links into a deterministic graph payload. Sampled mode
 * applies the canonical budget; full mode deliberately bypasses it.
 *
 * Degrees and source counts describe the complete resolved topology. Sampled
 * node and edge limits are applied only after that topology has been built, so
 * sampling cannot make a retained node appear less connected than it is in the
 * source.
 */
export function selectGraph(
  notes: readonly GraphSourceNote[],
  rawLinks: readonly GraphSourceLink[],
  mode: GraphMode = 'sampled',
  limits: GraphLimits = GRAPH_BUDGET,
): GraphData {
  const sourceNotes = uniqueNotes(notes)
  const noteIds = new Set(sourceNotes.map((note) => note.path))
  const resolveIndex = buildResolveIndex(sourceNotes.map((note) => note.path))
  const fullEdges = new Map<string, GraphEdge>()

  for (const link of rawLinks) {
    if (!noteIds.has(link.source)) continue
    const target = resolveLink(link.target, resolveIndex, link.source)
    if (!target || target === link.source) continue

    const edge = canonicalEdge(link.source, target)
    fullEdges.set(`${edge.source}\u0000${edge.target}`, edge)
  }

  const degree = new Map<string, number>()
  for (const edge of fullEdges.values()) {
    degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1)
    degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1)
  }

  const allNodes: GraphNode[] = sourceNotes.map((note) => ({
    id: note.path,
    title: note.title,
    degree: degree.get(note.path) ?? 0,
  }))
  const nodes =
    mode === 'full'
      ? allNodes
      : allNodes
          .sort((a, b) => b.degree - a.degree || lexical(a.id, b.id))
          .slice(0, limits.nodeLimit)
          .sort((a, b) => lexical(a.id, b.id))
  const selectedIds = mode === 'full' ? noteIds : new Set(nodes.map((node) => node.id))

  const eligibleEdges = [...fullEdges.values()].filter(
    (edge) => selectedIds.has(edge.source) && selectedIds.has(edge.target),
  )
  const edges =
    mode === 'full'
      ? eligibleEdges.sort((a, b) => lexical(a.source, b.source) || lexical(a.target, b.target))
      : eligibleEdges
          .sort(
            (a, b) =>
              (degree.get(b.source) ?? 0) +
                (degree.get(b.target) ?? 0) -
                ((degree.get(a.source) ?? 0) + (degree.get(a.target) ?? 0)) ||
              lexical(a.source, b.source) ||
              lexical(a.target, b.target),
          )
          .slice(0, limits.edgeLimit)
          .sort((a, b) => lexical(a.source, b.source) || lexical(a.target, b.target))

  const sourceNodes = sourceNotes.length
  const sourceEdges = fullEdges.size
  return {
    nodes,
    edges,
    budget: {
      sourceNodes,
      sourceEdges,
      nodeLimit: limits.nodeLimit,
      edgeLimit: limits.edgeLimit,
      sampled: nodes.length < sourceNodes || edges.length < sourceEdges,
    },
  }
}
