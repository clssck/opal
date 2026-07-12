import { describe, expect, it } from 'vitest'
import { syntheticGraphFixture } from './fixtures/graph'

describe('syntheticGraphFixture', () => {
  it('reproduces the same exact-size fixture from the same seed', () => {
    const options = { seed: 1729, nodeCount: 80, edgeCount: 240 }
    const first = syntheticGraphFixture(options)
    const second = syntheticGraphFixture(options)

    expect(second).toEqual(first)
    expect(first.notes).toHaveLength(options.nodeCount)
    expect(first.links).toHaveLength(options.edgeCount)

    const noteIds = new Set(first.notes.map((note) => note.path))
    const canonicalEdges = new Set(
      first.links.map(({ source, target }) =>
        source < target ? `${source}\u0000${target}` : `${target}\u0000${source}`,
      ),
    )
    expect(canonicalEdges.size).toBe(options.edgeCount)
    expect(
      first.links.every(
        ({ source, target }) => source !== target && noteIds.has(source) && noteIds.has(target),
      ),
    ).toBe(true)
  })

  it('changes topology when the seed changes', () => {
    const options = { nodeCount: 40, edgeCount: 100 }

    expect(syntheticGraphFixture({ ...options, seed: 1 }).links).not.toEqual(
      syntheticGraphFixture({ ...options, seed: 2 }).links,
    )
  })

  it('rejects impossible fixture sizes', () => {
    expect(() => syntheticGraphFixture({ seed: 1, nodeCount: 3, edgeCount: 4 })).toThrow(
      'edgeCount cannot exceed 3 for 3 nodes',
    )
  })
})
