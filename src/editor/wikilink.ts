import {
  type Completion,
  type CompletionContext,
  type CompletionResult,
  insertCompletionText,
  pickedCompletion,
  startCompletion,
} from '@codemirror/autocomplete'
import { EditorView } from '@codemirror/view'
import { vaultTree } from '../store'
import { collectFiles } from '../tree'

// Matches an open, unclosed "[[…" ending at the cursor.
const WIKILINK_OPEN = /\[\[([^\]\n]*)$/
const STILL_OPEN = /^[^\]\n]*$/

const WIKILINK_CLOSE = ']]'

function applyWikilinkCompletion(
  view: EditorView,
  completion: Completion,
  from: number,
  to: number,
) {
  const trailing = view.state.sliceDoc(to, to + WIKILINK_CLOSE.length)
  let trailingCloseCount = 0
  if (trailing.startsWith(']')) trailingCloseCount = 1
  if (trailing === WIKILINK_CLOSE) trailingCloseCount = WIKILINK_CLOSE.length
  const replaceTo = to + trailingCloseCount

  view.dispatch({
    ...insertCompletionText(view.state, `${completion.label}${WIKILINK_CLOSE}`, from, replaceTo),
    annotations: pickedCompletion.of(completion),
  })
}

export function wikilinkCompletions(context: CompletionContext): CompletionResult | null {
  const open = context.matchBefore(WIKILINK_OPEN)
  if (!open) return null
  const files = collectFiles(vaultTree(), 'md')
  if (files.length === 0) return null
  const options: Completion[] = files.map((file) => ({
    label: file.basename,
    detail: file.path,
    type: 'text',
    // Reuse closing brackets already inserted by closeBrackets().
    apply: applyWikilinkCompletion,
  }))
  return { from: open.from + 2, options, validFor: STILL_OPEN }
}

// CM only auto-opens completion on word characters, so nudge it the moment the
// user finishes typing "[[". Deferred to a microtask: dispatching from inside an
// update listener is illegal.
export const wikilinkTrigger = EditorView.updateListener.of((update) => {
  if (!update.docChanged) return
  if (!update.transactions.some((tr) => tr.isUserEvent('input'))) return
  const head = update.state.selection.main.head
  if (head < 2 || update.state.sliceDoc(head - 2, head) !== '[[') return
  const { view } = update
  queueMicrotask(() => startCompletion(view))
})
