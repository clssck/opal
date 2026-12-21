import { frontmatterTags, parseFrontmatter } from '@opal/core/metadata'
import { describe, expect, it } from 'vitest'
import { parseMarkdown, slugify } from '../src/metadata/parse'
import { buildResolveIndex, resolveLink, targetNameKey } from '../src/metadata/resolve'

describe('parseFrontmatter', () => {
  it('parses a YAML mapping and reports the body line offset', () => {
    const { data, body, lineOffset } = parseFrontmatter(
      '---\ntitle: Hi\ntags: [a, b]\n---\nbody here',
    )
    expect(data).toEqual({ title: 'Hi', tags: ['a', 'b'] })
    expect(body).toBe('body here')
    expect(lineOffset).toBe(4)
  })

  it('returns null data when there is no frontmatter', () => {
    const { data, body } = parseFrontmatter('# No fm\ntext')
    expect(data).toBeNull()
    expect(body).toBe('# No fm\ntext')
  })

  it('swallows malformed YAML instead of throwing', () => {
    expect(parseFrontmatter('---\nfoo: [unclosed\n---\nx').data).toBeNull()
  })
})

describe('parseMarkdown headings', () => {
  it('keeps levels, strips ATX closers, but preserves a literal trailing #', () => {
    const meta = parseMarkdown('n.md', '# Title ##\n## C#\n### Deep')
    expect(meta.headings.map((h) => [h.level, h.text])).toEqual([
      [1, 'Title'],
      [2, 'C#'],
      [3, 'Deep'],
    ])
  })
})

describe('parseMarkdown links and tags', () => {
  const src = [
    '#alpha and #beta/child',
    'See [[Note A]] and [[Note B|alias]].',
    'Embed ![[pic.png]]',
    '`#notatag and [[notalink]]`',
    '[text](./Other.md) and [ext](https://example.com)',
    '#123 is not a tag',
  ].join('\n')
  const meta = parseMarkdown('f.md', src)

  it('collects inline + nested tags, excluding numeric and code-masked ones', () => {
    expect([...meta.tags].sort()).toEqual(['alpha', 'beta/child'])
  })

  it('parses wikilinks, aliases and embeds', () => {
    expect(meta.links.find((l) => l.target === 'Note A')).toBeTruthy()
    expect(meta.links.find((l) => l.target === 'Note B')?.display).toBe('alias')
    expect(meta.links.find((l) => l.target === 'pic.png')?.embed).toBe(true)
  })

  it('ignores links inside inline code and external markdown links', () => {
    expect(meta.links.find((l) => l.target === 'notalink')).toBeUndefined()
    expect(meta.links.some((l) => l.target.includes('example.com'))).toBe(false)
    expect(meta.links.some((l) => l.target === './Other.md')).toBe(true)
  })

  it('keeps headings, link targets and line offsets after excluding code examples', () => {
    const parsed = parseMarkdown(
      'folder/Example.MD',
      [
        '---',
        'tags: ["#one"]',
        '---',
        '````md',
        '```',
        '# Hidden',
        '[[Hidden]] #hidden',
        '````',
        '# Shown',
        '`` ` [[Not a link]] #code `` followed by ![[Pic.png|Caption]] #two',
        '[A note](./A%20note.md#Title)',
      ].join('\n'),
    )
    expect(parsed.title).toBe('Shown')
    expect(parsed.tags).toEqual(['one', 'two'])
    expect(parsed.headings).toEqual([{ level: 1, line: 8, slug: 'shown', text: 'Shown' }])
    expect(parsed.links).toEqual([
      { target: 'Pic.png', display: 'Caption', embed: true, line: 9 },
      { target: './A note.md', display: 'A note', embed: false, line: 10 },
    ])
  })
})

