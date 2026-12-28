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
import {
  describePreferences,
  parsePreferences,
  type PortablePreferences,
  PREFERENCES_HELP,
  PREFERENCES_PATH,
  serializePreferences,
} from '@opal/core/preferences'
import { confirmPreferences } from '@opal/core/preferences-ui'
import { renderDiagram } from '@opal/diagrams'
import { makeFragment } from '@opal/dom'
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
  TFile,
} from 'obsidian'
import { CANVAS_VIEW, OpalCanvasView } from './canvas'
import { CanvasEmbeds } from './canvasEmbed'
import { Dataview } from './dataview'
import { DataviewIndex } from './dataviewIndex'
import { sourceFocus } from './editor'
import { copyExcalidraw, isExcalidraw } from './excalidraw'
import { NativeFolders } from './folders'
import { createIndexCache, watchIndexCache } from './indexCache'
import { registerTables } from './tables'
import { NativeTasks } from './tasks'
import { NativeToc } from './toc'
import { registerToolbar } from './toolbar'
import { createUniqueFile } from './vault'
import { Writing } from './writing'

type ConfirmPreferences = (preferences: PortablePreferences) => Promise<boolean>

async function confirmInPage(preferences: PortablePreferences) {
  const doc = activeDocument
  const root = doc.body.createDiv()
  try {
    return await confirmPreferences(root, preferences)
  } finally {
    root.remove()
  }
}

export default class OpalPlugin extends Plugin {
  private moduleSettings = readModules(undefined)
  private writing!: Writing
  private dataview!: Dataview
  private tasks!: NativeTasks
  private folders!: NativeFolders
  private toc!: NativeToc
  private refreshToolbar!: () => void
  private settingsWrites = Promise.resolve(true)
  private portableBusy = false
  private running = false
  private canvasRibbon?: HTMLElement
  private canvasEmbeds?: CanvasEmbeds
  private canvasPicker?: CanvasPicker
  private readonly diagrams = new Set<(enabled: boolean) => void>()

