import type { CompletionContext, CompletionResult } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { snippetOptions } from '../snippets'
import { state } from '../store'

// Markdown code constructs where prose expansions would be noise. Names match the
// Lezer markdown tree (see livePreview.ts collectProtectedRanges).
const CODE_NODES: Record<string, true> = {
  FencedCode: true,
  CodeBlock: true,
  InlineCode: true,
}
// Keep a local structural node view to avoid a @lezer/common phantom import.
type Node = {
  readonly name: string
  readonly parent: Node | null
}

function inCode(context: CompletionContext): boolean {
  let node: Node | null = syntaxTree(context.state).resolveInner(context.pos, -1)
  while (node) {
    if (CODE_NODES[node.name]) return true
    node = node.parent
  }
  return false
}

// Offer every defined snippet at the current word; CM fuzzy-matches/ranks them
// against what was typed. Accepting replaces the word with the expansion (plain
// string apply — literal, no tabstops). Suppressed inside code spans/blocks.
export function snippetCompletions(context: CompletionContext): CompletionResult | null {
  if (state.snippets.length === 0) return null
  const word = context.matchBefore(/\w+/)
  if (!word || (word.from === word.to && !context.explicit)) return null
  if (inCode(context)) return null
  if (context.matchBefore(/\[\[[^\]\n]*$/)) return null
  return { from: word.from, options: snippetOptions(state.snippets), validFor: /^\w*$/ }
}
