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

  it('keeps Unicode letters, numbers, and underscores inside token boundaries', () => {
    expect(ftsQueryTerms('Café_2 Δelta v1.2')).toEqual(['café_2', 'δelta', 'v1', '2'])
    expect(ftsMatchQuery('Café_2 Δelta v1.2')).toBe('"café_2"* "δelta"* "v1"* "2"*')
  })

  it('does not carry tokenizer state across consecutive calls', () => {
    expect(ftsQueryTerms('one two')).toEqual(['one', 'two'])
    expect(ftsQueryTerms('THREE')).toEqual(['three'])
    expect(ftsMatchQuery('four')).toBe('"four"*')
  })

  it('returns an empty query when there are no searchable tokens', () => {
    expect(ftsQueryTerms('--- () ""')).toEqual([])
    expect(ftsMatchQuery('--- () ""')).toBe('')
  })
})
