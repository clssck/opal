import { describe, expect, it } from 'vitest'
import { recentChangesFromSubjects, recentChangesModule } from '../scripts/generateRecentChanges'

describe('hero changelog generation', () => {
  it('keeps the latest user-facing conventional commits', () => {
    expect(
      recentChangesFromSubjects([
        'chore(start): refresh hero changelog [skip ci]',
        'fix(app): refresh editor themes and restore demo access (#19)',
        'docs: explain local storage',
        'feat(app): complete reliability and workspace roadmap (#18)',
        'perf(graph): reduce frame cost.',
        'feat(tabs)!: replace the tab model (#17)',
      ]),
    ).toEqual([
      {
        summary: 'Refresh editor themes and restore demo access',
        pullRequest: 19,
      },
      {
        summary: 'Complete reliability and workspace roadmap',
        pullRequest: 18,
      },
      { summary: 'Reduce frame cost', pullRequest: null },
    ])
  })

  it('deduplicates summaries and emits a deterministic module', () => {
    const changes = recentChangesFromSubjects([
      'fix(editor): refresh themes (#20)',
      'fix(editor): refresh themes (#19)',
      'feat(demo): restore demo access (#18)',
    ])

    expect(changes).toHaveLength(2)
    expect(recentChangesModule(changes)).toContain(
      "summary: 'Refresh themes',\n    pullRequest: 20,",
    )
    expect(recentChangesModule(changes)).toContain(
      "summary: 'Restore demo access',\n    pullRequest: 18,",
    )
  })

  it('quotes summaries the way Biome formats them', () => {
    const module = recentChangesModule([
      { summary: "Write each note's links", pullRequest: null },
      { summary: 'Say "hi"', pullRequest: null },
      { summary: `Mix 'a' and "b" \\ end`, pullRequest: null },
    ])

    expect(module).toContain(`summary: "Write each note's links",`)
    expect(module).toContain(`summary: 'Say "hi"',`)
    expect(module).toContain(`summary: 'Mix \\'a\\' and "b" \\\\ end',`)
  })
})
