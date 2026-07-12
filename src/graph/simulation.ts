import type { GraphData, GraphNode } from '../metadata/types'

const TAU = Math.PI * 2
const CELL_SIZE = 96
const SPRING_LENGTH = 64
const DAMPING = 0.86

export const DEFAULT_LABEL_LIMIT = 160

// Keep this order aligned with the former GraphView force loop. Floating-point
// accumulation order is part of the deterministic simulation contract.
export const NEIGHBOR_OFFSETS: readonly (readonly [number, number])[] = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 0],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
]

const EMPTY_BUCKET: readonly number[] = []
const SPATIAL_HASH_OFFSET = 0x8000
const SPATIAL_HASH_MASK = 0xffff

type SimulationPhase = 'buckets' | 'repulsion' | 'springs' | 'gravity' | 'integration'

export interface SimulationNode extends GraphNode {
  x: number
  y: number
  vx: number
  vy: number
}

export interface GraphSimulation {
  nodes: SimulationNode[]
  edges: [number, number][]
  alpha: number
  readonly alphaDecay: number
  readonly alphaMin: number
  tickCount: number
  pinnedNode: SimulationNode | null
  phase: SimulationPhase
  buckets: Map<number, number[]>
  bucketIndex: number
  repulsionNode: number
  repulsionOffset: number
  repulsionNeighbor: number
  springIndex: number
  gravityIndex: number
  integrationIndex: number
}

export interface SimulationOptions {
  alpha?: number
  alphaDecay?: number
  alphaMin?: number
}

export interface AdvanceOptions {
  maxWorkUnits: number
  /** Return true when the caller's time budget has expired. */
  deadline?: () => boolean
}

export interface AdvanceResult {
  workUnits: number
  ticksCompleted: number
  settled: boolean
}

export interface SimulationFrameRunner {
  readonly active: boolean
  readonly scheduled: boolean
  start(): void
  pause(): void
}

export interface SimulationFrameRunnerOptions {
  requestFrame: (callback: (timestamp: number) => void) => number
  cancelFrame: (handle: number) => void
  advance: (timestamp: number) => AdvanceResult
  /** Return true to schedule another frame after this slice. */
  onAdvance: (result: AdvanceResult) => boolean
}

export function spatialBucketKey(gx: number, gy: number): number {
  const x = (gx + SPATIAL_HASH_OFFSET) & SPATIAL_HASH_MASK
  const y = (gy + SPATIAL_HASH_OFFSET) & SPATIAL_HASH_MASK
  return ((x << 16) | y) >>> 0
}

export function createGraphSimulation(
  data: Pick<GraphData, 'nodes' | 'edges'>,
  options: SimulationOptions = {},
): GraphSimulation {
  const count = Math.max(1, data.nodes.length)
  const nodes = data.nodes.map((node, index) => {
    const angle = (index / count) * TAU
    const radius = 80 + ((index * 37) % 140)
    return {
      ...node,
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      vx: 0,
      vy: 0,
    }
  })
  const indexById = new Map<string, number>()
  for (let index = 0; index < nodes.length; index++) indexById.set(nodes[index].id, index)

  const edges: [number, number][] = []
  for (const edge of data.edges) {
    const source = indexById.get(edge.source)
    const target = indexById.get(edge.target)
    if (source !== undefined && target !== undefined && source !== target) {
      edges.push([source, target])
    }
  }

  return {
    nodes,
    edges,
    alpha: options.alpha ?? 1,
    alphaDecay: options.alphaDecay ?? 0.985,
    alphaMin: options.alphaMin ?? 0.02,
    tickCount: 0,
    pinnedNode: null,
    phase: 'buckets',
    buckets: new Map(),
    bucketIndex: 0,
    repulsionNode: 0,
    repulsionOffset: 0,
    repulsionNeighbor: 0,
    springIndex: 0,
    gravityIndex: 0,
    integrationIndex: 0,
  }
}

export function isSimulationSettled(simulation: GraphSimulation): boolean {
  return (
    simulation.nodes.length === 0 ||
    (simulation.alpha <= simulation.alphaMin && simulation.pinnedNode === null)
  )
}

