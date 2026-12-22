import { chooseTemplate, configureTemplates, promptTemplate } from '@opal/core/template-ui'
import {
  movedTemplates,
  readTemplateSettings,
  renderTemplate,
  type TemplateContext,
  type TemplateSettings,
  templateFiles,
} from '@opal/core/templates'
import {
  ButtonComponent,
  type Editor,
  MarkdownView,
  Notice,
  type Plugin,
  Setting,
  TFile,
  TFolder,
} from 'obsidian'
import { AutomaticTemplates, captureTemplateSelection } from './automaticTemplates'
import {
  childPath,
  currentFolder,
  ensureFolderNote,
  explorerNote,
  folderNote,
  folderPath,
} from './folderNotes'
import { NativeWaypoint } from './waypoint'

export class NativeFolders {
  private readonly waypoint: NativeWaypoint
  private readonly automatic: AutomaticTemplates
  private readonly creating = new Set<string>()
  private lifetime = new AbortController()
  private running = true
  private enabled: boolean
  private templateSettings: TemplateSettings

  constructor(
    private readonly plugin: Plugin,
    enabled: boolean,
    saved: unknown,
    private readonly persist: () => void,
  ) {
    this.templateSettings = readTemplateSettings(saved)
    this.enabled = enabled
    this.waypoint = new NativeWaypoint(plugin, enabled)
    const { vault, workspace } = plugin.app
    this.automatic = new AutomaticTemplates(vault, workspace, {
      settings: () => this.templateSettings,
      render: (source, path, signal) => this.render(source, { path }, signal),
      retitling: (file) => {
        const focus = activeDocument.activeElement
        return (
          (focus?.matches('[contenteditable="true"], input') &&
            focus.closest<HTMLElement>('.nav-file-title[data-path]')?.dataset.path === file.path) ||
          (workspace.getActiveFile() === file &&
            !!focus?.closest('.inline-title, .view-header-title[contenteditable="true"]'))
        )
      },
      error: (error) => this.report('Could not apply the folder template.', error),
    })

    plugin.registerEvent(
      vault.on('rename', (entry, oldPath) => {
        const next = movedTemplates(this.templateSettings, oldPath, entry.path)
        if (next !== this.templateSettings) {
          this.templateSettings = next
          this.persist()
        }
        this.automatic.renamed()
      }),
    )
    plugin.registerEvent(vault.on('delete', () => this.automatic.deleted()))
    plugin.registerEvent(
      workspace.on('editor-change', (editor, info) => {
        if (info.file) this.automatic.edited(info.file, editor)
      }),
    )
    const click = (event: MouseEvent) => {
      if (!this.enabled) return
      const note = explorerNote(vault, event)
      if (!note) return
      event.preventDefault()
      event.stopPropagation()
      this.run('Could not open the folder note.', (signal) => this.open(note, signal))
    }
    // A plugin-level registerDomEvent cleanup would retain every closed popout.
    const explorerDocs = new Set<Document>()
    const watchExplorer = (doc: Document) => {
      if (explorerDocs.has(doc)) return
      explorerDocs.add(doc)
      doc.addEventListener('click', click, true)
    }
    const unwatchExplorer = (doc: Document) => {
      if (explorerDocs.delete(doc)) doc.removeEventListener('click', click, true)
    }
    watchExplorer(document)
    plugin.registerEvent(workspace.on('window-open', ({ doc }) => watchExplorer(doc)))
    plugin.registerEvent(workspace.on('window-close', ({ doc }) => unwatchExplorer(doc)))
    plugin.register(() => {
      for (const doc of explorerDocs) unwatchExplorer(doc)
    })
    plugin.registerEvent(
      workspace.on('file-menu', (menu, folder) => {
        if (!this.enabled || !(folder instanceof TFolder)) return
        const existing = folderNote(vault, folder)
        menu.addSeparator()
        menu.addItem((item) =>
          item
            .setTitle(existing ? 'Open folder note' : 'Create folder note')
            .setIcon('file-text')
            .onClick(() =>
              this.run('Could not open the folder note.', (signal) =>
                this.openHome(folder, false, signal),
              ),
            ),
        )
        if (!existing)
          menu.addItem((item) =>
            item
              .setTitle('Create project dashboard')
              .setIcon('layout-dashboard')
              .onClick(() =>
                this.run('Could not create the project dashboard.', (signal) =>
                  this.openHome(folder, true, signal),
                ),
              ),
          )
        menu.addItem((item) =>
          item
            .setTitle('New project folder')
            .setIcon('folder-plus')
            .onClick(() =>
              this.run('Could not create the project folder.', (signal) =>
                this.newProject(folder, signal),
              ),
            ),
        )
        menu.addItem((item) =>
          item
            .setTitle('New note from template')
            .setIcon('file-plus')
            .onClick(() =>
              this.run('Could not create the note.', (signal) => this.newNote(folder, signal)),
            ),
        )
      }),
    )
    this.registerCommands()
    plugin.register(() => {
      this.running = false
      this.setEnabled(false)
    })
    // Avoid create events for existing notes during Obsidian's vault scan.
    workspace.onLayoutReady(() => {
      if (!this.running) return
      for (const { view } of workspace.getLeavesOfType('file-explorer'))
        watchExplorer(view.containerEl.ownerDocument)
      plugin.registerEvent(
        vault.on('create', (file) => {
          if (this.enabled && file instanceof TFile && !this.creating.has(file.path))
            this.automatic.created(file)
        }),
      )
    })
  }

