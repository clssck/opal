import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import type { LanguageDescription } from '@codemirror/language'
import { searchKeymap } from '@codemirror/search'
import { EditorState, type Extension, Prec, StateEffect } from '@codemirror/state'
import {
  drawSelection,
  EditorView,
  highlightActiveLine,
  type KeyBinding,
  keymap,
} from '@codemirror/view'
import { Table } from '@lezer/markdown'
import { applyFormat, type FormatAction } from './format'
import { snippetCompletions } from './snippets'
import { wikilinkCompletions, wikilinkTrigger } from './wikilink'
import { wordCompletions } from './words'

// Editor formatting shortcuts (Obsidian parity): Mod+B/I/K apply the same wrap/
// link actions as the toolbar. Returning true marks the key handled, so the global
// hotkey handler (which also binds Mod+B) skips it while the editor is focused.
// Listed before defaultKeymap so they win its Mod-i (selectParentSyntax) binding.
const formatBinding = (key: string, action: FormatAction): KeyBinding => ({
  key,
  run: (view) => {
    applyFormat(view, action)
    return true
  },
})

// Markdown syntax support is compartmentalized by EditorPane so the broad
// fenced-code language registry can load after the first editor paint.
// Tables stay enabled in both the initial and upgraded configs.
//
// Memoized: every call builds a new Language, and a cached state restored with a
// different Language instance discards its parse tree (full reparse). The empty
// registry shares one instance; a loaded registry is keyed by array identity.
let emptyMarkdown: Extension | null = null
const loadedMarkdown = new WeakMap<readonly LanguageDescription[], Extension>()

export function markdownExtension(codeLanguages: readonly LanguageDescription[] = []): Extension {
  if (codeLanguages.length === 0) {
    emptyMarkdown ??= markdown({ codeLanguages, extensions: [Table] })
    return emptyMarkdown
  }
  let extension = loadedMarkdown.get(codeLanguages)
  if (!extension) {
    extension = markdown({ codeLanguages, extensions: [Table] })
    loadedMarkdown.set(codeLanguages, extension)
  }
  return extension
}

// Dispatched by EditorPane whenever a new vault tree snapshot is published, so
// live preview can re-resolve links without a document or selection change.
export const vaultTreeChanged = StateEffect.define<null>()

export const autoClosingBrackets: Extension = [
  Prec.highest(
    EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', '<'] } }]),
  ),
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
]

export const baseExtensions: Extension[] = [
  EditorView.lineWrapping,
  history(),
  drawSelection(),
  highlightActiveLine(),
  autocompletion({
    override: [wikilinkCompletions, snippetCompletions, wordCompletions],
    icons: false,
    interactionDelay: 0,
  }),
  wikilinkTrigger,
  autoClosingBrackets,
  keymap.of([
    { key: 'Tab', run: acceptCompletion },
    formatBinding('Mod-b', 'bold'),
    formatBinding('Mod-i', 'italic'),
    formatBinding('Mod-k', 'link'),
    ...defaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
  ]),
]
