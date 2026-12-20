import { describe, expect, it } from 'vitest'
import { parseSnippets, snippetOptions } from '../src/snippets'

describe('parseSnippets', () => {
  it('parses a basic single mapping', () => {
    expect(parseSnippets('btw: by the way')).toEqual([{ trigger: 'btw', expansion: 'by the way' }])
  })

  it('ignores comments and blank lines', () => {
    expect(parseSnippets('# ignore me\n\nbtw: by the way\n# also ignored')).toEqual([
      { trigger: 'btw', expansion: 'by the way' },
    ])
  })

  it('trims trailing whitespace on values', () => {
    expect(parseSnippets('btw: by the way  ')).toEqual([
      { trigger: 'btw', expansion: 'by the way' },
    ])
  })

  it('keeps quoted values containing colons', () => {
    expect(parseSnippets('ex: "9:30 sharp"')).toEqual([{ trigger: 'ex', expansion: '9:30 sharp' }])
  })

  it('keeps quoted values containing a hash', () => {
    expect(parseSnippets('tag: "#todo"')).toEqual([{ trigger: 'tag', expansion: '#todo' }])
  })

  it('keeps unquoted urls', () => {
    expect(parseSnippets('gh: https://github.com')).toEqual([
      { trigger: 'gh', expansion: 'https://github.com' },
    ])
  })

  it('coerces non-string scalar values', () => {
    expect(parseSnippets('n: 5\nb: true')).toEqual([
      { trigger: 'n', expansion: '5' },
      { trigger: 'b', expansion: 'true' },
    ])
  })

  it('rejects non-word triggers', () => {
    expect(parseSnippets('"w/": with\n"a b": c\nok: good')).toEqual([
      { trigger: 'ok', expansion: 'good' },
    ])
  })

  it('rejects mapping values', () => {
    expect(parseSnippets('parent:\n  child: value\nok: good')).toEqual([
      { trigger: 'ok', expansion: 'good' },
    ])
  })

  it('returns an empty list for malformed yaml', () => {
    expect(parseSnippets('a: "unterminated')).toEqual([])
  })
})

describe('snippetOptions', () => {
  it('maps snippets to text completion options', () => {
    expect(snippetOptions([{ trigger: 'btw', expansion: 'by the way' }])).toEqual([
      { label: 'btw', detail: '→ by the way', type: 'text', apply: 'by the way' },
    ])
  })

  it('preserves literal dollars in plain string apply values', () => {
    expect(snippetOptions([{ trigger: 'price', expansion: '$5' }])).toEqual([
      { label: 'price', detail: '→ $5', type: 'text', apply: '$5' },
    ])
  })
})
