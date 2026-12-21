import { syntheticMetadataFixture } from '../../apps/web/tests/fixtures/metadata'

export function stressVault() {
  const count = Number(process.env.OPAL_STRESS_NOTES ?? 3000)
  if (!Number.isInteger(count) || count < 10 || count > 100_000) {
    throw new RangeError('OPAL_STRESS_NOTES must be an integer from 10 to 100000')
  }
  const rounds = Number(process.env.OPAL_STRESS_ROUNDS ?? 5)
  if (!Number.isInteger(rounds) || rounds < 1 || rounds > 100) {
    throw new RangeError('OPAL_STRESS_ROUNDS must be an integer from 1 to 100')
  }
  const { notes } = syntheticMetadataFixture({ noteCount: count })
  const last = notes[count - 1]
  const needle = 'quartzbadger'
  last.content += `\nSurvey code: ${needle}\n`
  const dashboard = `# Dashboard

\`\`\`opal-dataview
TABLE WITHOUT ID rank AS Rank FROM "notes" SORT rank DESC LIMIT 10
\`\`\`

End of results.`
  const expected = notes
    .slice(-10)
    .reverse()
    .map(({ path }) => String(Number(path.slice(8, -3))))
  return { notes, count, rounds, dashboard, expected, needle, target: last.path }
}
