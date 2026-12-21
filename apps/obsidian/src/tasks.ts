import type { Text } from '@codemirror/state'
import { EditorView, ViewPlugin } from '@codemirror/view'
import type { DvTaskResult } from '@opal/core/dataview'
import { localDay, type PlannerSettings, TaskPlanner, taskTogglePatch } from '@opal/core/planner'
import {
  editTask,
  parseTaskLine,
  parseTasks,
  type TaskItem,
  type TaskPatch,
} from '@opal/core/tasks'
import {
  type App,
  ButtonComponent,
  type Editor,
  editorLivePreviewField,
  ItemView,
  type MarkdownPostProcessorContext,
  MarkdownRenderChild,
  MarkdownView,
  Notice,
  type Plugin,
  Setting,
  type WorkspaceLeaf,
} from 'obsidian'
import type { DataviewIndex } from './dataviewIndex'
import { writeDataviewTask, writeNoteTask } from './dataviewTask'
import { editableFile, hasVisibleSource, paneEditor } from './editor'
import { readingTasks, reconcileTaskEditors } from './taskNote'

const TASKS_VIEW = 'opal-tasks'
const TASKS_ICON = 'list-checks'
const TASKS_TITLE = 'Tasks & Calendar'
const NOTE_CHECKBOX = 'input.task-list-item-checkbox'

// A vault can still have the original Tasks plugin installed. Do not have two
// renderers or two handlers write the same native checkbox.
function hasDedicatedTasks(app: App) {
  const { plugins } = app as App & {
    plugins?: { plugins?: { 'obsidian-tasks-plugin'?: unknown }; enabledPlugins?: Set<string> }
  }
  return Boolean(
    plugins?.plugins?.['obsidian-tasks-plugin'] ||
    plugins?.enabledPlugins?.has('obsidian-tasks-plugin'),
  )
}

class TasksView extends ItemView {
  private opened = false
  private dispose?: () => void

  constructor(
    leaf: WorkspaceLeaf,
    private readonly tasks: NativeTasks,
  ) {
    super(leaf)
    this.icon = TASKS_ICON
    this.navigation = false
    this.contentEl.tabIndex = -1
  }

  getViewType() {
    return TASKS_VIEW
  }

  getDisplayText() {
    return TASKS_TITLE
  }

  protected async onOpen() {
    this.opened = true
    this.refresh()
  }

  protected async onClose() {
    this.opened = false
    this.dispose?.()
    this.dispose = undefined
  }

  refresh() {
    if (!this.opened) return
    this.dispose?.()
    this.contentEl.empty()
    this.dispose = this.tasks.mount(this.contentEl)
    if (!this.dispose)
      this.contentEl.createEl('p', {
        text: 'Enable Tasks & Calendar in Opal settings to use this view.',
        attr: { role: 'status' },
      })
  }
}

export class NativeTasks {
  private readonly planner: TaskPlanner
  private readonly pending = new Set<string>()
  private readonly fences = new Map<MarkdownRenderChild, () => void>()
  private readonly reading = new Set<MarkdownRenderChild>()
  private readonly ribbon: HTMLElement
  private running = true
  private ready = false
  private enabled = false
  private unsubscribe?: () => void
  private opening?: Promise<void>
  private storedSettings?: PlannerSettings

