import { EditorView } from '@codemirror/view'
import { emptyCanvas } from '@opal/canvas-ui/file'
import {
  CANVAS_EXTENSION,
  isCanvasPath,
  modules,
  type ModuleId,
  type ModuleSettings,
  readModules,
} from '@opal/core/modules'
import { renderDiagram } from '@opal/diagrams'
import { render } from '@solidjs/web'
import {
  type App,
  editorEditorField,
  editorInfoField,
  FuzzySuggestModal,
  MarkdownRenderChild,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  type TFile,
} from 'obsidian'
import { CANVAS_VIEW, OpalCanvasView } from './canvas'
import { Dataview } from './dataview'
import { DataviewIndex } from './dataviewIndex'
import { sourceFocus } from './editor'
import { NativeFolders } from './folders'
import { registerTables } from './tables'
import { NativeTasks } from './tasks'
import { NativeToc } from './toc'
import { registerToolbar } from './toolbar'
import { createUniqueFile } from './vault'
import { Writing } from './writing'

export default class OpalPlugin extends Plugin {
  private moduleSettings = readModules(undefined)
  private writing!: Writing
  private dataview!: Dataview
  private tasks!: NativeTasks
  private folders!: NativeFolders
  private toc!: NativeToc
  private refreshToolbar!: () => void
  private settingsWrites = Promise.resolve()
  private running = false
  private canvasRibbon?: HTMLElement
  private canvasPicker?: CanvasPicker
  private readonly diagrams = new Set<(enabled: boolean) => void>()

  async onload() {
    const saved = await this.loadData()
    this.moduleSettings = readModules(saved?.modules)
    this.running = true
    this.registerEditorExtension(sourceFocus)
    // Table navigation must run before Writing's pending-completion Tab guard.
    registerTables(this, () => this.running && this.moduleSettings.tables)
    this.refreshToolbar = registerToolbar(this, () => this.moduleSettings)
    this.writing = new Writing(this, saved?.writing, () => this.persistSettings())
    const index = new DataviewIndex(this.app.vault)
    this.tasks = new NativeTasks(this, index, this.moduleSettings.tasks, saved?.tasks, () =>
      this.persistSettings(),
    )
    this.dataview = new Dataview(this, this.moduleSettings.dataview, index, this.tasks)
    this.folders = new NativeFolders(this, this.moduleSettings.folders, saved?.templates, () =>
      this.persistSettings(),
    )

    // Keep owning the extension when disabled: its source is never Markdown.
    this.registerView(
      CANVAS_VIEW,
      (leaf) => new OpalCanvasView(leaf, () => this.running && this.moduleSettings.canvas),
    )
    this.registerExtensions([CANVAS_EXTENSION], CANVAS_VIEW)
    this.canvasRibbon = this.addRibbonIcon('layout-dashboard', 'Open Opal canvas', () =>
      this.showCanvasPicker(),
    )
    this.canvasRibbon.toggle(this.moduleSettings.canvas)

    this.addCommand({
      id: 'create-canvas',
      name: 'Create Opal canvas',
      checkCallback: (checking) => {
        if (!this.moduleSettings.canvas) return false
        if (!checking) void this.createCanvas()
        return true
      },
    })

    this.addCommand({
      id: 'open-canvas',
      name: 'Open Opal canvas',
      checkCallback: (checking) => {
        if (!this.moduleSettings.canvas) return false
        if (!checking) this.showCanvasPicker()
        return true
      },
    })

    this.toc = new NativeToc(this, this.moduleSettings.toc, (message) => {
      new Notice(message)
    })
    this.registerEditorExtension(
      EditorView.updateListener.of(({ docChanged, state, transactions, view }) => {
        if (
          !this.moduleSettings.toc ||
          !docChanged ||
          state.field(editorEditorField, false) !== view ||
          view.dom.parentElement?.closest('.cm-editor')
        )
          return
        const info = state.field(editorInfoField, false)
        if (info?.file && info.editor) this.toc.edited(info.file, info.editor, transactions)
      }),
    )

    this.addSettingTab(
      new OpalSettingsTab(
        this,
        () => this.moduleSettings,
        (id, value) => this.setModule(id, value),
        this.writing,
        this.tasks,
        this.folders,
      ),
    )

    // Obsidian already owns `mermaid`. Opt in to Pele without replacing it.
    this.registerMarkdownCodeBlockProcessor('opal-mermaid', (source, el, context) => {
      let dispose: (() => void) | undefined
      const update = (enabled: boolean) => {
        dispose?.()
        dispose = undefined
        el.empty()
        el.toggleClass('opal-diagram', enabled)
        if (!enabled) {
          el.createEl('pre').createEl('code', { text: source })
          return
        }
        dispose = render(() => {
          try {
            const { svg } = renderDiagram(source)
            const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml')
            if (parsed.documentElement.localName !== 'svg')
              throw new Error('Invalid diagram output')
            return parsed.documentElement
          } catch (error) {
            const message = el.ownerDocument.createElement('p')
            message.textContent = error instanceof Error ? error.message : 'Invalid diagram'
            const code = el.ownerDocument.createElement('pre')
            code.textContent = source
            return [message, code]
          }
        }, el)
      }

      // A pane can discard one block without unloading the plugin or the note.
      const block = new MarkdownRenderChild(el)
      context.addChild(block)
      this.diagrams.add(update)
      block.register(() => {
        dispose?.()
        this.diagrams.delete(update)
      })
      update(this.moduleSettings.diagrams)
    })
  }

