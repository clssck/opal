import {
  createWaypointMembershipState,
  pendingWaypointReads,
  reduceWaypointMembership,
  type WaypointMembershipState,
  waypointCandidateForPath,
  winningWaypointCandidate,
} from '@opal/core/waypoint-membership'
import { describe, expect, it } from 'bun:test'

const generation = 7
function applyCandidateResult(
  state: WaypointMembershipState,
  path: string,
  hasWaypoint: boolean,
): WaypointMembershipState {
  const identity = waypointCandidateForPath(path)
  if (!identity) throw new Error(`Not a waypoint candidate: ${path}`)
  const candidates = state.candidates.get(identity.folderPath)
  const candidate = identity.priority === 'named-note' ? candidates?.namedNote : candidates?.index
  if (!candidate) throw new Error(`Missing waypoint candidate: ${path}`)
  return reduceWaypointMembership(state, {
    type: 'candidate-result',
    path,
    hasWaypoint,
    generation: state.generation,
    revision: candidate.revision,
  })
}

describe('waypoint candidate identity', () => {
  it('accepts only root index and nested named-note/index candidates', () => {
    expect(waypointCandidateForPath('index.md')).toEqual({ folderPath: '', priority: 'index' })
    expect(waypointCandidateForPath('Area/Area.md')).toEqual({
      folderPath: 'Area',
      priority: 'named-note',
    })
    expect(waypointCandidateForPath('Area/index.md')).toEqual({
      folderPath: 'Area',
      priority: 'index',
    })
    expect(waypointCandidateForPath('Area/Other.md')).toBeNull()
    expect(waypointCandidateForPath('Area.md')).toBeNull()
  })
})