export function reheatSimulation(simulation: GraphSimulation, alpha = 0.6): void {
  simulation.alpha = Math.max(simulation.alpha, alpha)
}

export function advanceSimulation(
  simulation: GraphSimulation,
  options: AdvanceOptions,
): AdvanceResult {
  const maxWorkUnits = Math.max(0, Math.floor(options.maxWorkUnits))
  let workUnits = 0
  let ticksCompleted = 0

  while (workUnits < maxWorkUnits && !isSimulationSettled(simulation)) {
    if (options.deadline?.()) break

    switch (simulation.phase) {
      case 'buckets': {
        if (simulation.bucketIndex >= simulation.nodes.length) {
          simulation.phase = 'repulsion'
          continue
        }
        const index = simulation.bucketIndex++
        const node = simulation.nodes[index]
        const key = spatialBucketKey(Math.floor(node.x / CELL_SIZE), Math.floor(node.y / CELL_SIZE))
        const bucket = simulation.buckets.get(key)
        if (bucket) bucket.push(index)
        else simulation.buckets.set(key, [index])
        workUnits++
        break
      }
      case 'repulsion': {
        if (simulation.repulsionNode >= simulation.nodes.length) {
          simulation.phase = 'springs'
          continue
        }
        if (simulation.repulsionOffset >= NEIGHBOR_OFFSETS.length) {
          simulation.repulsionNode++
          simulation.repulsionOffset = 0
          simulation.repulsionNeighbor = 0
          continue
        }

        const nodeIndex = simulation.repulsionNode
        const node = simulation.nodes[nodeIndex]
        const [offsetX, offsetY] = NEIGHBOR_OFFSETS[simulation.repulsionOffset]
        const bucket =
          simulation.buckets.get(
            spatialBucketKey(
              Math.floor(node.x / CELL_SIZE) + offsetX,
              Math.floor(node.y / CELL_SIZE) + offsetY,
            ),
          ) ?? EMPTY_BUCKET

        if (simulation.repulsionNeighbor >= bucket.length) {
          simulation.repulsionOffset++
          simulation.repulsionNeighbor = 0
          workUnits++
          break
        }

        const neighborIndex = bucket[simulation.repulsionNeighbor++]
        if (neighborIndex > nodeIndex) {
          applyRepulsion(
            node,
            simulation.nodes[neighborIndex],
            nodeIndex,
            neighborIndex,
            1400 * simulation.alpha,
          )
        }
        workUnits++
        break
      }
      case 'springs': {
        if (simulation.springIndex >= simulation.edges.length) {
          simulation.phase = 'gravity'
          continue
        }
        const [source, target] = simulation.edges[simulation.springIndex++]
        applySpring(simulation.nodes[source], simulation.nodes[target], 0.04 * simulation.alpha)
        workUnits++
        break
      }
      case 'gravity': {
        if (simulation.gravityIndex >= simulation.nodes.length) {
          simulation.phase = 'integration'
          continue
        }
        const node = simulation.nodes[simulation.gravityIndex++]
        if (node === simulation.pinnedNode) {
          node.vx = 0
          node.vy = 0
        } else {
          const gravity = 0.02 * simulation.alpha
          node.vx = (node.vx - node.x * gravity) * DAMPING
          node.vy = (node.vy - node.y * gravity) * DAMPING
        }
        workUnits++
        break
      }
      case 'integration': {
        if (simulation.integrationIndex >= simulation.nodes.length) {
          finishTick(simulation)
          ticksCompleted++
          continue
        }
        const node = simulation.nodes[simulation.integrationIndex++]
        if (node !== simulation.pinnedNode) {
          node.x += node.vx
          node.y += node.vy
        }
        workUnits++
        break
      }
    }
  }

  return {
    workUnits,
    ticksCompleted,
    settled: isSimulationSettled(simulation),
  }
}

