import { describe, test } from 'vitest'
import { advanceSimulation, createGraphSimulation } from '../src/graph/simulation'
import { selectGraph } from '../src/metadata/graph'
import { syntheticGraphFixture } from '../tests/fixtures/graph'

const fixture = syntheticGraphFixture({
  seed: 0x0fa1,
  nodeCount: 12_000,
  edgeCount: 60_000,
})

const simulationGraph = selectGraph(fixture.notes, fixture.links, 'sampled', {
  nodeLimit: 160,
  edgeLimit: 500,
})

describe('graph stage', () => {
  test('selection', async ({ bench }) => {
    await bench('selects from 12,000 notes / 60,000 links', () => {
      selectGraph(fixture.notes, fixture.links)
    }).run()
  })

  test('simulation', async ({ bench }) => {
    await bench(
      `simulates ${simulationGraph.nodes.length} selected nodes / ${simulationGraph.edges.length} selected edges`,
      () => {
        const simulation = createGraphSimulation(simulationGraph)
        while (simulation.alpha > simulation.alphaMin) {
          advanceSimulation(simulation, { maxWorkUnits: 65_536 })
        }
      },
    ).run()
  })
})