  get settings() {
    return this.templateSettings
  }

  /** A new object, so an open configuration dialog refuses to overwrite it. */
  replaceSettings(settings: TemplateSettings) {
    this.templateSettings = readTemplateSettings(settings)
    this.persist()
  }

  setEnabled(enabled: boolean) {
    this.enabled = enabled
    this.waypoint.setEnabled(enabled)
    if (enabled) {
      if (this.lifetime.signal.aborted) this.lifetime = new AbortController()
    } else {
      this.lifetime.abort()
      this.automatic.stop()
    }
  }

  displaySettings(container: HTMLElement) {
    new Setting(container).setName('Folder notes & templates').setHeading()
    const row = new Setting(container)
      .setName('Template library and rules')
      .setDesc('Choose where your templates live and which template new notes use in each folder.')
    const button = new ButtonComponent(row.controlEl)
      .setButtonText('Configure folder templates')
      .onClick(() => this.run('Could not configure templates.', (signal) => this.configure(signal)))
    return (enabled: boolean) => button.setDisabled(!enabled)
  }

  private registerCommands() {
    const { plugin } = this
    const { vault, workspace, fileManager } = plugin.app
    const command = (id: string, name: string, action: () => void) =>
      plugin.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!this.enabled) return false
          if (!checking) action()
          return true
        },
      })
    command('new-project-folder', 'New project folder', () =>
      this.run('Could not create the project folder.', (signal) =>
        this.newProject(vault.getRoot(), signal),
      ),
    )
    command('new-note-from-template', 'New note from template', () =>
      this.run('Could not create the note.', (signal) =>
        this.newNote(fileManager.getNewFileParent(workspace.getActiveFile()?.path ?? ''), signal),
      ),
    )
    command('open-folder-note', 'Open or create the current folder note', () =>
      this.run('Could not open the folder note.', (signal) =>
        this.openHome(workspace.getActiveFile()?.parent ?? vault.getRoot(), false, signal),
      ),
    )
    command('configure-templates', 'Configure folder templates', () =>
      this.run('Could not configure templates.', (signal) => this.configure(signal)),
    )
    command('rebuild-waypoints', 'Rebuild folder Waypoints', () =>
      this.run('Could not rebuild folder Waypoints.', () => this.waypoint.rebuild()),
    )
    plugin.addCommand({
      id: 'update-waypoint',
      name: 'Update Waypoint in current note',
      checkCallback: (checking) => {
        const file = workspace.getActiveFile()
        if (!this.enabled || file?.extension.toLowerCase() !== 'md') return false
        if (!checking)
          this.run('Could not update the Waypoint.', async (signal) => {
            if (!(await this.waypoint.update(file)) && !signal.aborted)
              new Notice('No Waypoint changes were needed or available in this note.')
          })
        return true
      },
    })
    plugin.addCommand({
      id: 'insert-template',
      name: 'Insert template',
      editorCheckCallback: (checking, editor) => {
        const pane = workspace.getActiveViewOfType(MarkdownView)
        if (
          !this.enabled ||
          !pane?.file ||
          pane.editor !== editor ||
          pane.getMode() !== 'source' ||
          editor.listSelections().length !== 1
        )
          return false
        if (!checking)
          this.run('Could not insert the template.', (signal) => this.insert(editor, pane, signal))
        return true
      },
    })
  }

  private run(message: string, action: (signal: AbortSignal) => Promise<void>) {
    if (!this.enabled) return
    const { signal } = this.lifetime
    void action(signal).catch((error: unknown) => {
      if (!signal.aborted) this.report(message, error)
    })
  }

  private report(message: string, error: unknown) {
    new Notice(error instanceof Error ? `${message} ${error.message}` : message)
  }

  private async dialog<T>(signal: AbortSignal, open: (root: HTMLElement) => Promise<T>) {
    if (signal.aborted) return null
    const doc = activeDocument
    const root = doc.createElement('div')
    doc.body.append(root)
    const dismiss = () => root.querySelector<HTMLDialogElement>('dialog[open]')?.close()
    signal.addEventListener('abort', dismiss, { once: true })
    doc.defaultView?.addEventListener('pagehide', dismiss, { once: true })
    try {
      const result = await open(root)
      return signal.aborted ? null : result
    } finally {
      signal.removeEventListener('abort', dismiss)
      doc.defaultView?.removeEventListener('pagehide', dismiss)
      root.remove()
    }
  }

  private render(source: string, context: TemplateContext, signal: AbortSignal) {
    return renderTemplate(source, context, (label, initial) =>
      this.dialog(signal, (root) => promptTemplate(root, label, initial)),
    )
  }

  private async selectTemplate(signal: AbortSignal) {
    const { vault } = this.plugin.app
    const paths = templateFiles(
      vault.getMarkdownFiles().map((file) => file.path),
      this.templateSettings,
    )
    const path = await this.dialog(signal, (root) => chooseTemplate(root, paths))
    if (path === null) return null
    const file = vault.getFileByPath(path)
    if (!file || !templateFiles([path], this.templateSettings).length)
      throw new Error('The selected template moved or is no longer in the library.')
    return { file, path, source: await vault.cachedRead(file) }
  }

  private async configure(signal: AbortSignal) {
    const { vault } = this.plugin.app
    const initial = this.templateSettings
    const next = await this.dialog(signal, (root) =>
      configureTemplates(
        root,
        initial,
        vault.getAllFolders().map((folder) => folder.path),
        vault.getMarkdownFiles().map((file) => file.path),
      ),
    )
    if (!next || signal.aborted) return
    if (initial !== this.templateSettings)
      throw new Error('Template paths or settings changed. Reopen this dialog to try again.')
    this.templateSettings = next
    this.persist()
  }

  private async open(file: TFile, signal: AbortSignal) {
    const { vault, workspace } = this.plugin.app
    if (!signal.aborted && vault.getFileByPath(file.path) === file)
      await workspace.getLeaf(false).openFile(file, { active: true })
  }

  private async openHome(folder: TFolder, project: boolean, signal: AbortSignal) {
    if (signal.aborted) return
    const { vault } = this.plugin.app
    const path = folderPath(folder)
    // A new home must use the vault's Waypoint marker, not the default.
    if (!folderNote(vault, folder)) await this.waypoint.markerReady
    if (signal.aborted) return
    const file = await ensureFolderNote(vault, folder, project)
    if (signal.aborted) return
    await this.waypoint.refresh(path)
    await this.open(file, signal)
  }

  private async newProject(parent: TFolder, signal: AbortSignal) {
    const { vault } = this.plugin.app
    const parentPath = folderPath(parent)
    const name = await this.dialog(signal, (root) =>
      promptTemplate(root, 'Project folder name', ''),
    )
    if (name === null || signal.aborted) return
    if (!currentFolder(vault, parent, parentPath))
      throw new Error('The parent folder moved or was removed.')
    const folder = await vault.createFolder(childPath(vault, parent, name))
    await this.openHome(folder, true, signal)
  }

  private async newNote(parent: TFolder, signal: AbortSignal) {
    const { vault } = this.plugin.app
    const parentPath = folderPath(parent)
    const name = await this.dialog(signal, (root) => promptTemplate(root, 'Note name', ''))
    if (name === null || signal.aborted) return
    if (!currentFolder(vault, parent, parentPath))
      throw new Error('The destination folder moved or was removed.')
    const path = childPath(vault, parent, name, true)
    const template = await this.selectTemplate(signal)
    if (!template || signal.aborted) return
    const source = await this.render(template.source, { path }, signal)
    if (source === null || signal.aborted) return
    if (!currentFolder(vault, parent, parentPath))
      throw new Error('The destination folder moved or was removed.')
    if (vault.getFileByPath(template.path) !== template.file)
      throw new Error('The selected template moved or was removed.')
    if (this.creating.has(path) || vault.getAbstractFileByPath(path))
      throw new Error(`${path} already exists.`)
    this.creating.add(path)
    try {
      const file = await vault.create(path, source)
      this.automatic.ignore(file)
      await this.open(file, signal)
    } finally {
      this.creating.delete(path)
    }
  }

  private async insert(editor: Editor, pane: MarkdownView, signal: AbortSignal) {
    const { vault, workspace } = this.plugin.app
    const file = pane.file
    if (!file) return
    const { path } = file
    const target = captureTemplateSelection(editor)
    if (!target) return
    const template = await this.selectTemplate(signal)
    if (!template || signal.aborted) return
    const source = await this.render(template.source, { path, selection: target.selection }, signal)
    if (source === null || signal.aborted) return
    if (vault.getFileByPath(template.path) !== template.file)
      throw new Error('The selected template moved or was removed.')
    if (
      pane.file !== file ||
      file.path !== path ||
      vault.getFileByPath(path) !== file ||
      workspace.getActiveViewOfType(MarkdownView) !== pane ||
      pane.getMode() !== 'source' ||
      pane.editor !== editor ||
      !target.insert(source)
    )
      throw new Error('The active note or selection changed. Try again.')
  }
}
