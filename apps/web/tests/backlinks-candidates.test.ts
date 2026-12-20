import { describe, expect, it } from 'vitest'
import { buildResolveIndex, keyOf, resolveLink, targetNameKey } from '../src/metadata/resolve'
import { nameOf } from '../src/vault/walk'

describe('targetNameKey', () => {
  it('reduces a link target to its lowercased basename, sans #/^/./ and .md', () => {
    expect(targetNameKey('Foo')).toBe('foo')
    expect(targetNameKey('dir/Foo')).toBe('foo')
    expect(targetNameKey('dir/Foo.md')).toBe('foo')
    expect(targetNameKey('Foo#Heading')).toBe('foo')
    expect(targetNameKey('Foo^block')).toBe('foo')
    expect(targetNameKey('./sub/Bar')).toBe('bar')
    expect(targetNameKey('dir/Foo.md#Heading')).toBe('foo')
    expect(targetNameKey('./sub/Bar.md^block')).toBe('bar')
  })
})

describe('backlinks candidate completeness', () => {
  // The narrowed backlinks query fetches only links WHERE name_key = keyOf(nameOf(P)).
  // That is correct ONLY if every link resolveLink maps to a note P carries that
  // same name_key — i.e. exact, relative, and shortest-basename resolution all end
  // at a note whose basename equals the link target's basename. Prove it.
  const paths = [
    'Welcome.md',
    'dir/Foo.md',
    'dir/Bar.md',
    'a/b/Foo.md',
    'Notes/Daily/2024-01.md',
    'Top.md',
    'x/y/z/Deep.md',
  ]
  const index = buildResolveIndex(paths)
  const sources = [
    'Welcome.md',
    'dir/Note.md',
    'a/b/c.md',
    'Index.md',
    'Notes/Daily/x.md',
    'x/y/note.md',
  ]
  const targets = [
    'Welcome',
    'Foo',
    'dir/Foo',
    'dir/Bar',
    'Top',
    '2024-01',
    'Deep',
    './Foo',
    'Foo#H',
    'Foo^b',
    'a/b/Foo',
    'Notes/Daily/2024-01',
    'z/Deep',
    'Missing',
    '',
  ]

  it('every resolved link shares its target name_key with the resolved note basename', () => {
    let checked = 0
    for (const src of sources) {
      for (const t of targets) {
        const resolved = resolveLink(t, index, src)
        if (!resolved) continue
        checked++
        expect(targetNameKey(t)).toBe(keyOf(nameOf(resolved)))
      }
    }
    expect(checked).toBeGreaterThan(0)
  })
})