  onunload() {
    this.running = false
    this.canvasPicker?.close()
    this.refreshCanvases(false)
    for (const update of this.diagrams) update(false)
    this.diagrams.clear()
  }

  private setModule(id: ModuleId, value: boolean) {
    if (this.moduleSettings[id] === value) return
    this.moduleSettings = { ...this.moduleSettings, [id]: value }
    if (id === 'canvas') {
      this.canvasRibbon?.toggle(value)
      if (!value) this.canvasPicker?.close()
      this.refreshCanvases(value)
    } else if (id === 'dataview') {
      this.dataview.setEnabled(value)
    } else if (id === 'tasks') {
      this.tasks.setEnabled(value)
    } else if (id === 'folders') {
      this.folders.setEnabled(value)
    } else if (id === 'toc') {
      this.toc.setEnabled(value)
    } else if (id === 'diagrams') {
      for (const update of this.diagrams) update(value)
    } else if (id === 'toolbar' || (id === 'tables' && this.moduleSettings.toolbar)) {
      this.refreshToolbar()
    }

    this.persistSettings()
  }

  private persistSettings() {
    const data = {
      modules: this.moduleSettings,
      writing: this.writing.settings,
      tasks: this.tasks.settings,
      templates: this.folders.settings,
    }
    this.settingsWrites = this.settingsWrites
      .then(() => this.saveData(data))
      .catch(() => {
        new Notice('Could not save your Opal settings.')
      })
  }

  private refreshCanvases(enabled: boolean) {
    for (const leaf of this.app.workspace.getLeavesOfType(CANVAS_VIEW)) {
      if (leaf.view instanceof OpalCanvasView) leaf.view.refreshModule(enabled)
    }
  }

  private showCanvasPicker() {
    if (!this.running || !this.moduleSettings.canvas || this.canvasPicker) return
    const picker = new CanvasPicker(
      this.app,
      (file) => {
        if (file) void this.openCanvas(file)
        else void this.createCanvas()
      },
      () => {
        this.canvasPicker = undefined
      },
    )
    this.canvasPicker = picker
    picker.open()
  }

  private async createCanvas() {
    if (!this.running || !this.moduleSettings.canvas) return
    try {
      const title = 'Untitled canvas'
      const source = this.app.workspace.getActiveFile()?.path ?? ''
      const folder = this.app.fileManager.getNewFileParent(source)
      const file = await createUniqueFile(
        this.app,
        folder.path,
        title,
        CANVAS_EXTENSION,
        emptyCanvas(),
      )
      await this.openCanvas(file)
    } catch (error) {
      new Notice(`Could not create an Opal canvas. ${error instanceof Error ? error.message : ''}`)
    }
  }

  private async openCanvas(file: TFile) {
    if (!this.running || !this.moduleSettings.canvas || !isCanvasPath(file.path)) return
    try {
      const { workspace } = this.app
      const open = workspace
        .getLeavesOfType(CANVAS_VIEW)
        .find((leaf) => leaf.view instanceof OpalCanvasView && leaf.view.file === file)
      if (open) await workspace.revealLeaf(open)
      else
        await workspace.getLeaf('tab').setViewState({
          type: CANVAS_VIEW,
          state: { file: file.path },
          active: true,
        })
    } catch (error) {
      new Notice(`Could not open ${file.path}. ${error instanceof Error ? error.message : ''}`)
    }
  }
}

class CanvasPicker extends FuzzySuggestModal<TFile | null> {
  constructor(
    app: App,
    private readonly choose: (file: TFile | null) => void,
    private readonly closed: () => void,
  ) {
    super(app)
    this.setPlaceholder('Open or create an Opal canvas')
  }

  getItems() {
    return [null, ...this.app.vault.getFiles().filter((file) => isCanvasPath(file.path))]
  }

  getItemText(file: TFile | null) {
    return file?.path ?? 'Create new Opal canvas'
  }

  onChooseItem(file: TFile | null) {
    this.choose(file)
  }

  onClose() {
    super.onClose()
    this.closed()
  }
}

class OpalSettingsTab extends PluginSettingTab {
  constructor(
    plugin: OpalPlugin,
    private readonly read: () => ModuleSettings,
    private readonly change: (id: ModuleId, value: boolean) => void,
    private readonly writing: Writing,
    private readonly tasks: NativeTasks,
    private readonly folders: NativeFolders,
  ) {
    super(plugin.app, plugin)
  }

  display() {
    this.containerEl.empty()
    const moduleControls = this.containerEl.createDiv()
    this.writing.display(this.containerEl)
    const updateTasks = this.tasks.displaySettings(this.containerEl)
    const updateFolders = this.folders.displaySettings(this.containerEl)
    updateTasks(this.read().tasks)
    updateFolders(this.read().folders)
    for (const { id, name, description } of modules) {
      new Setting(moduleControls)
        .setName(name)
        .setDesc(description)
        .addToggle((toggle) =>
          toggle.setValue(this.read()[id]).onChange((value) => {
            this.change(id, value)
            if (id === 'tasks') updateTasks(value)
            if (id === 'folders') updateFolders(value)
          }),
        )
    }
  }
}
