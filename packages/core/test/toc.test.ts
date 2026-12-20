import {
  findHeadingLine,
  generateTocList,
  parseHeadings,
  TOC_BEGIN,
  TOC_END,
  updateTocInContent,
} from '@opal/core/toc'
import { describe, expect, it } from 'bun:test'

describe('parseHeadings', () => {
  it('extracts ATX headings with their levels', () => {
    expect(parseHeadings('# A\n\ntext\n## B\n### C')).toEqual([
      { level: 1, text: 'A' },
      { level: 2, text: 'B' },
      { level: 3, text: 'C' },
    ])
  })
  it('skips headings inside fenced code', () => {
    expect(parseHeadings('# Real\n```\n# Fake\n```\n## Also')).toEqual([
      { level: 1, text: 'Real' },
      { level: 2, text: 'Also' },
    ])
  })
  it('strips trailing closing hashes', () => {
    expect(parseHeadings('## Usage ##')).toEqual([{ level: 2, text: 'Usage' }])
  })
  it('ignores headings inside YAML frontmatter', () => {
    expect(parseHeadings('---\ntitle: x\n# draft\n---\n# Real')).toEqual([
      { level: 1, text: 'Real' },
    ])
  })
})

describe('generateTocList', () => {
  it('nests by heading hierarchy via a level stack', () => {
    const list = generateTocList(
      [
        { level: 1, text: 'One' },
        { level: 2, text: 'A' },
        { level: 2, text: 'B' },
        { level: 1, text: 'Two' },
      ],
      'N',
    )
    expect(list).toBe('- [[N#One|One]]\n\t- [[N#A|A]]\n\t- [[N#B|B]]\n- [[N#Two|Two]]')
  })
  it('includes all headings, keeping the leading H1', () => {
    expect(
      generateTocList(
        [
          { level: 1, text: 'Title' },
          { level: 2, text: 'S' },
        ],
        'N',
      ),
    ).toBe('- [[N#Title|Title]]\n\t- [[N#S|S]]')
  })
  it('handles skipped levels without negative indent', () => {
    expect(
      generateTocList(
        [
          { level: 1, text: 'A' },
          { level: 3, text: 'B' },
        ],
        'N',
      ),
    ).toBe('- [[N#A|A]]\n\t- [[N#B|B]]')
  })
  it('returns a placeholder when there are no headings', () => {
    expect(generateTocList([], 'N')).toBe('_(no headings)_')
  })
})

describe('updateTocInContent', () => {
  it('expands the bare flag into a Begin/End block', () => {
    const out = updateTocInContent('# Title\n\n%% toc %%\n', '- [[T#Title|Title]]')
    expect(out).toBe(`# Title\n\n${TOC_BEGIN}\n- [[T#Title|Title]]\n${TOC_END}\n`)
  })
  it('regenerates an existing block in place', () => {
    const content = `# T\n${TOC_BEGIN}\n- old\n${TOC_END}\nafter`
    expect(updateTocInContent(content, '- new')).toBe(`# T\n${TOC_BEGIN}\n- new\n${TOC_END}\nafter`)
  })
  it('matches the flag case-insensitively', () => {
    expect(updateTocInContent('%% TOC %%', '- x')).toContain(TOC_BEGIN)
  })
  it('returns null when there is no marker', () => {
    expect(updateTocInContent('# just a note', '- x')).toBeNull()
  })
  it('matches the flag in any case', () => {
    expect(updateTocInContent('%% TOC %%', '- x')).toContain(TOC_BEGIN)
    expect(updateTocInContent('%% Toc %%', '- x')).toContain(TOC_BEGIN)
  })
  it('matches Begin/End markers case-insensitively and normalizes casing', () => {
    const out = updateTocInContent(`x\n%% begin toc %%\n- old\n%% END TOC %%\ny`, '- new')
    expect(out).toBe(`x\n${TOC_BEGIN}\n- new\n${TOC_END}\ny`)
  })
})

describe('findHeadingLine', () => {
  it('returns the 0-based line of a matching heading', () => {
    expect(findHeadingLine('# A\n\n## Target\ntext', 'Target')).toBe(2)
  })
  it('is case-insensitive and skips fenced code', () => {
    expect(findHeadingLine('```\n## Target\n```\n## Target', 'target')).toBe(3)
  })
  it('skips frontmatter', () => {
    expect(findHeadingLine('---\ntitle: x\n---\n# Real', 'Real')).toBe(3)
  })
  it('returns null when not found', () => {
    expect(findHeadingLine('# A', 'Nope')).toBeNull()
  })
})
