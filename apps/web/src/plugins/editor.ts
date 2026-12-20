import { EditorView } from '@codemirror/view'
import { insertDataview } from '@opal/core/dataview'
import { canFormat } from '@opal/core/format'
import { tabPanelDomId } from '../components/TabStrip'
import { state } from '../store'
import type { OpalPlugin } from './api'

// The palette owns focus while open. Resolve the current pane, not the first
// editor in the workspace or the last one that received a keystroke.
export function activeEditor(): EditorView | null {
  if (state.editorMutationFrozen || state.mode === 'read') return null
  const pane = document.getElementById(tabPanelDomId(state.activePaneId))
  const editor = pane?.querySelector<HTMLElement>('.editor-cm .cm-editor')
  return editor ? EditorView.findFromDOM(editor) : null
}

export const dataviewPlugin: OpalPlugin = {
  id: 'opal-dataview',
  name: 'Dataview',
  setup: ({ addCommand }) => {
    addCommand({
      id: 'opal:insert-dataview',
      name: 'Insert Dataview query',
      enabled: () => {
        const view = state.settings.modules.dataview && activeEditor()
        return !!view && canFormat(view)
      },
      run: () => {
        const view = activeEditor()
        if (view && canFormat(view)) insertDataview(view)
      },
    })
  },
}
