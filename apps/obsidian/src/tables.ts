import { EditorView } from '@codemirror/view'
import {
  canRunTable,
  isTableDraft,
  runTable,
  type TableAction,
  tableCommands,
  tableCsv,
  tableKeymap,
} from '@opal/core/tables'
import {
  editorLivePreviewField,
  MarkdownView,
  Menu,
  Notice,
  type Plugin,
  type TFile,
} from 'obsidian'
import { editableFile, hasVisibleSource } from './editor'
import { createUniqueFile } from './vault'

function paneEditor(pane: MarkdownView) {
  // Obsidian calls both editing modes 'source'; the CM field distinguishes them.
  if (!pane.file || pane.getMode() !== 'source') return
  const dom = pane.contentEl.querySelector<HTMLElement>('.cm-editor')
  const view = dom && EditorView.findFromDOM(dom)
  if (view && editableFile(view) === pane.file) return view
}

async function saveCsv(plugin: Plugin, file: TFile, csv: string) {
  try {
    const saved = await createUniqueFile(
      plugin.app,
      file.parent?.path ?? '/',
      file.basename,
      'csv',
      csv,
    )
    new Notice(`CSV saved to ${saved.path}.`)
  } catch (error) {
    const reason = error instanceof Error ? ` ${error.message}` : ''
    new Notice(`Could not save CSV.${reason}`)
  }
}

const notify = (message: string) => new Notice(message)

function execute(plugin: Plugin, view: EditorView, id: TableAction) {
  const file = editableFile(view)
  if (!file || !hasVisibleSource(view)) return false
  if (id !== 'csv') return runTable(view, id, notify)
  const csv = tableCsv(view)
  if (csv === null) return false
  void saveCsv(plugin, file, csv)
  return true
}

export function tableTools(plugin: Plugin, view: EditorView, button: HTMLElement) {
  if (canRunTable(view, 'insert')) {
    if (execute(plugin, view, 'insert')) view.focus()
    return
  }
  const commands = tableCommands.filter(({ id }) => canRunTable(view, id))
  if (!commands.length) {
    notify('Place the cursor in a Markdown table or on a line where you want to insert one.')
    return
  }
  const menu = new Menu().setUseNativeMenu(false).setNoIcon()
  const file = editableFile(view)
  for (const { id, label } of commands) {
    menu.addItem((item) =>
      item.setTitle(label).onClick(() => {
        if (!button.isConnected || editableFile(view) !== file) return
        if (execute(plugin, view, id)) view.focus()
      }),
    )
  }
  const { left, bottom } = button.getBoundingClientRect()
  menu.showAtPosition({ x: left, y: bottom }, button.ownerDocument)
}

export function registerTables(plugin: Plugin, enabled: () => boolean) {
  const { workspace } = plugin.app
  plugin.registerEditorExtension(
    tableKeymap((view) => {
      if (!enabled() || !view.hasFocus || !editableFile(view)) return false
      // Native Live Preview owns its widgets; Opal can still finish a raw pipe header.
      return (
        !view.state.field(editorLivePreviewField, false) ||
        (isTableDraft(view) && hasVisibleSource(view))
      )
    }, notify),
  )

  for (const { id, label } of tableCommands) {
    plugin.addCommand({
      id: `table-${id}`,
      name: `Table: ${label}`,
      editorCheckCallback: (checking, editor) => {
        if (!enabled()) return false
        const pane = workspace.getActiveViewOfType(MarkdownView)
        if (!pane?.file || pane.editor !== editor) return false
        const view = paneEditor(pane)
        if (!view || !hasVisibleSource(view) || !canRunTable(view, id)) return false
        return checking || execute(plugin, view, id)
      },
    })
  }

  // This remains available from inside a Live Preview table cell, where the
  // widget owns the caret and the raw Markdown operations are unavailable.
  plugin.addCommand({
    id: 'table-source-mode',
    name: 'Table: Switch to source mode',
    checkCallback: (checking) => {
      if (!enabled()) return false
      const pane = workspace.getActiveViewOfType(MarkdownView)
      const view = pane && paneEditor(pane)
      if (!pane || !view?.state.field(editorLivePreviewField, false)) return false
      if (!checking) {
        const { leaf } = pane
        const state = leaf.getViewState()
        void leaf
          .setViewState(
            { ...state, state: { ...state.state, mode: 'source', source: true } },
            leaf.getEphemeralState(),
          )
          .catch(() => {
            new Notice('Could not switch to source mode.')
          })
      }
      return true
    },
  })
}
