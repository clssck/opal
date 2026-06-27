import { describe, expect, it } from 'vitest'
import { extensionCandidates } from '../src/icons/match'
import { resolveMaterialIconId } from '../src/icons/themes/material/resolve'
import type { IconCtx } from '../src/icons/types'

const file = (name: string): IconCtx => ({
  kind: 'file',
  name,
  ext: name.toLowerCase().split('.').pop() ?? '',
  expanded: false,
})
const folder = (name: string, expanded = false): IconCtx => ({
  kind: 'folder',
  name,
  ext: '',
  expanded,
})

describe('extensionCandidates', () => {
  it('lists compound extensions longest-first', () => {
    expect(extensionCandidates('component.test.ts')).toEqual(['test.ts', 'ts'])
    expect(extensionCandidates('archive.tar.gz')).toEqual(['tar.gz', 'gz'])
  })

  it('returns the single extension for a simple name', () => {
    expect(extensionCandidates('Foo.md')).toEqual(['md'])
  })

  it('treats a leading dot as extensionless (mirrors extOf)', () => {
    expect(extensionCandidates('.env')).toEqual([])
    expect(extensionCandidates('Makefile')).toEqual([])
  })
})

describe('resolveMaterialIconId', () => {
  it('prefers an exact filename over its extension', () => {
    // package.json would match the json extension, but the name wins.
    expect(resolveMaterialIconId(file('package.json'))).toBe('nodejs')
    expect(resolveMaterialIconId(file('vite.config.ts'))).toBe('vite')
  })

  it('matches filenames case-insensitively', () => {
    expect(resolveMaterialIconId(file('README.md'))).toBe('readme')
  })

  it('falls back to the extension when no name matches', () => {
    expect(resolveMaterialIconId(file('notes.md'))).toBe('markdown')
    expect(resolveMaterialIconId(file('App.tsx'))).toBe('react_ts')
    expect(resolveMaterialIconId(file('main.ts'))).toBe('typescript')
  })

  it('matches extensions case-insensitively', () => {
    expect(resolveMaterialIconId(file('photo.PNG'))).toBe('image')
  })

  it('uses the shortest matching compound extension', () => {
    // "module.css" is not mapped, so it falls through to "css".
    expect(resolveMaterialIconId(file('styles.module.css'))).toBe('css')
  })

  it('returns the default file icon for an unknown extension', () => {
    expect(resolveMaterialIconId(file('mystery.xyz'))).toBe('file')
  })

  it('resolves named folders with open/closed variants, case-insensitively', () => {
    expect(resolveMaterialIconId(folder('src'))).toBe('folder-src')
    expect(resolveMaterialIconId(folder('src', true))).toBe('folder-src-open')
    expect(resolveMaterialIconId(folder('Components'))).toBe('folder-components')
  })

  it('falls back to the generic folder icon for unknown folders', () => {
    expect(resolveMaterialIconId(folder('whatever'))).toBe('folder')
    expect(resolveMaterialIconId(folder('whatever', true))).toBe('folder-open')
  })
})
