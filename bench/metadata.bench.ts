import { afterAll, describe, test } from 'vitest'
import { syntheticMetadataFixture } from '../tests/fixtures/metadata'
import { createMetadataIndexBenchmark } from './metadata-index'

const fixture = syntheticMetadataFixture({ noteCount: 10_000 })
const metadataIndex = await createMetadataIndexBenchmark(fixture)

afterAll(() => metadataIndex.close())

describe('metadata indexing stage', () => {
  // ~4.4 s per iteration: 10 samples (the vitest 4 count) keep the run near a
  // minute instead of tinybench 6's default 64 samples plus warmup.
  test('indexing', { timeout: 180_000 }, async ({ bench }) => {
    await bench(
      'indexes 10k notes / 10k FTS rows / 10k headings / 30k links / 20k tags / 20k tasks',
      () => {
        const counts = metadataIndex.index()
        const expected = fixture.counts
        if (
          counts.notes !== expected.notes ||
          counts.ftsRows !== expected.notes ||
          counts.headings !== expected.headings ||
          counts.links !== expected.links ||
          counts.tags !== expected.tags ||
          counts.tasks !== expected.tasks
        ) {
          throw new Error(`metadata index counter mismatch: ${JSON.stringify(counts)}`)
        }
      },
    ).run({ iterations: 10, time: 0, warmupIterations: 1, warmupTime: 0 })
  })
})
