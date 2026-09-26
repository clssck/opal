import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { docText } from './docText'

// Common short function words not worth completing.
const STOPWORDS = new Set([
  'the',
  'and',
  'but',
  'for',
  'are',
  'was',
  'were',
  'this',
  'that',
  'with',
  'from',
  'have',
  'has',
  'had',
  'not',
  'you',
  'your',
  'they',
  'them',
  'then',
  'than',
  'what',
  'when',
  'will',
  'would',
  'there',
  'their',
  'which',
])

// Index words: a letter followed by 2+ word chars (>= 3 chars, skips pure numbers).
const WORD = /[A-Za-z]\w{2,}/g

// Complete from words already present in the current document. CM fuzzy-matches
// and ranks the returned list against what the user has typed.
export function wordCompletions(context: CompletionContext): CompletionResult | null {
  const token = context.matchBefore(/\w+/)
  if (!token) return null
  if (!context.explicit && token.text.length < 2) return null
  if (context.matchBefore(/\[\[[^\]\n]*$/)) return null // the [[wikilink]] popup owns this
  const typed = token.text.toLowerCase()
  const seen = new Set<string>()
  const options: Completion[] = []
  for (const m of docText(context.state.doc).matchAll(WORD)) {
    const w = m[0]
    const lw = w.toLowerCase()
    if (lw === typed || STOPWORDS.has(lw) || seen.has(lw)) continue
    seen.add(lw)
    options.push({ label: w, type: 'text' })
    if (options.length >= 1000) break
  }
  if (options.length === 0) return null
  return { from: token.from, options, validFor: /^\w*$/ }
}