  constructor(
    private readonly plugin: Plugin,
    private readonly index: DataviewIndex,
    enabled: boolean,
    settings: unknown,
    persist: () => void,
  ) {
    const { app } = plugin
    this.planner = new TaskPlanner(
      {
        save: (value) => {
          this.storedSettings = value
          persist()
        },
        edit: (task, patch) => this.edit(task, patch),
        open: (task) => {
          void this.openSource(task)
        },
        notify: (message) => {
          new Notice(message)
        },
        properties: (path) => app.metadataCache.getCache(path)?.frontmatter,
        link: (target, path) => {
          void app.workspace.openLinkText(target, path).catch(() => {
            new Notice(`Could not open ${target}.`)
          })
        },
      },
      settings,
    )
    plugin.registerView(TASKS_VIEW, (leaf) => new TasksView(leaf, this))
    this.ribbon = plugin.addRibbonIcon(TASKS_ICON, `Open ${TASKS_TITLE}`, this.open)
    this.ribbon.setAttribute('aria-label', `Open ${TASKS_TITLE}`)
    if (!this.ribbon.matches('button, a[href]')) {
      this.ribbon.setAttribute('role', 'button')
      this.ribbon.tabIndex = 0
      plugin.registerDomEvent(
        this.ribbon,
        'keydown',
        (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          event.stopImmediatePropagation()
          this.open()
        },
        true,
      )
    }
    plugin.addCommand({
      id: 'open-tasks',
      name: `Open ${TASKS_TITLE}`,
      checkCallback: (checking) => {
        if (!this.active) return false
        if (!checking) this.open()
        return true
      },
    })
    this.registerNoteCommands()
    this.registerNoteCheckboxes()

    // Obsidian invokes code block processors in both Reading and Live Preview.
    // `tasks` yields to the Tasks plugin when it is installed; `opal-tasks` is
    // the explicit fence that always belongs to Opal.
    const mount = (
      source: string,
      el: HTMLElement,
      context: MarkdownPostProcessorContext,
      standard: boolean,
    ) => {
      const file = app.vault.getFileByPath(context.sourcePath)
      const block = new MarkdownRenderChild(el)
      let dispose: (() => void) | undefined
      let shown: string | null | undefined
      const refresh = () => {
        const path =
          this.active && !(standard && hasDedicatedTasks(app))
            ? (file?.path ?? context.sourcePath)
            : null
        if (shown === path) return
        shown = path
        const focused = el.contains(el.ownerDocument.activeElement)
        dispose?.()
        dispose = undefined
        el.empty()
        if (path !== null) dispose = this.planner.query(el, source, path)
        else {
          const pre = el.createEl('pre')
          pre.createEl('code', { text: source })
          if (focused) {
            pre.tabIndex = -1
            pre.focus({ preventScroll: true })
          }
        }
      }
      const isolate = (event: MouseEvent) => {
        if (
          dispose &&
          (event.target as Element | null)?.closest('button, input, select, a, summary')
        )
          event.stopPropagation()
      }
      block.registerDomEvent(el, 'mousedown', isolate)
      block.registerDomEvent(el, 'click', isolate)
      context.addChild(block)
      this.fences.set(block, refresh)
      block.register(() => {
        this.fences.delete(block)
        dispose?.()
      })
      refresh()
    }
    plugin.registerMarkdownCodeBlockProcessor(
      'tasks',
      (source, el, context) => mount(source, el, context, true),
      1000,
    )
    plugin.registerMarkdownCodeBlockProcessor('opal-tasks', (source, el, context) =>
      mount(source, el, context, false),
    )
    plugin.registerEvent(app.vault.on('rename', this.refreshFences))
    plugin.registerEvent(app.workspace.on('layout-change', this.refreshFences))
    plugin.register(() => {
      this.setEnabled(false)
      this.running = false
      for (const block of this.fences.keys()) block.unload()
      for (const section of this.reading) section.unload()
      app.workspace.detachLeavesOfType(TASKS_VIEW)
      this.planner.destroy()
    })
    app.workspace.onLayoutReady(() => {
      if (!this.running) return
      this.ready = true
      this.syncIndex()
    })
    this.setEnabled(enabled)
  }

  get settings() {
    return this.storedSettings ?? this.planner.settings
  }

  replaceSettings(settings: Pick<PlannerSettings, 'statuses' | 'filters'>) {
    this.planner.replaceSettings(settings)
  }

  private get active() {
    return this.running && this.enabled
  }

  setEnabled(enabled: boolean) {
    this.ribbon.toggle(enabled)
    if (this.enabled === enabled) return
    this.enabled = enabled
    this.planner.setEnabled(enabled)
    this.syncIndex()
    this.refreshFences()
    for (const leaf of this.plugin.app.workspace.getLeavesOfType(TASKS_VIEW)) {
      if (leaf.view instanceof TasksView) leaf.view.refresh()
    }
  }

  mount(root: HTMLElement) {
    if (this.active) return this.planner.mount(root)
  }

  displaySettings(container: HTMLElement) {
    new Setting(container).setName(TASKS_TITLE).setHeading()
    const row = new Setting(container)
      .setName('Task statuses and saved filters')
      .setDesc('Configure custom checkbox states and save your task queries in the dashboard.')
    const button = new ButtonComponent(row.controlEl)
      .setButtonText('Open dashboard')
      .onClick(this.open)
    return (enabled: boolean) => {
      button.setDisabled(!enabled)
    }
  }

  private readonly open = () => {
    if (!this.active || this.opening) return
    const { workspace } = this.plugin.app
    const existing = workspace.getLeavesOfType(TASKS_VIEW)[0]
    const leaf = existing ?? workspace.getLeaf('tab')
    this.opening = (
      existing ? Promise.resolve() : leaf.setViewState({ type: TASKS_VIEW, active: true })
    )
      .then(async () => {
        if (!this.running) {
          if (leaf.view.getViewType() === TASKS_VIEW) leaf.detach()
          return
        }
        if (!this.active) return
        await workspace.revealLeaf(leaf)
        if (!this.active) return
        workspace.setActiveLeaf(leaf, { focus: true })
        if (leaf.view instanceof TasksView) leaf.view.contentEl.focus({ preventScroll: true })
      })
      .catch(() => {
        if (this.active) new Notice(`Could not open ${TASKS_TITLE}.`)
      })
      .finally(() => {
        this.opening = undefined
      })
  }

