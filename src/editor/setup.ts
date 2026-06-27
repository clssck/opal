import { acceptCompletion, autocompletion } from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { searchKeymap } from '@codemirror/search'
import type { Extension } from '@codemirror/state'
import { drawSelection, EditorView, highlightActiveLine, keymap } from '@codemirror/view'
import { Table } from '@lezer/markdown'
import { snippetCompletions } from './snippets'
import { wikilinkCompletions, wikilinkTrigger } from './wikilink'
import { wordCompletions } from './words'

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
    ...defaultKeymap,
    ...historyKeymap,
    ...searchKeymap,
  ]),
]
