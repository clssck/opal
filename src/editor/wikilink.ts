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
import { markdownFilesForTree } from '../tree'
import type { TFolder } from '../types'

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

// The completion list depends only on the (immutable) tree snapshot, so build it
// once per tree instead of on every "[[" trigger.
const completionCache = new WeakMap<TFolder, readonly Completion[]>()

function wikilinkOptionsForTree(tree: TFolder): readonly Completion[] {
  let options = completionCache.get(tree)
  if (!options) {
    options = markdownFilesForTree(tree).map(
      (file): Completion => ({
        label: file.basename,
        detail: file.path,
        type: 'text',
        // Reuse closing brackets already inserted by closeBrackets().
        apply: applyWikilinkCompletion,
      }),
    )
    completionCache.set(tree, options)
  }
  return options
}

export function wikilinkCompletions(context: CompletionContext): CompletionResult | null {
  const open = context.matchBefore(WIKILINK_OPEN)
  if (!open) return null
  const tree = vaultTree()
  if (!tree || markdownFilesForTree(tree).length === 0) return null
  return { from: open.from + 2, options: wikilinkOptionsForTree(tree), validFor: STILL_OPEN }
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
