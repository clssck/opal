import {
  acceptCompletion,
  autocompletion,
  type CompletionContext,
  type CompletionResult,
  closeBrackets,
  closeBracketsKeymap,
  completionStatus,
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
import {
  noteWordCompletions,
  snippetCompletions,
  vaultWordCompletions,
} from '@opal/core/completion'
import { applyFormat, canFormat, type FormatAction } from '@opal/core/format'
import { tableKeymap } from '@opal/core/tables'
import { getMetadata, notify, state } from '../store'
import { docText } from './docText'
import { wikilinkCompletions, wikilinkTrigger } from './wikilink'

// Editor formatting shortcuts (Obsidian parity): Mod+B/I/K apply the same wrap/
// link actions as the toolbar. Returning true marks the key handled, so the global
// hotkey handler (which also binds Mod+B) skips it while the editor is focused.
// Listed before defaultKeymap so they win its Mod-i (selectParentSyntax) binding.
const formatBinding = (key: string, action: FormatAction): KeyBinding => ({
  key,
  run: (view) => {
    if (state.editorMutationFrozen || !canFormat(view)) return false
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

// Invalidates Dataview decorations when the module or vault index availability changes.
export const dataviewConfigurationChanged = StateEffect.define<null>()

export const diagramsConfigurationChanged = StateEffect.define<null>()

// Refresh task query fences and note boxes when the planner configuration changes.
export const tasksConfigurationChanged = StateEffect.define<null>()

export const autoClosingBrackets: Extension = [
  Prec.highest(
    EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{', '<'] } }]),
  ),
  closeBrackets(),
  keymap.of(closeBracketsKeymap),
]

function wordCompletions(
  context: CompletionContext,
): CompletionResult | null | Promise<CompletionResult | null> {
  switch (state.settings.wordCompletion) {
    case 'vault': {
      const client = getMetadata()
      return client ? vaultWordCompletions(context, client) : null
    }
    case 'note':
      return noteWordCompletions(context, docText)
    case 'off':
      return null
  }
}

export const baseExtensions: Extension[] = [
  EditorView.lineWrapping,
  history(),
  drawSelection(),
  highlightActiveLine(),
  autocompletion({
    override: [
      wikilinkCompletions,
      (context) => snippetCompletions(context, () => state.snippets),
      wordCompletions,
    ],
    icons: false,
    interactionDelay: 0,
    // The list shows ~8 rows; rendering and measuring 100 cost ~1.5 ms per keystroke.
    maxRenderedOptions: 20,
  }),
  wikilinkTrigger,
  autoClosingBrackets,
  tableKeymap(
    () => state.settings.modules.tables && !state.editorMutationFrozen,
    (message) => notify(message),
  ),
  keymap.of([
    // While a completion is pending, Tab must not fall through: Chrome would move
    // focus out of the editor (into the scrollable list).
    {
      key: 'Tab',
      run: (view) => acceptCompletion(view) || completionStatus(view.state) === 'pending',
    },
    formatBinding('Mod-b', 'bold'),
    formatBinding('Mod-i', 'italic'),
    formatBinding('Mod-k', 'link'),
    ...defaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
  ]),
]