function applyRepulsion(
  node: SimulationNode,
  neighbor: SimulationNode,
  nodeIndex: number,
  neighborIndex: number,
  strength: number,
): void {
  let dx = node.x - neighbor.x
  let dy = node.y - neighbor.y
  let distanceSquared = dx * dx + dy * dy
  if (distanceSquared < 0.01) {
    dx = (nodeIndex - neighborIndex) * 0.1 + 0.05
    dy = 0.05
    distanceSquared = dx * dx + dy * dy
  }
  const distance = Math.sqrt(distanceSquared)
  const force = strength / distanceSquared
  const forceX = (dx / distance) * force
  const forceY = (dy / distance) * force
  node.vx += forceX
  node.vy += forceY
  neighbor.vx -= forceX
  neighbor.vy -= forceY
}

function applySpring(node: SimulationNode, neighbor: SimulationNode, strength: number): void {
  const dx = neighbor.x - node.x
  const dy = neighbor.y - node.y
  const distance = Math.sqrt(dx * dx + dy * dy) || 0.01
  const force = ((distance - SPRING_LENGTH) / distance) * strength
  const forceX = dx * force
  const forceY = dy * force
  node.vx += forceX
  node.vy += forceY
  neighbor.vx -= forceX
  neighbor.vy -= forceY
}

function finishTick(simulation: GraphSimulation): void {
  simulation.tickCount++
  simulation.alpha *= simulation.alphaDecay
  simulation.phase = 'buckets'
  simulation.buckets = new Map()
  simulation.bucketIndex = 0
  simulation.repulsionNode = 0
  simulation.repulsionOffset = 0
  simulation.repulsionNeighbor = 0
  simulation.springIndex = 0
  simulation.gravityIndex = 0
  simulation.integrationIndex = 0
}

/** A reduced-motion canvas is stale until its cooperative settle is painted. */
export function canHitTestSimulation(reducedMotion: boolean, running: boolean): boolean {
  return !reducedMotion || !running
}

export interface LabelSelectionOptions {
  scale: number
  activeId: string | null | undefined
  hoverId: string | null | undefined
  limit?: number
}

/** Deterministic capped label indices, with active and hovered notes first. */
export function selectLabelNodeIndices(
  nodes: readonly GraphNode[],
  options: LabelSelectionOptions,
): number[] {
  const limit = Math.max(2, Math.floor(options.limit ?? DEFAULT_LABEL_LIMIT))
  const selected: number[] = []
  const activeIndex = options.activeId
    ? nodes.findIndex((node) => node.id === options.activeId)
    : -1
  const hoverIndex = options.hoverId ? nodes.findIndex((node) => node.id === options.hoverId) : -1

  if (activeIndex >= 0) selected.push(activeIndex)
  if (hoverIndex >= 0 && hoverIndex !== activeIndex) selected.push(hoverIndex)

  const showAllCandidates = nodes.length <= 140
  for (let index = 0; index < nodes.length && selected.length < limit; index++) {
    if (index === activeIndex || index === hoverIndex) continue
    const node = nodes[index]
    if (showAllCandidates || (options.scale > 0.85 && node.degree >= 3)) selected.push(index)
  }
  return selected
}

/**
 * Runs at most one simulation slice per requested frame. start() only queues a
 * frame, so every caller—including reduced-motion layouts—remains cooperative.
 */
export function createSimulationFrameRunner(
  options: SimulationFrameRunnerOptions,
): SimulationFrameRunner {
  let handle = 0
  let isActive = false

  const runner: SimulationFrameRunner = {
    get active() {
      return isActive
    },
    get scheduled() {
      return handle !== 0
    },
    start() {
      if (isActive) return
      isActive = true
      schedule()
    },
    pause() {
      isActive = false
      if (!handle) return
      options.cancelFrame(handle)
      handle = 0
    },
  }

  function schedule(): void {
    if (!isActive || handle) return
    handle = options.requestFrame(runFrame)
  }

  function runFrame(timestamp: number): void {
    handle = 0
    if (!isActive) return
    const shouldContinue = options.onAdvance(options.advance(timestamp))
    if (shouldContinue) schedule()
    else isActive = false
  }

  return runner
}
