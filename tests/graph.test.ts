import { describe, expect, it } from 'vitest'
import {
  GRAPH_BUDGET,
  type GraphSourceLink,
  type GraphSourceNote,
  selectGraph,
} from '../src/metadata/graph'
import { syntheticGraphFixture } from './fixtures/graph'

function shuffled<T>(values: readonly T[], seed: number): T[] {
  const result = [...values]
  let state = seed | 0
  for (let index = result.length - 1; index > 0; index--) {
    state = Math.imul(state ^ (state >>> 15), 1 | state)
    state ^= state + Math.imul(state ^ (state >>> 7), 61 | state)
    const swapIndex = ((state ^ (state >>> 14)) >>> 0) % (index + 1)
    ;[result[index], result[swapIndex]] = [result[swapIndex], result[index]]
  }
  return result
}

describe('selectGraph', () => {
  it('is deterministic under shuffled notes and links, including ambiguous basename resolution', () => {
    const notes: GraphSourceNote[] = [
      { path: 'Root.md', title: 'Root' },
      { path: 'left/Same.md', title: 'Left same' },
      { path: 'also/Same.md', title: 'Also same' },
      { path: 'Tail.md', title: 'Tail' },
    ]
    const links: GraphSourceLink[] = [
      { source: 'Root.md', target: 'Same' },
      { source: 'Root.md', target: 'Tail' },
      { source: 'Tail.md', target: 'Root' },
    ]

    const expected = selectGraph(notes, links)
    for (let seed = 1; seed <= 12; seed++) {
      expect(selectGraph(shuffled(notes, seed), shuffled(links, seed * 17))).toEqual(expected)
    }

    expect(expected.edges).toEqual([
      { source: 'Root.md', target: 'Tail.md' },
      { source: 'Root.md', target: 'also/Same.md' },
    ])
  })

  it('resolves targets and drops duplicates, self-links, unresolved links, and invalid sources', () => {
    const notes: GraphSourceNote[] = [
      { path: 'Alpha.md', title: 'Alpha' },
      { path: 'folder/Beta.md', title: 'Beta' },
      { path: 'Gamma.md', title: 'Gamma' },
    ]
    const links: GraphSourceLink[] = [
      { source: 'Alpha.md', target: 'Beta#Details' },
      { source: 'folder/Beta.md', target: 'Alpha.md' },
      { source: 'Alpha.md', target: './Alpha.md' },
      { source: 'Alpha.md', target: 'Missing' },
      { source: 'not-a-note.md', target: 'Alpha' },
    ]

    expect(selectGraph(notes, links)).toEqual({
      nodes: [
        { id: 'Alpha.md', title: 'Alpha', degree: 1 },
        { id: 'Gamma.md', title: 'Gamma', degree: 0 },
        { id: 'folder/Beta.md', title: 'Beta', degree: 1 },
      ],
      edges: [{ source: 'Alpha.md', target: 'folder/Beta.md' }],
      budget: {
        sourceNodes: 3,
        sourceEdges: 1,
        ...GRAPH_BUDGET,
        sampled: false,
      },
    })
  })

  it('ranks nodes by full-topology degree before sampling and emits an induced graph', () => {
    const notes = ['A', 'B', 'C', 'D', 'E'].map((id) => ({ path: `${id}.md`, title: id }))
    const links = ['B', 'C', 'D', 'E'].map((target) => ({ source: 'A.md', target }))

    const graph = selectGraph(notes, links, 'sampled', { nodeLimit: 2, edgeLimit: 10 })

    expect(graph.nodes).toEqual([
      { id: 'A.md', title: 'A', degree: 4 },
      { id: 'B.md', title: 'B', degree: 1 },
    ])
    expect(graph.edges).toEqual([{ source: 'A.md', target: 'B.md' }])
    expect(graph.budget).toEqual({
      sourceNodes: 5,
      sourceEdges: 4,
      nodeLimit: 2,
      edgeLimit: 10,
      sampled: true,
    })
  })

  it('uses lexical ties for node and edge selection and canonicalizes every edge', () => {
    const notes = ['D', 'C', 'B', 'A'].map((id) => ({ path: `${id}.md`, title: id }))
    const links: GraphSourceLink[] = []
    for (let left = 0; left < notes.length; left++) {
      for (let right = left + 1; right < notes.length; right++) {
        links.push({ source: notes[left].path, target: notes[right].path })
      }
    }

    const graph = selectGraph(notes, links, 'sampled', { nodeLimit: 4, edgeLimit: 2 })

    expect(graph.nodes.map((node) => node.id)).toEqual(['A.md', 'B.md', 'C.md', 'D.md'])
    expect(graph.edges).toEqual([
      { source: 'A.md', target: 'B.md' },
      { source: 'A.md', target: 'C.md' },
    ])
    expect(graph.edges.every((edge) => edge.source < edge.target)).toBe(true)
  })

  it('enforces the canonical caps with truthful source metadata and valid endpoints', () => {
    const fixture = syntheticGraphFixture({ seed: 0x5eed, nodeCount: 900, edgeCount: 4000 })
    const graph = selectGraph(fixture.notes, fixture.links)
    const nodeIds = new Set(graph.nodes.map((node) => node.id))

    expect(graph.nodes).toHaveLength(GRAPH_BUDGET.nodeLimit)
    expect(graph.edges).toHaveLength(GRAPH_BUDGET.edgeLimit)
    expect(graph.budget).toEqual({
      sourceNodes: 900,
      sourceEdges: 4000,
      ...GRAPH_BUDGET,
      sampled: true,
    })
    expect(
      graph.edges.every(
        (edge) => edge.source < edge.target && nodeIds.has(edge.source) && nodeIds.has(edge.target),
      ),
    ).toBe(true)
  })

  it('returns every eligible node and edge in explicit full mode, including sampled omissions', () => {
    const fixture = syntheticGraphFixture({ seed: 0x5eed, nodeCount: 900, edgeCount: 4000 })
    const sampled = selectGraph(fixture.notes, fixture.links)
    const full = selectGraph(fixture.notes, fixture.links, 'full')
    const sampledNodeIds = new Set(sampled.nodes.map((node) => node.id))
    const sampledEdges = new Set(sampled.edges.map((edge) => `${edge.source}\u0000${edge.target}`))

    expect(full.nodes).toHaveLength(900)
    expect(full.edges).toHaveLength(4000)
    expect(full.budget).toEqual({
      sourceNodes: 900,
      sourceEdges: 4000,
      ...GRAPH_BUDGET,
      sampled: false,
    })
    expect(selectGraph(shuffled(fixture.notes, 23), shuffled(fixture.links, 41), 'full')).toEqual(
      full,
    )
    expect(full.nodes.some((node) => !sampledNodeIds.has(node.id))).toBe(true)
    expect(full.edges.some((edge) => !sampledEdges.has(`${edge.source}\u0000${edge.target}`))).toBe(
      true,
    )
    expect(full.nodes.map((node) => node.id)).toEqual([...full.nodes].map((node) => node.id).sort())
    expect(full.edges).toEqual(
      [...full.edges].sort(
        (a, b) => a.source.localeCompare(b.source) || a.target.localeCompare(b.target),
      ),
    )
  })
})