describe('parseMarkdown vault-relative Markdown links', () => {
  it('resolves escaped labels and encoded filename delimiters by exact vault path', () => {
    const source = 'Work [R&D]/index.md'
    const target = 'Work [R&D]/ Plan[#^|] (100%23).md'
    const index = buildResolveIndex([
      ' Plan[#^|] (100%23).md',
      'Work [R&D]/ Plan[#^|] (100#).md',
      'Work [R&D]/Work [R&D]/ Plan[#^|] (100%23).md',
      target,
    ])
    const raw = String.raw`- [ Plan\[\#\^\|\] \(100\%23\)](Work%20%5BR%26D%5D/%20Plan%5B%23%5E%7C%5D%20%28100%2523%29.md#A%20heading)`
    const { links } = parseMarkdown(source, raw)
    expect(links.map((link) => [link.display, resolveLink(link.target, index, source)])).toEqual([
      [' Plan[#^|] (100%23)', target],
    ])
    expect(targetNameKey(links[0].target)).toBe(' plan[#^|] (100%23)')
  })

  it('keeps literal wiki percent sequences and malformed URL escapes but skips external URLs', () => {
    const content = [
      '[[A%23B]] [Markdown](./A%23B.md) [Malformed](Bad%GG.md)',
      '[Same note](#Here) [Email](mailto:a@example.com) [Remote](//example.com/Z.md)',
      '[URL](https://example.com/X.md) [Filename with colon](Reports%3A%20%5BNew%5D.md)',
    ].join('\n')
    const index = buildResolveIndex([
      'Area/A%23B.md',
      'Area/A#B.md',
      'Bad%GG.md',
      'Reports: [New].md',
    ])
    const { links } = parseMarkdown('Area/Home.md', content)
    expect(links.map(({ target }) => resolveLink(target, index, 'Area/Home.md'))).toEqual([
      'Area/A%23B.md',
      'Area/A#B.md',
      'Bad%GG.md',
      'Reports: [New].md',
    ])
  })
})

describe('parseMarkdown title resolution', () => {
  it('falls back basename -> first H1 -> frontmatter title', () => {
    expect(parseMarkdown('a/b/MyNote.md', 'no heading').title).toBe('MyNote')
    expect(parseMarkdown('x.md', '# First\n# Second').title).toBe('First')
    expect(parseMarkdown('x.md', '---\ntitle: FM Title\n---\n# H1').title).toBe('FM Title')
  })
})

describe('parseMarkdown fields', () => {
  it('merges frontmatter with lowercased inline fields and masks code spans', () => {
    const meta = parseMarkdown(
      'x.md',
      [
        '---',
        'title: Frontmatter',
        'status: draft',
        'tags: [fm]',
        '---',
        'Status:: published',
        '(Due Date:: 2026-01-01)',
        '`Hidden:: no`',
      ].join('\n'),
    )

    expect(meta.frontmatter).toEqual({ title: 'Frontmatter', status: 'draft', tags: ['fm'] })
    expect(meta.fields).toMatchObject({
      title: 'Frontmatter',
      status: 'published',
      tags: ['fm'],
      'due date': '2026-01-01',
    })
    expect(meta.fields).not.toHaveProperty('hidden')
  })

  it('indexes Dataview inline fields into FileMeta.fields', () => {
    const meta = parseMarkdown(
      'Example.md',
      [
        '---',
        'rating: 1',
        'status: fm',
        '---',
        'Rating:: 5',
        '`Ignored:: nope`',
        'Text [Status:: open] and (Due-Date:: 2026-06-25)',
      ].join('\n'),
    )
    expect(meta.fields.rating).toBe('5')
    expect(meta.fields.status).toBe('open')
    expect(meta.fields['due-date']).toBe('2026-06-25')
    expect(meta.fields.ignored).toBeUndefined()
  })
})

describe('slugify', () => {
  it('lowercases, drops punctuation, and hyphenates', () => {
    expect(slugify('Hello, World!')).toBe('hello-world')
  })
})

describe('frontmatterTags', () => {
  it('reads a YAML list and strips a leading # (Obsidian-style)', () => {
    expect(frontmatterTags({ tags: ['#todo', '#work-scheduling'] })).toEqual([
      'todo',
      'work-scheduling',
    ])
  })

  it('reads a comma/space-separated string and the singular `tag` key', () => {
    expect(frontmatterTags({ tags: 'a, b c' })).toEqual(['a', 'b', 'c'])
    expect(frontmatterTags({ tag: '#solo' })).toEqual(['solo'])
  })

  it('dedupes equivalents and ignores non-strings and empties', () => {
    expect(frontmatterTags({ tags: ['#todo', 'todo', 7, null, ''] })).toEqual(['todo'])
  })

  it('flows from a quoted YAML-list frontmatter block (the real note shape)', () => {
    const block = '---\ntags:\n  - "#todo"\n  - "#work-scheduling"\n---\n# Timecard\n'
    expect(frontmatterTags(parseFrontmatter(block).data)).toEqual(['todo', 'work-scheduling'])
  })

  it('returns [] when there is no frontmatter or no tags', () => {
    expect(frontmatterTags(null)).toEqual([])
    expect(frontmatterTags({ title: 'x' })).toEqual([])
  })
})
