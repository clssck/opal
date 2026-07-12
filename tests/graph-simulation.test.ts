import { describe, expect, it } from 'vitest'
import {
  advanceSimulation,
  canHitTestSimulation,
  createGraphSimulation,
  createSimulationFrameRunner,
  DEFAULT_LABEL_LIMIT,
  selectLabelNodeIndices,
} from '../src/graph/simulation'
import type { GraphData, GraphNode } from '../src/metadata/types'

function testGraph(nodeCount = 12): GraphData {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: `note-${index.toString().padStart(3, '0')}.md`,
    title: `Note ${index}`,
    degree: index % 6,
  }))
  const edges = nodes.flatMap((node, index) => {
    if (index === 0) return []
    return [{ source: nodes[Math.floor((index - 1) / 2)].id, target: node.id }]
  })
  return {
    nodes,
    edges,
    budget: {
      sourceNodes: nodes.length,
      sourceEdges: edges.length,
      nodeLimit: nodes.length,
      edgeLimit: edges.length,
      sampled: false,
    },
  }
}

function settle(maxWorkUnits: number) {
  const simulation = createGraphSimulation(testGraph())
  let calls = 0
  while (simulation.alpha > simulation.alphaMin) {
    const result = advanceSimulation(simulation, { maxWorkUnits })
    expect(result.workUnits).toBeLessThanOrEqual(maxWorkUnits)
    calls++
    if (calls > 100_000) throw new Error('simulation did not settle')
  }
  return simulation
}

describe('resumable graph simulation', () => {
  it('converges identically with one-unit and generous slices', () => {
    const smallSlices = settle(1)
    const generousSlices = settle(1_000_000)

    expect(smallSlices.tickCount).toBe(generousSlices.tickCount)
    expect(smallSlices.alpha).toBe(generousSlices.alpha)
    expect(smallSlices.nodes).toEqual(generousSlices.nodes)
  })

  it('never exceeds the per-call unit ceiling and honors an injected deadline', () => {
    const simulation = createGraphSimulation(testGraph(20))
    for (let index = 0; index < 40; index++) {
      const result = advanceSimulation(simulation, { maxWorkUnits: 7 })
      expect(result.workUnits).toBeLessThanOrEqual(7)
    }

    let deadlineChecks = 0
    const result = advanceSimulation(simulation, {
      maxWorkUnits: 100,
      deadline: () => ++deadlineChecks > 4,
    })
    expect(result.workUnits).toBeGreaterThan(0)
    expect(result.workUnits).toBeLessThan(100)
    expect(deadlineChecks).toBe(5)
  })

  it('eventually completes a full tick and a complete settle through tiny slices', () => {
    const simulation = createGraphSimulation(testGraph(8))
    let calls = 0
    while (simulation.tickCount === 0) {
      const result = advanceSimulation(simulation, { maxWorkUnits: 1 })
      expect(result.ticksCompleted).toBeLessThanOrEqual(1)
      calls++
      if (calls > 2_000) throw new Error('simulation did not complete a tick')
    }
    expect(simulation.tickCount).toBe(1)

    let finalResult = advanceSimulation(simulation, { maxWorkUnits: 13 })
    while (!finalResult.settled) {
      finalResult = advanceSimulation(simulation, { maxWorkUnits: 13 })
      calls++
      if (calls > 100_000) throw new Error('simulation did not settle')
    }
    expect(finalResult.settled).toBe(true)
    expect(simulation.alpha).toBeLessThanOrEqual(simulation.alphaMin)
  })

  it('caps labels deterministically while retaining active and hovered notes', () => {
    const nodes: GraphNode[] = Array.from({ length: 220 }, (_, index) => ({
      id: `note-${index.toString().padStart(3, '0')}.md`,
      title: `Note ${index}`,
      degree: 3,
    }))
    const options = {
      scale: 1,
      activeId: nodes[219].id,
      hoverId: nodes[218].id,
      limit: 6,
    }

    const first = selectLabelNodeIndices(nodes, options)
    const second = selectLabelNodeIndices(nodes, options)

    expect(first).toEqual(second)
    expect(first).toHaveLength(6)
    expect(first).toContain(219)
    expect(first).toContain(218)
    expect(first.slice(0, 2)).toEqual([219, 218])
    expect(selectLabelNodeIndices(nodes, { ...options, limit: DEFAULT_LABEL_LIMIT })).toHaveLength(
      DEFAULT_LABEL_LIMIT,
    )
  })

  it('disables hit testing while reduced-motion nodes differ from the painted frame', () => {
    expect(canHitTestSimulation(true, true)).toBe(false)
    expect(canHitTestSimulation(true, false)).toBe(true)
    expect(canHitTestSimulation(false, true)).toBe(true)
    expect(canHitTestSimulation(false, false)).toBe(true)
  })

  it('queues the first simulation slice instead of settling synchronously', () => {
    const callbacks: Array<(timestamp: number) => void> = []
    const canceled: number[] = []
    let advances = 0
    const runner = createSimulationFrameRunner({
      requestFrame(callback) {
        callbacks.push(callback)
        return callbacks.length
      },
      cancelFrame(handle) {
        canceled.push(handle)
      },
      advance() {
        advances++
        return { workUnits: 1, ticksCompleted: 0, settled: false }
      },
      onAdvance() {
        return false
      },
    })

    // GraphView uses this runner for both motion preferences. start() itself
    // must therefore never contain a reduced-motion synchronous settle path.
    runner.start()
    expect(advances).toBe(0)
    expect(callbacks).toHaveLength(1)
    runner.pause()
    expect(canceled).toEqual([1])
    callbacks[0](0)
    expect(advances).toBe(0)

    runner.start()
    expect(callbacks).toHaveLength(2)
    callbacks[1](0)
    expect(advances).toBe(1)
    expect(runner.active).toBe(false)
  })
})
