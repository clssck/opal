import { describe, expect, it } from 'vitest'
import { buildResolveIndex, resolveLink } from '../src/metadata/resolve'

const idx = buildResolveIndex([
  'Welcome.md',
  'notes/Note A.md',
  'notes/sub/Deep.md',
  'notes/Deep.md',
  'img/pic.png',
])

describe('resolveLink', () => {
  it('matches an exact path, case-insensitively, with or without .md', () => {
    expect(resolveLink('notes/Note A', idx)).toBe('notes/Note A.md')
    expect(resolveLink('WELCOME', idx)).toBe('Welcome.md')
  })

  it('matches by basename when unique', () => {
    expect(resolveLink('Welcome', idx)).toBe('Welcome.md')
  })

  it('strips a #heading / ^block before resolving', () => {
    expect(resolveLink('Welcome#Introduction', idx)).toBe('Welcome.md')
  })

  it('prefers the shortest path among basename duplicates', () => {
    expect(resolveLink('Deep', idx)).toBe('notes/Deep.md')
  })

  it('resolves relative to the source folder', () => {
    expect(resolveLink('Note A', idx, 'notes/other.md')).toBe('notes/Note A.md')
  })

  it('resolves non-markdown attachments by name', () => {
    expect(resolveLink('pic.png', idx)).toBe('img/pic.png')
  })

  it('returns null for an unknown target', () => {
    expect(resolveLink('Nope', idx)).toBeNull()
  })
})