describe('incremental waypoint membership', () => {
  it('gives a named folder note priority and falls back to index on delete', () => {
    let state = createWaypointMembershipState(generation)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'Area/index.md',
      generation,
    })
    const [indexRead] = pendingWaypointReads(state)
    expect(indexRead).toMatchObject({
      path: 'Area/index.md',
      folderPath: 'Area',
      generation,
    })
    expect(indexRead?.revision).toBeGreaterThan(0)
    state = applyCandidateResult(state, 'Area/index.md', true)
    expect(state.folders.has('Area')).toBe(true)

    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'Area/Area.md',
      generation,
    })
    expect(state.folders.has('Area')).toBe(false)
    expect(pendingWaypointReads(state)[0]?.path).toBe('Area/Area.md')
    state = applyCandidateResult(state, 'Area/Area.md', false)
    expect(state.folders.has('Area')).toBe(false)
    expect(winningWaypointCandidate(state.candidates.get('Area'))?.priority).toBe('named-note')

    state = reduceWaypointMembership(state, {
      type: 'delete',
      path: 'Area/Area.md',
      generation,
    })
    expect(state.folders.has('Area')).toBe(true)
    expect(winningWaypointCandidate(state.candidates.get('Area'))?.path).toBe('Area/index.md')
  })

  it('never promotes an index discovered after the named note', () => {
    let state = createWaypointMembershipState(generation)
    for (const path of ['Area/Area.md', 'Area/index.md']) {
      state = reduceWaypointMembership(state, { type: 'candidate-upsert', path, generation })
    }
    expect(pendingWaypointReads(state).map(({ path }) => path)).toEqual(['Area/Area.md'])
    state = applyCandidateResult(state, 'Area/index.md', true)
    state = applyCandidateResult(state, 'Area/Area.md', false)
    expect(state.folders.has('Area')).toBe(false)
    expect(winningWaypointCandidate(state.candidates.get('Area'))?.path).toBe('Area/Area.md')
  })

  it('toggles membership from fresh content and transfers status through a rename', () => {
    let state = createWaypointMembershipState(generation)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'Area/Area.md',
      generation,
    })
    state = applyCandidateResult(state, 'Area/Area.md', true)
    expect(state.folders.has('Area')).toBe(true)
    state = applyCandidateResult(state, 'Area/Area.md', false)
    expect(state.folders.has('Area')).toBe(false)

    state = applyCandidateResult(state, 'Area/Area.md', true)
    state = reduceWaypointMembership(state, {
      type: 'rename',
      from: 'Area/Area.md',
      to: 'Archive/Archive.md',
      generation,
    })
    expect(state.folders.has('Area')).toBe(false)
    expect(state.folders.has('Archive')).toBe(true)
  })
  it('rebases index candidates on folder rename and clears descendants on folder delete', () => {
    let state = createWaypointMembershipState(generation)
    for (const path of ['Area/index.md', 'Area/Sub/index.md']) {
      state = reduceWaypointMembership(state, {
        type: 'candidate-upsert',
        path,
        generation,
      })
      state = applyCandidateResult(state, path, true)
    }
    state = reduceWaypointMembership(state, {
      type: 'rename',
      from: 'Area',
      to: 'Archive',
      generation,
    })
    expect([...state.folders].sort()).toEqual(['Archive', 'Archive/Sub'])
    expect(pendingWaypointReads(state)).toEqual([])
    state = reduceWaypointMembership(state, {
      type: 'delete',
      path: 'Archive',
      generation,
    })
    expect(state.folders.size).toBe(0)
    expect(state.candidates.size).toBe(0)
  })

  it('suppresses stale generation results and results for deleted candidates', () => {
    let state = createWaypointMembershipState(generation)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'index.md',
      generation,
    })
    const staleRevision = pendingWaypointReads(state)[0]?.revision
    if (!staleRevision) throw new Error('missing pending read')
    const same = reduceWaypointMembership(state, {
      type: 'candidate-result',
      path: 'index.md',
      hasWaypoint: true,
      generation: generation - 1,
      revision: staleRevision,
    })
    expect(same).toBe(state)
    expect(same.folders.has('')).toBe(false)

    state = reduceWaypointMembership(state, { type: 'delete', path: 'index.md', generation })
    state = reduceWaypointMembership(state, {
      type: 'candidate-result',
      path: 'index.md',
      hasWaypoint: true,
      generation,
      revision: staleRevision,
    })
    expect(state.folders.has('')).toBe(false)
    expect(state.candidates.size).toBe(0)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'index.md',
      generation,
    })
    const freshRevision = pendingWaypointReads(state)[0]?.revision
    expect(freshRevision).toBeGreaterThan(staleRevision)
    state = applyCandidateResult(state, 'index.md', true)
    state = reduceWaypointMembership(state, {
      type: 'candidate-result',
      path: 'index.md',
      hasWaypoint: false,
      generation,
      revision: staleRevision,
    })
    expect(state.folders.has('')).toBe(true)
  })

  it('ignores a stale read when the same pending candidate is upserted again', () => {
    const upsert = { type: 'candidate-upsert', path: 'index.md', generation } as const
    const pending = reduceWaypointMembership(createWaypointMembershipState(generation), upsert)
    const [stale] = pendingWaypointReads(pending)
    if (!stale) throw new Error('missing pending read')
    let fresh = reduceWaypointMembership(pending, upsert)
    const [replacement] = pendingWaypointReads(fresh)
    expect(replacement?.revision).toBeGreaterThan(stale.revision)

    fresh = applyCandidateResult(fresh, 'index.md', false)
    const replay = reduceWaypointMembership(fresh, {
      type: 'candidate-result',
      path: 'index.md',
      hasWaypoint: true,
      generation,
      revision: stale.revision,
    })
    expect(replay).toBe(fresh)
    expect(replay.folders.has('')).toBe(false)
  })

  it('resets all partial membership when the discovery generation changes', () => {
    let state = createWaypointMembershipState(generation)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'index.md',
      generation,
    })
    state = reduceWaypointMembership(state, { type: 'reset', generation: generation + 1 })
    expect(state.generation).toBe(generation + 1)
    expect(state.candidates.size).toBe(0)
    expect(state.folders.size).toBe(0)
    state = reduceWaypointMembership(state, {
      type: 'candidate-upsert',
      path: 'index.md',
      generation: generation + 1,
    })
    const current = state
    state = reduceWaypointMembership(state, { type: 'reset', generation })
    expect(state).toBe(current)
    expect(state.generation).toBe(generation + 1)
    expect(pendingWaypointReads(state)).toHaveLength(1)
  })
})
