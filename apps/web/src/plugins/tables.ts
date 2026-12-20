import { canRunTable, runTable, tableCommands, tableCsv } from '@opal/core/tables'
import { downloadFile } from '../download'
import { notify, state } from '../store'
import type { OpalPlugin } from './api'
import { activeEditor } from './editor'

export const tablesPlugin: OpalPlugin = {
  id: 'opal-tables',
  name: 'Advanced Tables',
  setup: ({ addCommand }) => {
    for (const { id, label } of tableCommands) {
      addCommand({
        id: `opal:table-${id}`,
        name: `Table: ${label}`,
        enabled: () => {
          const view = state.settings.modules.tables && activeEditor()
          return !!view && canRunTable(view, id)
        },
        run: () => {
          const view = state.settings.modules.tables && activeEditor()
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