  private async openSource(task: TaskItem) {
    if (!this.active) return
    const { vault, workspace } = this.plugin.app
    const file = vault.getFileByPath(task.path)
    if (!file || file.extension.toLowerCase() !== 'md') {
      new Notice('Task note no longer exists.')
      return
    }
    try {
      const existing = workspace
        .getLeavesOfType('markdown')
        .find((leaf) => leaf.view instanceof MarkdownView && leaf.view.file === file)
      if (existing) {
        await workspace.revealLeaf(existing)
        if (!this.active) return
        if (!(existing.view instanceof MarkdownView) || existing.view.file !== file)
          throw new Error('Task note is no longer open.')
        workspace.setActiveLeaf(existing, { focus: true })
        existing.setEphemeralState({ line: task.line })
      } else {
        await workspace.getLeaf('tab').openFile(file, { active: true, eState: { line: task.line } })
      }
    } catch {
      if (this.active) new Notice(`Could not open ${task.path}.`)
    }
  }

  private readonly refreshFences = () => {
    for (const refresh of this.fences.values()) refresh()
  }

  private syncIndex() {
    if (this.ready && this.active) {
      this.unsubscribe ??= this.index.subscribe((pages) => {
        this.planner.setTasks(pages.flatMap((page) => page.tasks))
      })
    } else {
      this.unsubscribe?.()
      this.unsubscribe = undefined
      this.planner.setTasks(undefined)
    }
  }

  private *sourceEditors(path: string) {
    const { workspace } = this.plugin.app
    const active = workspace.activeEditor
    if (
      active?.file?.path === path &&
      active.editor &&
      (!(active instanceof MarkdownView) || active.getMode() === 'source')
    )
      yield active.editor
    for (const { view } of workspace.getLeavesOfType('markdown')) {
      if (view instanceof MarkdownView && view.file?.path === path && view.getMode() === 'source')
        yield view.editor
    }
  }

  private async edit(task: TaskItem, patch: TaskPatch, available = () => this.active) {
    return this.write(task, () =>
      writeNoteTask(
        this.plugin.app.vault,
        () => reconcileTaskEditors(this.sourceEditors(task.path)),
        task.path,
        (source) => editTask(source, task, patch, localDay(), this.settings.statuses),
        { available, edited: (file, text) => this.index.edited(file, text) },
      ),
    )
  }

  /** True means a legacy Dataview marker-only edit may be reflected optimistically. */
  async toggleDataview(task: DvTaskResult['task'], checked: boolean, enabled: () => boolean) {
    const active = this.active
    const patch = active ? taskTogglePatch(task, this.settings.statuses) : undefined
    if (patch) {
      await this.edit(task, patch, () => enabled() && this.active)
      return false
    }
    await this.write(task, () =>
      writeDataviewTask(
        this.plugin.app.vault,
        () => reconcileTaskEditors(this.sourceEditors(task.path)),
        task,
        checked,
        {
          available: () => this.running && enabled() && active === this.active,
          edited: (file, text) => this.index.edited(file, text),
        },
      ),
    )
    return true
  }

  private async write(task: TaskItem, update: () => Promise<void>) {
    const key = `${task.path}:${task.line}`
    if (this.pending.has(key)) throw new Error('Task is unavailable. Try again.')
    this.pending.add(key)
    try {
      await update()
    } finally {
      this.pending.delete(key)
    }
  }

  private toggleNote(task: TaskItem, patch: TaskPatch) {
    void this.edit(task, patch).catch((error: unknown) => {
      if (this.active) new Notice(error instanceof Error ? error.message : 'Could not update task.')
    })
  }

