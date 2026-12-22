import type { CanvasView } from '@opal/canvas-ui'
import { CANVAS_EXTENSION, isCanvasPath } from '@opal/core/modules'
import { type App, EditableFileView, Modal, Notice, type TFile, type WorkspaceLeaf } from 'obsidian'
import { createUniqueFile, vaultActions } from './vault'

export const CANVAS_VIEW = 'opal-canvas'

export class OpalCanvasView extends EditableFileView {
  private session?: CanvasSession

  constructor(
    leaf: WorkspaceLeaf,
    private readonly enabled: () => boolean,
  ) {
    super(leaf)
    this.icon = 'layout-dashboard'
    this.contentEl.addClass('opal-canvas-view')
  }

  getViewType() {
    return CANVAS_VIEW
  }

  canAcceptExtension(extension: string) {
    return extension.toLowerCase() === CANVAS_EXTENSION
  }

  onload() {
    super.onload()
    this.registerEvent(
      this.app.vault.on('modify', (file) => {
        if (this.session?.file === file) void this.session.reload()
      }),
    )
    this.register(() => this.detach())
  }

  async onLoadFile(file: TFile) {
    const previous = this.detach()
    const session = new CanvasSession(this.app, file, this.contentEl)
    this.session = session
    await Promise.all([previous, super.onLoadFile(file)])
    if (this.session === session) await session.setEnabled(this.enabled())
  }

  async onUnloadFile(file: TFile) {
    if (this.session?.file === file) await this.detach()
    await super.onUnloadFile(file)
  }

  async onRename(file: TFile) {
    if (this.session?.file === file && !isCanvasPath(file.path)) await this.detach()
    await super.onRename(file)
  }

  protected async onClose() {
    await this.detach()
    await super.onClose()
  }

  refreshModule(enabled: boolean) {
    void this.session?.setEnabled(enabled)
  }

  private detach() {
    const session = this.session
    this.session = undefined
    return session?.close()
  }
}

// A leaf can switch files while a write is in flight. Keep the revision and the
// write queue bound to its original TFile, which follows moves and renames.
class CanvasSession {
  private editor?: CanvasView
  private active = false
  private saved = ''
  private draft = ''
  private needsRead = false
  private pending?: Promise<void>

  constructor(
    private readonly app: App,
    readonly file: TFile,
    private readonly content: HTMLElement,
  ) {}

  setEnabled(enabled: boolean) {
    const canvas = isCanvasPath(this.file.path)
    this.active = enabled && canvas
    if (this.active) return this.reload()
    this.unmount()
    this.message(
      canvas
        ? 'Opal Canvas is disabled. Enable Canvas in Opal settings to edit this file.'
        : 'This is not an Opal canvas file.',
    )
    return this.pending
  }

  close() {
    this.active = false
    this.unmount()
    return this.pending
  }

  private unmount() {
    this.editor?.setReadOnly(true)
    this.editor?.destroy()
    this.editor = undefined
    this.content.empty()
  }

  private message(text: string) {
    const status = this.content.createDiv({ cls: 'opal-canvas-status', attr: { role: 'status' } })
    status.createEl('p', { text })
    return status
  }

  reload() {
    if (!this.active) return
    this.needsRead = true
    return this.sync()
  }

  private sync() {
    // Coalesce edits while a save runs. Even on close, drain committed edits
    // before stopping; never replace a dirty editor with a late vault read.
    return (this.pending ??= Promise.resolve().then(async () => {
      try {
        while (this.draft !== this.saved || (this.active && this.needsRead)) {
          if (this.draft !== this.saved) await this.persist(this.draft)
          else await this.read()
        }
      } finally {
        this.pending = undefined
      }
    }))
  }

  private async read() {
    this.needsRead = false
    try {
      // Dynamic on purpose: the editor initializes on the first mount, not at
      // plugin load. The single CommonJS bundle inlines it, so nothing is
      // fetched, and the staleness check below covers the extra turn.
      const { mountCanvas } = await import('@opal/canvas-ui')
      const source = await this.app.vault.read(this.file)
      if (!this.active || this.needsRead || this.draft !== this.saved) return
      if (this.editor) {
        if (source === this.saved) return
        // Finish any text input before deciding whether this is a clean reload.
        this.editor.setReadOnly(true)
        if (this.draft === this.saved) {
          this.editor.setSource(source)
          this.saved = this.draft = source
        }
        this.editor.setReadOnly(false)
        return
      }
      this.content.empty()
      this.saved = this.draft = source
      const { file } = this
      this.editor = mountCanvas(this.content, {
        ...vaultActions(this.app, file),
        source,
        get path() {
          return file.path
        },
        onChange: (next) => {
          this.draft = next
          void this.sync()
        },
      })
    } catch (error) {
      if (!this.active || this.needsRead || this.draft !== this.saved) return
      this.unmount()
      const reason = error instanceof Error ? error.message : 'Invalid canvas data.'
      const status = this.message(`Could not open this canvas. ${reason}`)
      status.createEl('button', { text: 'Retry' }).onclick = () => void this.reload()
    }
  }

  private async persist(next: string) {
    const { vault } = this.app
    const { file } = this
    try {
      await vault.process(file, (current) => {
        if (!isCanvasPath(file.path) || vault.getFileByPath(file.path) !== file)
          throw new Error('The original canvas is no longer available.')
        if (current !== this.saved && current !== next)
          throw new Error('The canvas changed in another editor.')
        return next
      })
      this.saved = next
    } catch (error) {
      if (this.active) this.unmount()
      const local = this.draft
      this.draft = this.saved
      this.needsRead = true
      const reason = error instanceof Error ? error.message : 'Could not save this canvas.'
      try {
        const copy = await createUniqueFile(
          this.app,
          file.parent?.path ?? '/',
          `${file.basename} (recovered)`,
          CANVAS_EXTENSION,
          local,
        )
        new Notice(`${reason} Your edits were saved to ${copy.path}.`, 10000)
      } catch {
        // If even a separate file cannot be created, keep the exact local
        // source accessible independently of the closing or reused leaf.
        const modal = new Modal(this.app)
        modal.titleEl.setText(`Could not save ${file.name}`)
        modal.contentEl.createEl('p', {
          text: `${reason} Copy your edits before closing this window.`,
        })
        const text = modal.contentEl.createEl('textarea', {
          cls: 'opal-canvas-recovery',
          attr: { 'aria-label': 'Unsaved canvas data' },
        })
        text.readOnly = true
        text.value = local
        modal.open()
        text.select()
      }
    }
  }
}
