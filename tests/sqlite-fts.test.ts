import { describe, expect, it } from 'vitest'
import { ftsMatchQuery, ftsQueryTerms } from '../src/metadata/sqlite/fts'

describe('ftsMatchQuery', () => {
  it('turns plain words into prefix terms', () => {
    expect(ftsMatchQuery('alpha beta')).toBe('"alpha"* "beta"*')
  })

  it('tokenizes punctuation so FTS5 syntax characters are not executable', () => {
    expect(ftsMatchQuery('tag:#alpha/beta NEAR(foo) sqlite-wasm')).toBe(
      '"tag"* "alpha"* "beta"* "near"* "foo"* "sqlite"* "wasm"*',
    )
  })

  it('returns an empty query when there are no searchable tokens', () => {
    expect(ftsQueryTerms('--- () ""')).toEqual([])
    expect(ftsMatchQuery('--- () ""')).toBe('')
  })
})
