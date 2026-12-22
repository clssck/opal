import {
  findHeadingLine,
  generateTocList,
  hasToc,
  parseHeadings,
  TOC_BEGIN,
  TOC_END,
  tocCommand,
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

describe('TOC safety', () => {
  it('uses the same YAML and fence boundaries for navigation, headings and edits', () => {
    for (const fence of ['````', '~~~~']) {
      const other = fence === '````' ? '~~~~' : '````'
      const lines = [
        '---',
        '# Real',
        TOC_BEGIN,
        '... ',
        `${fence}md`,
        other,
        fence.slice(1),
        `${fence} not a close`,
        '# Real',
        '%% toc %%',
        TOC_END,
        fence + fence[0],
        '# Real',
      ]
      const content = lines.join('\r\n')
      expect(parseHeadings(content)).toEqual([{ level: 1, text: 'Real' }])
      expect(findHeadingLine(content, 'Real')).toBe(12)
      expect(hasToc(content)).toBe(false)
      expect(updateTocInContent(content, '- new')).toBeNull()
      for (let line = 0; line < 12; line++) {
        expect(tocCommand(content, 'N', line)).toEqual({ kind: 'unsafe' })
      }
    }
  })

  it('leaves examples and inline markers intact when replacing the only real flag', () => {
    const prefix = [
      'Use %% toc %% here',
      `Example: ${TOC_BEGIN}`,
      `${TOC_END} in prose`,
      '    %% toc %%',
      '\t%% toc %%',
      '%%',
      'toc',
      '%%',
      '~~~',
      '%% toc %%',
      '~~~',
    ].join('\r\n')
    expect(hasToc(prefix)).toBe(false)
    expect(updateTocInContent(`${prefix}\r\n  %%TOC%%  \r\nafter`, '- a\n- b')).toBe(
      `${prefix}\r\n  ${TOC_BEGIN}\r\n- a\r\n- b\r\n${TOC_END}  \r\nafter`,
    )
  })

  it('refuses unmatched, overlapping and ambiguous markers instead of deleting prose', () => {
    const flag = '%% toc %%'
    const pair = [TOC_BEGIN, '- old', TOC_END]
    for (const lines of [
      [TOC_BEGIN],
      [TOC_END],
      [TOC_END, TOC_BEGIN],
      [TOC_BEGIN, ...pair, TOC_END],
      [flag, flag],
      [flag, ...pair],
      [...pair, ...pair],
      [TOC_BEGIN, flag, TOC_END],
      [TOC_BEGIN, '```', TOC_END, '```', 'keep', TOC_END],
      [TOC_BEGIN, '# Keep', TOC_END],
      [TOC_BEGIN, 'Keep this paragraph.', TOC_END],
      [TOC_BEGIN, '- [ ] keep this task', TOC_END],
      [TOC_BEGIN, '- [[N#Heading|Heading]]', '\t- [?] In review', TOC_END],
    ]) {
      const content = ['# Note', ...lines, 'after'].join('\n')
      expect(hasToc(content)).toBe(false)
      expect(updateTocInContent(content, '- new')).toBeNull()
      expect(tocCommand(content, 'N', 0)).toEqual({ kind: 'unsafe' })
    }
  })
})

describe('tocCommand', () => {
  it('inserts before the cursor line and refreshes in place without duplicating', () => {
    const block = `${TOC_BEGIN}\r\n- [[Dir/N#A|A]]\r\n${TOC_END}`
    const content = `# A\r\n${block}\r\nkeep me`
    const edit = { kind: 'edit', content } as const
    expect(tocCommand('# A\r\nkeep me', 'Dir/N', 1)).toEqual(edit)
    expect(tocCommand('# A\r\n%% toc %%\r\nkeep me', 'Dir/N', 0)).toEqual(edit)
    expect(tocCommand(content, 'Dir/N', 0)).toEqual(edit)
    expect(tocCommand(content.replace('- [[Dir/N#A|A]]', '- stale'), 'Dir/N', 4)).toEqual(edit)
  })

  it('refreshes an empty or placeholder block without moving surrounding prose', () => {
    const expected = `before\n${TOC_BEGIN}\n- [[N#A|A]]\n${TOC_END}\n# A`
    for (const body of ['', '\n_(no headings)_', '\n- outdated\n\t- child']) {
      const content = `before\n${TOC_BEGIN}${body}\n${TOC_END}\n# A`
      expect(hasToc(content)).toBe(true)
      expect(tocCommand(content, 'N', 0)).toEqual({ kind: 'edit', content: expected })
    }
  })

  it('refreshes an existing block even when the cursor is in a protected region', () => {
    const prefix = '---\n# YAML\n---\n# A\n~~~\n%% toc %%\n~~~\n'
    const content = `${prefix}${TOC_BEGIN}\n- old\n${TOC_END}`
    const expected = {
      kind: 'edit',
      content: `${prefix}${TOC_BEGIN}\n- [[N#A|A]]\n${TOC_END}`,
    } as const
    expect(tocCommand(content, 'N', 1)).toEqual(expected)
    expect(tocCommand(content, 'N', 5)).toEqual(expected)
  })

  it('accepts the final empty line but rejects invalid cursors and notes without headings', () => {
    expect(tocCommand('# A\n', 'N', 1)).toEqual({
      kind: 'edit',
      content: `# A\n${TOC_BEGIN}\n- [[N#A|A]]\n${TOC_END}\n`,
    })
    for (const line of [-1, 0.5, 2, NaN]) {
      expect(tocCommand('# A\n%% toc %%', 'N', line)).toEqual({ kind: 'unsafe' })
    }
    expect(tocCommand('plain text', 'N', 0)).toEqual({ kind: 'no-headings' })
    expect(tocCommand('# A\n```\n%% toc %%', 'N', 2)).toEqual({ kind: 'unsafe' })
    const unclosedYaml = '---\n# A\n%% toc %%'
    expect(parseHeadings(unclosedYaml)).toEqual([])
    expect(tocCommand(unclosedYaml, 'N', 2)).toEqual({ kind: 'unsafe' })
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