  private registerNoteCommands() {
    const { plugin } = this
    const snapshots = new WeakMap<Text, { path: string; tasks: TaskItem[] }>()
    const atCursor = (editor: Editor) => {
      if (!this.active) return
      const pane = plugin.app.workspace.getActiveViewOfType(MarkdownView)
      if (!pane?.file || pane.editor !== editor) return
      const view = paneEditor(pane)
      if (!view || !hasVisibleSource(view)) return
      const { path } = pane.file
      const { line } = editor.getCursor()
      if (!parseTaskLine(path, line, editor.getLine(line))) return
      const doc = view.state.doc
      let snapshot = snapshots.get(doc)
      if (snapshot?.path !== path) {
        snapshot = { path, tasks: parseTasks(path, editor.getValue()) }
        snapshots.set(doc, snapshot)
      }
      const task = snapshot.tasks.find((candidate) => candidate.line === line)
      const patch = task && taskTogglePatch(task, this.settings.statuses)
      if (task && patch) return { task, patch, pane }
    }
    plugin.addCommand({
      id: 'toggle-task-status',
      name: 'Toggle task status at cursor',
      editorCheckCallback: (checking, editor) => {
        const target = atCursor(editor)
        if (!target) return false
        if (!checking) this.toggleNote(target.task, target.patch)
        return true
      },
    })
    plugin.addCommand({
      id: 'edit-task',
      name: 'Edit task at cursor',
      editorCheckCallback: (checking, editor) => {
        const target = atCursor(editor)
        if (!target) return false
        if (!checking) this.planner.edit(target.pane.contentEl, target.task)
        return true
      },
    })
  }

  private registerNoteCheckboxes() {
    const { plugin } = this
    const native = () => this.active && !hasDedicatedTasks(plugin.app)
    const toggle = (task: TaskItem, patch: TaskPatch) => {
      // Let the browser finish cancelling its native checkbox activation
      // before a synchronous editor write can rerender that checkbox.
      queueMicrotask(() => {
        if (native()) this.toggleNote(task, patch)
      })
    }
    plugin.registerMarkdownPostProcessor((el, context) => {
      const boxes = Array.from(el.querySelectorAll<HTMLInputElement>(NOTE_CHECKBOX)).filter(
        (box) => {
          const embed = box.closest('.internal-embed')
          return !embed || !el.contains(embed)
        },
      )
      if (!boxes.length) return
      const section = context.getSectionInfo(el)
      if (!section) return
      const file = plugin.app.vault.getFileByPath(context.sourcePath)
      if (!file) return
      const tasks = readingTasks(
        file.path,
        section,
        boxes.map((box) => {
          const item = box.closest<HTMLElement>('li')
          const data = box.dataset.line ?? item?.dataset.line
          return {
            marker: box.dataset.task ?? item?.dataset.task,
            line: data ? Number(data) : undefined,
          }
        }),
      )
      const block = new MarkdownRenderChild(el)
      context.addChild(block)
      this.reading.add(block)
      block.register(() => this.reading.delete(block))
      for (let i = 0; i < tasks.length; i++) {
        const task = tasks[i]
        if (!task) continue
        block.registerDomEvent(
          boxes[i],
          'click',
          (event) => {
            if (!event.isTrusted || !native()) return
            const current = file.path === task.path ? task : { ...task, path: file.path }
            const patch = taskTogglePatch(current, this.settings.statuses)
            if (!patch) return
            event.preventDefault()
            event.stopImmediatePropagation()
            if (plugin.app.vault.getFileByPath(file.path) !== file) {
              new Notice('Task note no longer exists.')
              return
            }
            toggle(current, patch)
          },
          true,
        )
      }
    }, 1000)
    const getTask = (view: EditorView, event: MouseEvent) => {
      if (!event.isTrusted || !native() || !view.state.field(editorLivePreviewField, false)) return
      const box = (event.target as Element | null)?.closest(NOTE_CHECKBOX)
      const line = box?.closest('.cm-line')
      if (!line || !view.contentDOM.contains(line) || line.closest('.cm-editor') !== view.dom)
        return
      const file = editableFile(view)
      if (!file) return
      const docLine = view.state.doc.lineAt(view.posAtDOM(line))
      const task = parseTaskLine(file.path, docLine.number - 1, docLine.text)
      const patch = task && taskTogglePatch(task, this.settings.statuses)
      if (task && patch) return { task, patch }
    }
    plugin.registerEditorExtension(
      ViewPlugin.fromClass(
        class {
          constructor(private readonly view: EditorView) {
            view.dom.addEventListener('mousedown', this.intercept, true)
            view.dom.addEventListener('click', this.intercept, true)
          }
          private readonly intercept = (event: MouseEvent) => {
            if (event.button !== 0) return
            const target = getTask(this.view, event)
            if (!target) return
            event.stopImmediatePropagation()
            if (event.type === 'click') {
              event.preventDefault()
              toggle(target.task, target.patch)
            }
          }
          destroy() {
            this.view.dom.removeEventListener('mousedown', this.intercept, true)
            this.view.dom.removeEventListener('click', this.intercept, true)
          }
        },
      ),
    )
  }
}
