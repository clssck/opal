import { acceptCompletion, autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { searchKeymap } from '@codemirror/search'
import type { Extension } from '@codemirror/state'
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

// Static editor extensions shared by every document. The Catppuccin theme is
// applied separately through a Compartment so it can swap on flavor change.
// autocompletion() bundles Enter/arrow keys; Tab->accept is added in the keymap below.
export const baseExtensions: Extension[] = [
  markdown({ codeLanguages: languages, extensions: [Table] }),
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
