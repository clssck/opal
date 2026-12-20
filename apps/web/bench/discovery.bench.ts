import { describe, test } from 'vitest'
import { EMPTY_DISCOVERY_TREE, reduceDiscoveryTree } from '../src/tree'
import { syntheticDiscoveryEvents } from '../tests/fixtures/discovery'

const events = syntheticDiscoveryEvents({ folders: 200, filesPerFolder: 100, batchSize: 256 })
const highFanoutEvents = syntheticDiscoveryEvents({
  folders: 20_000,
  filesPerFolder: 1,
  batchSize: 256,
})

describe('discovery stage', () => {
  test('nested batches', async ({ bench }) => {
    await bench('reduces 20,200 entries in parent-before-child batches', () => {
      let state = EMPTY_DISCOVERY_TREE
      for (const event of events) state = reduceDiscoveryTree(state, event)
      if (!state.complete || state.scanned !== 20_200)
        throw new Error('incomplete fixture reduction')
    }).run()
  })

  test('high fan-out', { timeout: 300_000 }, async ({ bench }) => {
    // ~15 s per iteration: keep the vitest 4 sample count (10) instead of
    // tinybench 6's default of 64 plus warmup, which would take ~20 minutes.
    await bench('indexes 40,000 entries beneath 20,000 root siblings', () => {
      let state = EMPTY_DISCOVERY_TREE
      for (const event of highFanoutEvents) state = reduceDiscoveryTree(state, event)
      if (!state.complete || state.scanned !== 40_000)
        throw new Error('incomplete fanout reduction')
    }).run({ iterations: 10, time: 0, warmupIterations: 1, warmupTime: 0 })
  })
})
