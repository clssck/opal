import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { phraseContext, STOPWORDS } from '../metadata/ngram'
import { docText } from './docText'

// Index words: a letter followed by 2+ word chars (>= 3 chars, skips pure numbers).
const WORD = /[A-Za-z]\w{2,}/g
// The word being typed, in the n-gram model's word shape (see ../metadata/ngram).
const VAULT_TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’-][\p{L}\p{N}\p{M}]+)*/u
// Characters that extend the typed word, so CM can keep filtering the last result locally.
const VAULT_VALID_FOR = /^[\p{L}\p{N}\p{M}'’-]*$/u
// Ranks map onto CM's boost range (99 down to 0), so this is the most worth sending.
const VAULT_LIMIT = 100

export interface WordModelClient {
  complete(context: string[], prefix: string, limit: number): Promise<string[]>
}

// Complete from words already present in the current document. CM fuzzy-matches
// and ranks the returned list against what the user has typed.
export function noteWordCompletions(context: CompletionContext): CompletionResult | null {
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

// Complete from the words of the whole vault, ranked by the n-gram model in the
// metadata worker using the one or two words before the cursor. Explicit
// completion (Ctrl-Space) with nothing typed predicts the next word.
//
// One round trip per word: the result stays valid while the word grows, and CM
// narrows it locally, so typing never waits on the worker. The model's rank
// becomes the boost; labels match the typed case so CM's case penalty can't
// reorder them, while `apply` inserts the vault's spelling.
export async function vaultWordCompletions(
  context: CompletionContext,
  client: WordModelClient,
): Promise<CompletionResult | null> {
  const token = context.matchBefore(VAULT_TOKEN)
  const prefix = token?.text ?? ''
  if (!context.explicit && prefix.length < 2) return null
  if (context.matchBefore(/\[\[[^\]\n]*$/)) return null
  const from = token?.from ?? context.pos
  const line = context.state.doc.lineAt(from)
  const before = context.state.sliceDoc(Math.max(line.from, from - 200), from)
  const words = await client.complete(phraseContext(before), prefix, VAULT_LIMIT)
  if (context.aborted || words.length === 0) return null
  const typedCase = prefix !== prefix.toLowerCase()
  const options = words.map((word, rank): Completion => {
    const label = typedCase ? word : word.toLowerCase()
    return label === word
      ? { label, boost: 99 - rank, type: 'text' }
      : { label, displayLabel: word, apply: word, boost: 99 - rank, type: 'text' }
  })
  // Once the typed text is itself one of the words, ask again: the model leaves out
  // the word being typed, so Enter after a finished word makes a newline instead of
  // accepting the word that is already there.
  const known = new Set(words.map((word) => word.toLowerCase()))
  return {
    from,
    options,
    validFor: (text) => VAULT_VALID_FOR.test(text) && !known.has(text.toLowerCase()),
  }
}
