import { Transaction } from '@codemirror/state'
import {
  generateTocList,
  hasToc,
  parseHeadings,
  tocCommand,
  updateTocInContent,
} from '@opal/core/toc'
import type { Editor, Plugin, TAbstractFile, TFile } from 'obsidian'
import { replaceNoteText, sourceEditor } from './noteEdit'

interface Draft {
  file: TFile
  path: string
  // An edit followed by undo need not produce a save. Don't retain a closed pane.
  editor: WeakRef<Editor>
  revision: number
  renameRevision: number
}

function userChange(tr: Transaction) {
  return (
    !tr.annotation(Transaction.remote) &&
    (tr.isUserEvent('input') ||
      tr.isUserEvent('delete') ||
      tr.isUserEvent('move') ||
      tr.isUserEvent('undo') ||
      tr.isUserEvent('redo'))
  )
}

function noteName(file: TFile) {
  return file.path.slice(0, -3)
}

export class NativeToc {
  private drafts = new WeakMap<TAbstractFile, Draft>()
  private readonly renamed = new WeakMap<TAbstractFile, number>()
  private renameRevision = 0

  constructor(
    private readonly plugin: Plugin,
    private enabled: boolean,
    private readonly notice: (message: string) => void,
  ) {
    plugin.addCommand({
      id: 'insert-toc',
      name: 'Insert table of contents',
      editorCheckCallback: (checking, editor, { file }) => {
        if (!this.enabled || !file || file.extension.toLowerCase() !== 'md') return false
        if (!checking) this.command(file, editor)
        return true
      },
    })
    const { vault } = plugin.app
    plugin.registerEvent(
      vault.on('modify', (entry) => {
        const draft = this.drafts.get(entry)
        if (draft) void this.refresh(draft)
      }),
    )
    plugin.registerEvent(
      vault.on('rename', (entry) => {
        this.drafts.delete(entry)
        this.renamed.set(entry, ++this.renameRevision)
      }),
    )
    plugin.registerEvent(
      vault.on('delete', (entry) => {
        this.drafts.delete(entry)
      }),
    )
    plugin.register(() => this.setEnabled(false))
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    if (!enabled) this.drafts = new WeakMap()
  }

  private command(file: TFile, editor: Editor) {
    const { vault, workspace } = this.plugin.app
    try {
      if (vault.getFileByPath(file.path) !== file || sourceEditor(workspace, file) !== editor) {
        this.notice('This note changed. Try again.')
        return
      }
      const source = editor.getValue()
      const result = tocCommand(source, noteName(file), editor.getCursor().line)
      if (result.kind === 'edit') {
        this.drafts.delete(file)
        replaceNoteText(editor, source, result.content, 'opal-toc')
      } else if (result.kind === 'no-headings') {
        this.notice('This note has no headings.')
      } else {
        this.notice(
          'Check the table of contents markers or move the cursor to a plain Markdown line.',
        )
      }
    } catch (error) {
      this.report(error)
    }
  }

  // Obsidian's editor-change also fires for disk reloads and plugin writes. Only
  // arm a save for a user transaction in the active, outer Markdown editor.
  edited(file: TFile, editor: Editor, transactions: readonly Transaction[]) {
    if (!this.enabled) return
    const draft = this.drafts.get(file)
    const active = this.plugin.app.workspace.activeEditor
    if (
      file.extension.toLowerCase() !== 'md' ||
      active?.file !== file ||
      active.editor !== editor ||
      transactions.some((tr) => tr.docChanged && !userChange(tr))
    ) {
      if (draft?.editor.deref() === editor) this.drafts.delete(file)
      return
    }
    if (draft?.editor.deref() === editor && draft.path === file.path) {
      draft.revision++
      draft.renameRevision = this.renameRevision
    } else {
      this.drafts.set(file, {
        file,
        path: file.path,
        editor: new WeakRef(editor),
        revision: 0,
        renameRevision: this.renameRevision,
      })
    }
  }

  private async refresh(draft: Draft) {
    const { vault, workspace } = this.plugin.app
    const { file, path } = draft
    const revision = ++draft.revision
    const latest = () => this.drafts.get(file) === draft && draft.revision === revision
    const current = () => {
      if (!latest() || file.path !== path || vault.getFileByPath(path) !== file) return false
      // Files and folders are moved in place, including a move away and back.
      if (draft.renameRevision !== this.renameRevision) {
        for (let folder = file.parent; folder; folder = folder.parent) {
          if ((this.renamed.get(folder) ?? 0) > draft.renameRevision) return false
        }
      }
      return true
    }
    let waitingForSave = false
    try {
      const editor = draft.editor.deref()
      if (!editor || !current()) return
      const source = editor.getValue()
      if (!hasToc(source)) return
      const next = updateTocInContent(
        source,
        generateTocList(parseHeadings(source), noteName(file)),
      )
      if (next === null || next === source || sourceEditor(workspace, file) !== editor) return

      // A modify event isn't necessarily our save. Don't turn sync or a prior
      // version finishing its save into an edit of a newer draft.
      const saved = await vault.read(file)
      if (!current() || sourceEditor(workspace, file) !== editor || editor.getValue() !== source)
        return
      if (saved !== source && saved.replaceAll('\r\n', '\n') !== source) {
        waitingForSave = true
        return
      }
      replaceNoteText(editor, source, next, 'opal-toc')
    } catch (error) {
      if (current()) this.report(error)
    } finally {
      if (!waitingForSave && latest()) this.drafts.delete(file)
    }
  }

  private report(error: unknown) {
    this.notice(error instanceof Error ? error.message : 'Could not update the table of contents.')
  }
}
