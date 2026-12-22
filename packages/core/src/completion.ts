import {
  closeCompletion,
  type Completion,
  type CompletionContext,
  type CompletionResult,
  insertCompletionText,
  pickedCompletion,
} from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { phraseContext, STOPWORDS } from './ngram'
import { isNonProse } from './prose'
import type { Snippet } from './snippets'

// Index words: a letter followed by 2+ word chars (>= 3 chars, skips pure numbers).
const WORD = /[A-Za-z]\w{2,}/g
const TYPED_WORD = /\w+/
const WORD_VALID_FOR = /^\w*$/
// The word being typed, in the n-gram model's word shape (see @opal/core/ngram).
const VAULT_TOKEN = /[\p{L}\p{N}\p{M}]+(?:['’-][\p{L}\p{N}\p{M}]+)*/u
// Characters that extend the typed word, so CM can keep filtering the last result locally.
const VAULT_VALID_FOR = /^[\p{L}\p{N}\p{M}'’-]*$/u
// Ranks map onto CM's boost range (99 down to 0), so this is the most worth sending.
const VAULT_LIMIT = 100

export interface WordModelClient {
  complete(context: string[], prefix: string, limit: number): Promise<string[]>
}

type WritingState = CompletionContext['state']

function isWritingPosition(state: WritingState, pos: number): boolean {
  for (const range of state.selection.ranges) {
    if (!range.empty) return false
  }

  const line = state.doc.lineAt(pos)
  const offset = pos - line.from
  if (offset >= 2) {
    const open = line.text.lastIndexOf('[[', offset - 2)
    if (open !== -1) {
      const close = line.text.indexOf(']', open + 2)
      if (close === -1 || close >= offset) return false
    }
  }

  // Resolve to the left so typing at the end of code content is still in code.
  // An inline span has a closing delimiter, so its end is already outside it.
  // A link destination or autolink ends where its last character is typed.
  let node = syntaxTree(state).resolveInner(pos, -1)
  for (;;) {
    const { name, parent } = node
    if (
      name === 'FencedCode' ||
      name === 'CodeBlock' ||
      name === 'URL' ||
      name === 'Autolink' ||
      (name === 'InlineCode' && pos < node.to)
    ) {
      return false
    }
    if (!parent) break
    node = parent
  }
  // Frontmatter, math and hashtags are not nodes in the Markdown tree.
  return !isNonProse(state, pos)
}

export function isWritingContext(context: CompletionContext): boolean {
  return isWritingPosition(context.state, context.pos)
}

function validWritingWord(text: string, _from: number, _to: number, state: WritingState): boolean {
  return WORD_VALID_FOR.test(text) && isWritingPosition(state, state.selection.main.head)
}

// Complete from words already present in the current document. CM fuzzy-matches
// and ranks the returned list against what the user has typed.
export function noteWordCompletions(
  context: CompletionContext,
  readDocText?: (doc: WritingState['doc']) => string,
): CompletionResult | null {
  const token = context.matchBefore(TYPED_WORD)
  if (!token) return null
  if (!context.explicit && token.text.length < 2) return null
  if (!isWritingContext(context)) return null
  const typed = token.text.toLowerCase()
  // A repeated spelling always ends the same way (added, typed, stopword or
  // already seen), so remember raw spellings and lowercase only new ones.
  const seenRaw = new Set<string>()
  const seen = new Set<string>()
  const options: Completion[] = []
  const doc = context.state.doc
  const text = readDocText ? readDocText(doc) : doc.toString()
  // exec() reuses one match slot per hit; matchAll() clones the regex and builds an
  // iterator result per word, which dominated long, repetitive notes.
  WORD.lastIndex = 0
  for (let m = WORD.exec(text); m; m = WORD.exec(text)) {
    const w = m[0]
    if (seenRaw.has(w)) continue
    seenRaw.add(w)
    const lw = w.toLowerCase()
    if (lw === typed || STOPWORDS.has(lw) || seen.has(lw)) continue
    seen.add(lw)
    options.push({ label: w, type: 'text' })
    if (options.length >= 1000) break
  }
  if (options.length === 0) return null
  return { from: token.from, options, validFor: validWritingWord }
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
  if (!isWritingContext(context)) return null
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
    validFor: (text, _from, _to, state) =>
      VAULT_VALID_FOR.test(text) &&
      !known.has(text.toLowerCase()) &&
      isWritingPosition(state, state.selection.main.head),
  }
}

export function snippetOptions(snippets: readonly Snippet[]): Completion[] {
  return snippets.map((s) => ({
    label: s.trigger,
    detail: `→ ${s.expansion}`,
    type: 'text',
    apply: s.expansion,
  }))
}

// CM fuzzy-filters ordinary candidates. Give an exact trigger the typed casing
// so a model-ranked word cannot beat it on CM's case penalty.
export function snippetCompletions(
  context: CompletionContext,
  readSnippets: () => readonly Snippet[],
): CompletionResult | null {
  const snippets = readSnippets()
  if (snippets.length === 0) return null
  const word = context.matchBefore(TYPED_WORD)
  if (!word || !isWritingContext(context)) return null

  const typed = word.text
  const folded = typed.toLowerCase()
  const options = snippetOptions(snippets)
  let exact = false
  for (const option of options) {
    const trigger = option.label
    const expansion = option.apply
    option.type = 'opal-substitution'
    option.apply = (view, completion, from, to) => {
      // A file watcher or setting can invalidate the menu without an editor transaction.
      const current = readSnippets().find((s) => s.trigger === trigger)
      if (!current || current.expansion !== expansion) {
        closeCompletion(view)
        return
      }
      view.dispatch({
        ...insertCompletionText(view.state, current.expansion, from, to),
        annotations: pickedCompletion.of(completion),
      })
    }
    if (option.label.toLowerCase() !== folded) continue
    exact = true
    if (option.label === typed) {
      option.boost = 2
    } else {
      option.displayLabel = option.label
      option.label = typed
      option.boost = 1
    }
  }

  return {
    from: word.from,
    options,
    validFor(text, from, to, state) {
      if (!validWritingWord(text, from, to, state)) return false
      if (text === typed) return true
      if (exact) return false
      const next = text.toLowerCase()
      return !snippets.some((snippet) => snippet.trigger.toLowerCase() === next)
    },
    // Re-rank immediately when typing or deleting reaches an exact trigger.
    update: (_result, _from, _to, updated) => snippetCompletions(updated, readSnippets),
  }
}
