import { EditorView, ViewPlugin } from '@codemirror/view'
import { canFormat } from '@opal/core/format'
import {
  editorEditorField,
  editorInfoField,
  editorLivePreviewField,
  type MarkdownView,
} from 'obsidian'

export function paneEditor(pane: MarkdownView) {
  if (!pane.file || pane.getMode() !== 'source') return
  const dom = pane.contentEl.querySelector<HTMLElement>('.cm-editor')
  const view = dom && EditorView.findFromDOM(dom)
  if (view && editableFile(view) === pane.file) return view
}

// A palette or toolbar can take focus without changing the source selection.
// A nested Live Preview editor, however, owns its own independent selection.
export const sourceFocus = ViewPlugin.fromClass(
  class {
    current: boolean

    private readonly focus = (event: FocusEvent) => {
      if (this.view.scrollDOM.contains(event.target as Node)) {
        this.current = event.target === this.view.contentDOM
      }
    }

    constructor(private readonly view: EditorView) {
      const active = view.root.activeElement
      this.current = !view.scrollDOM.contains(active) || active === view.contentDOM
      view.dom.addEventListener('focusin', this.focus, true)
    }

    destroy() {
      this.view.dom.removeEventListener('focusin', this.focus, true)
    }
  },
)

export function editableFile(view: EditorView) {
  const { state } = view
  if (
    state.field(editorEditorField, false) !== view ||
    view.dom.parentElement?.closest('.cm-editor') ||
    !canFormat(view)
  )
    return
  return state.field(editorInfoField, false)?.file
}

export function hasVisibleSource(view: EditorView) {
  if (!view.plugin(sourceFocus)?.current) return false
  if (!view.state.field(editorLivePreviewField, false)) return true
  const { head } = view.state.selection.main
  const { from, to } = view.state.doc.lineAt(head)
  return view.visibleRanges.some(
    (range) =>
      range.from <= head &&
      head <= range.to &&
      (from === to || (range.from < to && range.to > from)),
  )
}
