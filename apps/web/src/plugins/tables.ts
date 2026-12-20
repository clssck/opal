import { EditorView } from '@codemirror/view'
import { canRunTable, runTable, tableCommands, tableCsv } from '@opal/core/tables'
import { tabPanelDomId } from '../components/TabStrip'
import { downloadFile } from '../download'
import { notify, state } from '../store'
import type { OpalPlugin } from './api'

// The palette owns focus while it is open. Resolve the current pane, not the
// first editor in the workspace or the last editor that received a keystroke.
function tableEditor(): EditorView | null {
  if (!state.settings.modules.tables || state.editorMutationFrozen || state.mode === 'read')
    return null
  const pane = document.getElementById(tabPanelDomId(state.activePaneId))
  const editor = pane?.querySelector<HTMLElement>('.editor-cm .cm-editor')
  return editor ? EditorView.findFromDOM(editor) : null
}

export const tablesPlugin: OpalPlugin = {
  id: 'opal-tables',
  name: 'Advanced Tables',
  setup: ({ addCommand }) => {
    for (const { id, label } of tableCommands) {
      addCommand({
        id: `opal:table-${id}`,
        name: `Table: ${label}`,
        enabled: () => {
          const view = tableEditor()
          return !!view && canRunTable(view, id)
        },
        run: () => {
          const view = tableEditor()
          if (!view) return
          if (id === 'csv') {
            const csv = tableCsv(view)
            if (csv !== null)
              downloadFile('table.csv', new Blob([csv], { type: 'text/csv;charset=utf-8' }))
          } else {
            runTable(view, id, notify)
          }
        },
      })
    }
  },
}
