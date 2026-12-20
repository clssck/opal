import { EditorView, ViewPlugin } from '@codemirror/view'
import {
  canRunTable,
  isTableDraft,
  runTable,
  tableCommands,
  tableCsv,
  tableKeymap,
} from '@opal/core/tables'
import {
  editorEditorField,
  editorInfoField,
  editorLivePreviewField,
  MarkdownView,
  Notice,
  type Plugin,
  type TFile,
} from 'obsidian'
import { createUniqueFile } from './vault'

// The palette temporarily steals focus. Remember whether the Markdown source or
// a widget was active so a command cannot edit the table at a stale host caret.
const sourceFocus = ViewPlugin.fromClass(
  class {
    current: boolean

    private readonly focus = (event: FocusEvent) => {
      this.current = event.target === this.view.contentDOM
    }

    constructor(private readonly view: EditorView) {
      const active = view.root.activeElement
      this.current = !view.dom.contains(active) || active === view.contentDOM
      view.dom.addEventListener('focusin', this.focus, true)
    }

    destroy() {
      this.view.dom.removeEventListener('focusin', this.focus, true)
    }
  },
)

function editableFile(view: EditorView) {
  const { state } = view
  if (
    state.field(editorEditorField, false) !== view ||
    view.dom.parentElement?.closest('.cm-editor') ||
    state.readOnly ||
    !state.facet(EditorView.editable) ||
    view.composing
  )
    return
  return state.field(editorInfoField, false)?.file
}

function paneEditor(pane: MarkdownView) {
  // Obsidian calls both editing modes 'source'; the CM field distinguishes them.
  if (!pane.file || pane.getMode() !== 'source') return
  const dom = pane.contentEl.querySelector<HTMLElement>('.cm-editor')
  const view = dom && EditorView.findFromDOM(dom)
  if (view && editableFile(view) === pane.file) return view
}

function hasVisibleSource(view: EditorView) {
  const { head } = view.state.selection.main
  const { from, to } = view.state.doc.lineAt(head)
  return view.visibleRanges.some(
    (range) =>
      range.from <= head &&
      head <= range.to &&
      (from === to || (range.from < to && range.to > from)),
  )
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

export function registerTables(plugin: Plugin, enabled: () => boolean) {
  const { workspace } = plugin.app
  const notify = (message: string) => new Notice(message)
  plugin.registerEditorExtension([
    sourceFocus,
    tableKeymap((view) => {
      if (!enabled() || !view.hasFocus || !editableFile(view)) return false
      // Native Live Preview owns its widgets; Opal can still finish a raw pipe header.
      return (
        !view.state.field(editorLivePreviewField, false) ||
        (isTableDraft(view) && hasVisibleSource(view))
      )
    }, notify),
  ])

  for (const { id, label } of tableCommands) {
    plugin.addCommand({
      id: `table-${id}`,
      name: `Table: ${label}`,
      editorCheckCallback: (checking, editor) => {
        if (!enabled()) return false
        const pane = workspace.getActiveViewOfType(MarkdownView)
        if (!pane?.file || pane.editor !== editor) return false
        const view = paneEditor(pane)
        if (!view?.plugin(sourceFocus)?.current) return false
        if (view.state.field(editorLivePreviewField, false) && !hasVisibleSource(view)) return false
        if (!canRunTable(view, id)) return false
        if (checking) return true
        if (id !== 'csv') return runTable(view, id, notify)
        const csv = tableCsv(view)
        if (csv === null) return false
        void saveCsv(plugin, pane.file, csv)
        return true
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
