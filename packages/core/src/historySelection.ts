import type { EditorView } from '@codemirror/view'

// CodeMirror's history records where the caret was before a command, not where
// the command left it, and lets typing within the group delay join its undo
// step. A selection-only update right after the command fixes both: Redo
// restores the command's own selection, and the next keystroke starts a new step.
export function recordSelection(view: EditorView): void {
  view.dispatch({ selection: view.state.selection })
}
