import type { GraphSourceLink, GraphSourceNote } from '../../src/metadata/graph'

export interface SyntheticGraphOptions {
  seed: number
  nodeCount: number
  edgeCount: number
}

export interface SyntheticGraphFixture {
  notes: GraphSourceNote[]
  links: GraphSourceLink[]
}

/** Builds an exact-size undirected topology while varying raw link direction by seed. */
export function syntheticGraphFixture({
  seed,
  nodeCount,
  edgeCount,
}: SyntheticGraphOptions): SyntheticGraphFixture {
  if (!Number.isInteger(nodeCount) || nodeCount < 0)
    throw new RangeError('nodeCount must be a non-negative integer')
  if (!Number.isInteger(edgeCount) || edgeCount < 0)
    throw new RangeError('edgeCount must be a non-negative integer')

  const possibleEdges = (nodeCount * (nodeCount - 1)) / 2
  if (edgeCount > possibleEdges) {
    throw new RangeError(`edgeCount cannot exceed ${possibleEdges} for ${nodeCount} nodes`)
  }

  const width = Math.max(1, String(Math.max(0, nodeCount - 1)).length)
  const notes = Array.from({ length: nodeCount }, (_, index) => {
    const id = String(index).padStart(width, '0')
    return { path: `notes/n-${id}.md`, title: `Note ${id}` }
  })

  let state = seed | 0 || 0x6d2b79f5
  const nextIndex = (): number => {
    state ^= state << 13
    state ^= state >>> 17
    state ^= state << 5
    return (state >>> 0) % nodeCount
  }

  const links: GraphSourceLink[] = []
  const seen = new Set<string>()
  while (links.length < edgeCount) {
    const first = nextIndex()
    const second = nextIndex()
    if (first === second) continue

    const low = Math.min(first, second)
    const high = Math.max(first, second)
    const key = `${low}\u0000${high}`
    if (seen.has(key)) continue
    seen.add(key)

    const forward = (state & 1) === 0
    const source = forward ? low : high
    const target = forward ? high : low
    links.push({ source: notes[source].path, target: notes[target].path })
  }

  return { notes, links }
}