  async onload() {
    const cache = createIndexCache(this.app)
    if (cache) {
      this.register(() => cache.close())
      this.register(watchIndexCache(this.app.vault, [cache.pages, cache.words], this.app.workspace))
    }
    const data: unknown = await this.loadData()
    const saved = typeof data === 'object' && data !== null ? data : {}
    this.moduleSettings = readModules('modules' in saved ? saved.modules : undefined)
    this.running = true
    this.registerEditorExtension(sourceFocus)
    // Table navigation must run before Writing's pending-completion Tab guard.
    registerTables(this, () => this.running && this.moduleSettings.tables)
    this.refreshToolbar = registerToolbar(this, () => this.moduleSettings)
    const save = () => this.persistSettings()
    this.writing = new Writing(
      this,
      'writing' in saved ? saved.writing : undefined,
      save,
      cache?.words,
    )
    const index = new DataviewIndex(this.app.vault, undefined, cache?.pages)
    this.tasks = new NativeTasks(
      this,
      index,
      this.moduleSettings.tasks,
      'tasks' in saved ? saved.tasks : undefined,
      save,
    )
    this.dataview = new Dataview(this, this.moduleSettings.dataview, index, this.tasks)
    this.folders = new NativeFolders(
      this,
      this.moduleSettings.folders,
      'templates' in saved ? saved.templates : undefined,
      save,
    )

    // Keep owning the extension when disabled: its source is never Markdown.
    this.registerView(
      CANVAS_VIEW,
      (leaf) => new OpalCanvasView(leaf, () => this.running && this.moduleSettings.canvas),
    )
    this.registerExtensions([CANVAS_EXTENSION], CANVAS_VIEW)
    this.canvasEmbeds = new CanvasEmbeds(this, () => this.running && this.moduleSettings.canvas)
    this.canvasRibbon = this.addRibbonIcon('layout-dashboard', 'Open Opal canvas', () =>
      this.showCanvasPicker(),
    )
    this.canvasRibbon.toggle(this.moduleSettings.canvas)

    this.addCommand({
      id: 'create-canvas',
      name: 'Create canvas',
      checkCallback: (checking) => {
        if (!this.moduleSettings.canvas) return false
        if (!checking) void this.createCanvas()
        return true
      },
    })

    this.addCommand({
      id: 'open-canvas',
      name: 'Open canvas',
      checkCallback: (checking) => {
        if (!this.moduleSettings.canvas) return false
        if (!checking) this.showCanvasPicker()
        return true
      },
    })

    this.addCommand({
      id: 'convert-excalidraw',
      name: 'Convert Excalidraw drawing to canvas',
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile()
        if (!this.moduleSettings.canvas || !file || !isExcalidraw(this.app, file)) return false
        if (!checking) void this.convertDrawing(file)
        return true
      },
    })
    this.registerEvent(
      this.app.workspace.on('file-menu', (menu, file) => {
        if (!this.moduleSettings.canvas || !(file instanceof TFile)) return
        if (!isExcalidraw(this.app, file)) return
        menu.addItem((item) =>
          item
            .setTitle('Convert to Opal canvas')
            .setIcon('layout-dashboard')
            .onClick(() => void this.convertDrawing(file)),
        )
      }),
    )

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
        {
          save: () => this.runPortable(() => this.savePortablePreferences()),
          load: () => this.runPortable(() => this.loadPortablePreferences()),
        },
        cache?.clear,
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
            const fragment = makeFragment(el.ownerDocument)
            return [
              fragment.createEl('p', {
                text: error instanceof Error ? error.message : 'Invalid diagram',
              }),
              fragment.createEl('pre', { text: source }),
            ]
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
    void this.storeSettings()
  }

  /** Resolves false, after telling the user, when the data could not be stored. */
  private storeSettings() {
    const data = {
      modules: this.moduleSettings,
      writing: this.writing.settings,
      tasks: this.tasks.settings,
      templates: this.folders.settings,
    }
    this.settingsWrites = this.settingsWrites
      .then(() => this.saveData(data))
      .then(() => true)
      .catch(() => {
        new Notice('Could not save your Opal settings.')
        return false
      })
    return this.settingsWrites
  }

  private async runPortable(action: () => Promise<string | null>) {
    if (this.portableBusy || !this.running) return
    this.portableBusy = true
    try {
      const message = await action()
      if (message) new Notice(message)
    } catch (error) {
      new Notice(error instanceof Error ? error.message : String(error))
    } finally {
      this.portableBusy = false
    }
  }

  async savePortablePreferences() {
    const { vault } = this.app
    const { adapter } = vault
    const statuses = this.tasks.settings
    const templates = this.folders.settings
    if (!(await adapter.exists(PREFERENCES_PATH))) {
      // Exclusive: a file created since the check belongs to someone else.
      await vault.create(PREFERENCES_PATH, serializePreferences(statuses, templates, null))
    } else {
      // Replace only a previous Opal file, validated against the content actually replaced.
      await adapter.process(PREFERENCES_PATH, (previous) =>
        serializePreferences(statuses, templates, previous),
      )
    }
    return `Saved ${PREFERENCES_PATH} to the vault.`
  }

  /** Returns null when the user declines to replace the local settings. */
  async loadPortablePreferences(confirm: ConfirmPreferences = confirmInPage) {
    const { adapter } = this.app.vault
    if (!(await adapter.exists(PREFERENCES_PATH)))
      throw new Error(`${PREFERENCES_PATH} was not found in this vault.`)
    const preferences = parsePreferences(await adapter.read(PREFERENCES_PATH))
    if (!(await confirm(preferences)) || !this.running) return null
    const previous = { planner: this.tasks.settings, templates: this.folders.settings }
    this.tasks.replaceSettings(preferences.planner)
    this.folders.replaceSettings(preferences.templates)
    if (!(await this.storeSettings())) {
      // Do not keep rules this device could not store: they would vanish on restart.
      this.tasks.replaceSettings(previous.planner)
      this.folders.replaceSettings(previous.templates)
      throw new Error('Could not load the settings because they could not be saved.')
    }
    return `Loaded ${describePreferences(preferences)} from ${PREFERENCES_PATH}.`
  }

  private refreshCanvases(enabled: boolean) {
    this.canvasEmbeds?.refresh()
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

  private async convertDrawing(file: TFile) {
    if (!this.running || !this.moduleSettings.canvas) return
    try {
      const { canvas, missingImages } = await copyExcalidraw(this.app, file)
      if (missingImages)
        new Notice(
          `${missingImages} ${missingImages === 1 ? 'image is' : 'images are'} stored outside this drawing and could not be copied.`,
        )
      await this.openCanvas(canvas)
    } catch (error) {
      new Notice(`Could not convert this drawing. ${error instanceof Error ? error.message : ''}`)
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

interface SettingsSection {
  type: 'group'
  heading?: string
  items: {
    name: string
    desc: string
    render: (row: Setting) => void | (() => void)
  }[]
}

class OpalSettingsTab extends PluginSettingTab {
  constructor(
    plugin: OpalPlugin,
    private readonly read: () => ModuleSettings,
    private readonly change: (id: ModuleId, value: boolean) => void,
    private readonly writing: Writing,
    private readonly tasks: NativeTasks,
    private readonly folders: NativeFolders,
    private readonly portable: { save: () => Promise<void>; load: () => Promise<void> },
    private readonly clearIndex?: () => Promise<boolean>,
  ) {
    super(plugin.app, plugin)
  }

  getSettingDefinitions(): SettingsSection[] {
    let updateTasks: ((enabled: boolean) => void) | undefined
    let updateFolders: ((enabled: boolean) => void) | undefined
    const sections: SettingsSection[] = [
      {
        type: 'group',
        items: modules.map(({ id, name, description }) => ({
          name,
          desc: description,
          render: (row) => {
            row.addToggle((toggle) =>
              toggle.setValue(this.read()[id]).onChange((value) => {
                this.change(id, value)
                if (id === 'tasks') updateTasks?.(value)
                if (id === 'folders') updateFolders?.(value)
              }),
            )
          },
        })),
      },
      {
        type: 'group',
        heading: 'Writing',
        items: [
          {
            name: 'Word completion',
            desc: 'Whole vault learns locally from your notes. Press Ctrl+Space after a space to predict the next word.',
            render: (row) => this.writing.displayCompletion(row),
          },
          {
            name: 'Snippets file',
            desc: 'Tab or Enter expands a trigger. Leave the path blank to disable substitutions.',
            render: (row) =>
              this.writing.displaySnippets(row, row.settingEl.parentElement ?? this.containerEl),
          },
        ],
      },
      {
        type: 'group',
        heading: this.tasks.settingsHeading,
        items: [
          {
            name: 'Task statuses and saved filters',
            desc: 'Configure custom checkbox states and save your task queries in the dashboard.',
            render: (row) => {
              updateTasks = this.tasks.displaySettings(row)
              updateTasks(this.read().tasks)
            },
          },
        ],
      },
      {
        type: 'group',
        heading: 'Folder notes & templates',
        items: [
          {
            name: 'Template library and rules',
            desc: 'Choose where your templates live and which template new notes use in each folder.',
            render: (row) => {
              updateFolders = this.folders.displaySettings(row)
              updateFolders(this.read().folders)
            },
          },
        ],
      },
      {
        type: 'group',
        heading: 'Portable preferences',
        items: [
          {
            name: 'Statuses, saved filters and template rules',
            desc: PREFERENCES_HELP,
            render: (row) => {
              row
                .addButton((button) =>
                  button.setButtonText('Save to vault').onClick(() => void this.portable.save()),
                )
                .addButton((button) =>
                  button.setButtonText('Load from vault').onClick(() => void this.portable.load()),
                )
            },
          },
        ],
      },
    ]
    const clear = this.clearIndex
    if (clear)
      sections.push({
        type: 'group',
        heading: 'On this device',
        items: [
          {
            name: 'Local index',
            desc: 'Clear saved note metadata and word suggestions for this vault. Your files stay untouched. Disable and re-enable Opal to rebuild the index.',
            render: (row) => {
              row.addButton((button) =>
                button.setButtonText('Clear local index').onClick(async () => {
                  button.setDisabled(true)
                  const cleared = await clear()
                  button.setDisabled(false)
                  new Notice(
                    cleared
                      ? 'Local index cleared. Disable and re-enable Opal to rebuild it.'
                      : 'Could not clear the local index. Restart Obsidian and try again.',
                  )
                }),
              )
            },
          },
        ],
      })
    return sections
  }

  // Hosts before 1.13 only call display(). Reuse the same rows and handlers.
  display() {
    this.containerEl.empty()
    for (const { heading, items } of this.getSettingDefinitions()) {
      if (heading) new Setting(this.containerEl).setName(heading).setHeading()
      for (const { name, desc, render } of items) {
        render(new Setting(this.containerEl).setName(name).setDesc(desc))
      }
    }
  }
}
