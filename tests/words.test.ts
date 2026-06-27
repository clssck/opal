import { CompletionContext } from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { wordCompletions } from '../src/editor/words'

// wordCompletions is a pure CompletionContext -> CompletionResult source, so it
// can be exercised without a DOM/EditorView. The completion is requested at the
// end of `doc` (i.e. right after the final token the user is typing).
function completeAtEnd(doc: string, explicit = false) {
  const ctx = new CompletionContext(EditorState.create({ doc }), doc.length, explicit)
  return wordCompletions(ctx)
}

describe('wordCompletions', () => {
  it('suggests a distinctive word already present in the document', () => {
    const res = completeAtEnd('Polymorphism rocks\nPoly')
    expect(res).not.toBeNull()
    expect(res?.options.map((o) => o.label)).toContain('Polymorphism')
    // anchored at the start of the token being typed, so accepting replaces it
    expect(res?.from).toBe('Polymorphism rocks\n'.length)
  })

  it('excludes stopwords and the exact word being typed', () => {
    const labels = completeAtEnd('the theorem\ntheo')?.options.map((o) => o.label) ?? []
    expect(labels).toContain('theorem')
    expect(labels).not.toContain('the') // stopword
    expect(labels).not.toContain('theo') // the token under the cursor
  })

  it('deduplicates repeated words case-insensitively', () => {
    const labels = completeAtEnd('Apple apple APPLE\nApp')?.options.map((o) => o.label) ?? []
    expect(labels.filter((l) => l.toLowerCase() === 'apple')).toHaveLength(1)
  })

  it('returns null inside an unclosed wikilink (that popup owns it)', () => {
    expect(completeAtEnd('Polymorphism\n[[Poly')).toBeNull()
  })

  it('needs at least two typed chars unless completion is explicit', () => {
    expect(completeAtEnd('hello world\nh')).toBeNull()
    expect(completeAtEnd('hello world\nh', true)).not.toBeNull()
  })
})
