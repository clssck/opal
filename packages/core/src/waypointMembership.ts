export type WaypointCandidateStatus = 'pending' | 'waypoint' | 'plain' | 'unknown'

export interface WaypointCandidate {
  path: string
  priority: 'named-note' | 'index'
  status: WaypointCandidateStatus
  revision: number
}

export interface WaypointFolderCandidates {
  namedNote?: WaypointCandidate
  index?: WaypointCandidate
}

export interface WaypointMembershipState {
  generation: number
  nextRevision: number
  candidates: ReadonlyMap<string, WaypointFolderCandidates>
  folders: ReadonlySet<string>
}

export type WaypointMembershipTransition =
  | { type: 'reset'; generation: number }
  | { type: 'candidate-upsert'; path: string; generation: number }
  | {
      type: 'candidate-result'
      path: string
      hasWaypoint: boolean
      generation: number
      revision: number
    }
  | {
      type: 'candidate-error'
      path: string
      generation: number
      revision: number
    }
  | { type: 'delete'; path: string; generation: number }
  | { type: 'rename'; from: string; to: string; generation: number }

export interface PendingWaypointRead {
  path: string
  folderPath: string
  generation: number
  revision: number
}

export function createWaypointMembershipState(generation = 0): WaypointMembershipState {
  return { generation, nextRevision: 0, candidates: new Map(), folders: new Set() }
}

export function waypointCandidateForPath(
  path: string,
): { folderPath: string; priority: WaypointCandidate['priority'] } | null {
  const slash = path.lastIndexOf('/')
  const folderPath = slash === -1 ? '' : path.slice(0, slash)
  const filename = path.slice(slash + 1)
  if (!folderPath) {
    return filename === 'index.md' ? { folderPath: '', priority: 'index' } : null
  }
  if (filename === `${folderPath.slice(folderPath.lastIndexOf('/') + 1)}.md`) {
    return { folderPath, priority: 'named-note' }
  }
  return filename === 'index.md' ? { folderPath, priority: 'index' } : null
}

export function winningWaypointCandidate(
  candidates: WaypointFolderCandidates | undefined,
): WaypointCandidate | null {
  return candidates?.namedNote ?? candidates?.index ?? null
}

function withFolderMembership(
  state: WaypointMembershipState,
  folderPath: string,
  candidates: WaypointFolderCandidates | undefined,
  nextCandidates: ReadonlyMap<string, WaypointFolderCandidates>,
): WaypointMembershipState {
  const folders = new Set(state.folders)
  if (winningWaypointCandidate(candidates)?.status === 'waypoint') folders.add(folderPath)
  else folders.delete(folderPath)
  return { ...state, candidates: nextCandidates, folders }
}

function upsertCandidate(
  state: WaypointMembershipState,
  path: string,
  status: WaypointCandidateStatus = 'pending',
): WaypointMembershipState {
  const identity = waypointCandidateForPath(path)
  if (!identity) return state
  const current = state.candidates.get(identity.folderPath) ?? {}
  const slot = identity.priority === 'named-note' ? 'namedNote' : 'index'
  const existing = current[slot]
  // An upsert can supersede an in-flight read even while the slot is pending.
  if (status !== 'pending' && existing?.path === path && existing.status === status) return state
  const revision = state.nextRevision + 1
  const folderCandidates = {
    ...current,
    [slot]: { path, priority: identity.priority, status, revision },
  }
  const candidates = new Map(state.candidates)
  candidates.set(identity.folderPath, folderCandidates)
  return withFolderMembership(
    { ...state, nextRevision: revision },
    identity.folderPath,
    folderCandidates,
    candidates,
  )
}

function deleteCandidate(state: WaypointMembershipState, path: string): WaypointMembershipState {
  const identity = waypointCandidateForPath(path)
  if (!identity) return state
  const current = state.candidates.get(identity.folderPath)
  if (!current) return state
  const slot = identity.priority === 'named-note' ? 'namedNote' : 'index'
  if (current[slot]?.path !== path) return state
  const folderCandidates = { ...current }
  delete folderCandidates[slot]
  const candidates = new Map(state.candidates)
  if (!folderCandidates.namedNote && !folderCandidates.index) candidates.delete(identity.folderPath)
  else candidates.set(identity.folderPath, folderCandidates)
  return withFolderMembership(state, identity.folderPath, folderCandidates, candidates)
}

export function reduceWaypointMembership(
  state: WaypointMembershipState,
  transition: WaypointMembershipTransition,
): WaypointMembershipState {
  if (transition.type === 'reset') {
    return transition.generation < state.generation
      ? state
      : createWaypointMembershipState(transition.generation)
  }
  if (transition.generation !== state.generation) return state
  switch (transition.type) {
    case 'candidate-upsert':
      return upsertCandidate(state, transition.path)
    case 'delete':
      return candidatesWithin(state, transition.path).reduce(
        (next, candidate) => deleteCandidate(next, candidate.path),
        state,
      )
    case 'rename':
      return renameCandidates(state, transition.from, transition.to)
    default:
      return recordCandidateRead(state, transition)
  }
}

function renameCandidates(
  state: WaypointMembershipState,
  from: string,
  to: string,
): WaypointMembershipState {
  const moved = candidatesWithin(state, from)
  let next = state
  for (const candidate of moved) next = deleteCandidate(next, candidate.path)
  for (const candidate of moved) {
    next = upsertCandidate(next, `${to}${candidate.path.slice(from.length)}`, candidate.status)
  }
  return moved.length === 0 ? upsertCandidate(next, to) : next
}

// A read result applies only to the exact candidate revision that was read, so
// a stale read can never overwrite a newer upsert of the same slot.
function recordCandidateRead(
  state: WaypointMembershipState,
  transition: Extract<
    WaypointMembershipTransition,
    { type: 'candidate-result' | 'candidate-error' }
  >,
): WaypointMembershipState {
  const identity = waypointCandidateForPath(transition.path)
  if (!identity) return state
  const current = state.candidates.get(identity.folderPath)
  if (!current) return state
  const slot = identity.priority === 'named-note' ? 'namedNote' : 'index'
  const candidate = current[slot]
  if (
    !candidate ||
    candidate.path !== transition.path ||
    candidate.revision !== transition.revision
  ) {
    return state
  }
  const status =
    transition.type === 'candidate-error'
      ? 'unknown'
      : transition.hasWaypoint
        ? 'waypoint'
        : 'plain'
  if (candidate.status === status) return state
  const folderCandidates = { ...current, [slot]: { ...candidate, status } }
  const candidates = new Map(state.candidates)
  candidates.set(identity.folderPath, folderCandidates)
  return withFolderMembership(state, identity.folderPath, folderCandidates, candidates)
}

function candidatesWithin(state: WaypointMembershipState, path: string): WaypointCandidate[] {
  const found: WaypointCandidate[] = []
  for (const candidates of state.candidates.values()) {
    for (const candidate of [candidates.namedNote, candidates.index]) {
      if (candidate && (candidate.path === path || candidate.path.startsWith(`${path}/`))) {
        found.push(candidate)
      }
    }
  }
  return found
}

export function pendingWaypointReads(state: WaypointMembershipState): PendingWaypointRead[] {
  const reads: PendingWaypointRead[] = []
  for (const [folderPath, candidates] of state.candidates) {
    const winner = winningWaypointCandidate(candidates)
    if (winner?.status === 'pending') {
      reads.push({
        path: winner.path,
        folderPath,
        generation: state.generation,
        revision: winner.revision,
      })
    }
  }
  return reads.sort((left, right) => left.folderPath.localeCompare(right.folderPath, 'en'))
}
