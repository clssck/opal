import type { EditorView } from '@codemirror/view'
import {
  type DvAst,
  type DvPage,
  type DvTaskResult,
  evaluate,
  insertDataview,
  parseDql,
} from '@opal/core/dataview'
import { captureCalendarState, mountCalendars } from '@opal/core/dataview/calendar'
import { DataviewTable, focusedDataviewHeader } from '@opal/core/dataview/table'
import {
  type App,
  MarkdownRenderChild,
  type MarkdownPostProcessorContext,
  MarkdownView,
  type Plugin,
} from 'obsidian'
import { DataviewBookmarks } from './dataviewBookmarks'
import { DataviewIndex } from './dataviewIndex'
import { invalidateDataviewInline, liveDataviewInline, ReadingInline } from './dataviewInline'
import {
  cancelDataviewEmbeds,
  mountDataviewEmbeds,
  openDataviewLink,
  prepareDataviewEmbeds,
  renderDataviewResult,
  type TaskControls,
} from './dataviewRender'
import { writeDataviewTask } from './dataviewTask'
import { hasVisibleSource, paneEditor } from './editor'

class QueryBlock extends MarkdownRenderChild {
  private query?: DvAst
  private sort?: DataviewTable
  private rendered?: string

  constructor(
    el: HTMLElement,
    private readonly source: string,
    private readonly origin: () => string,
    readonly standard: boolean,
    private readonly app: App,
    private readonly toggle: (task: DvTaskResult['task'], checked: boolean) => Promise<void>,
  ) {
    super(el)
    const open = (event: MouseEvent) => openDataviewLink(app, el, event)
    this.registerDomEvent(el, 'click', open)
    this.registerDomEvent(el, 'auxclick', open)
    // Controls and selectable embed text belong to the result, not the fence editor.
    const isolate = (event: MouseEvent) => {
      if (
        (event.target as Element | null)?.closest(
          'button, .opal-dataview-task-text, input, a, .opal-dataview-embed-body',
        )
      )
        event.stopPropagation()
    }
    this.registerDomEvent(el, 'mousedown', isolate)
    this.registerDomEvent(el, 'click', isolate)
    this.register(() => cancelDataviewEmbeds(el))
  }

  showSource() {
    const el = this.containerEl
    if (this.rendered === undefined && el.firstChild?.nodeName === 'PRE') return
    const focused = el.contains(el.ownerDocument.activeElement)
    this.sort = undefined
    this.rendered = undefined
    el.empty()
    const pre = el.createEl('pre')
    pre.createEl('code', { text: this.source })
    if (focused) {
      pre.tabIndex = -1
      pre.focus({ preventScroll: true })
    }
  }

  render(pages: readonly DvPage[] | undefined) {
    const el = this.containerEl
    const root = el.ownerDocument.createElement('div')
    root.className = 'opal-dataview'
    const controls: TaskControls = new Map()
    let taskRevision = ''
    const origin = this.origin()
    try {
      this.query ??= parseDql(this.source)
      if (pages) {
        const result = evaluate(this.query, pages, origin)
        renderDataviewResult(root, result, controls, this.toggle)
        // A task can look the same but have a new source revision. Never retain
        // write handlers bound to the old raw task after the index changes.
        if (result.kind === 'task') taskRevision = JSON.stringify(result.tasks)
      } else root.createEl('p', { cls: 'opal-dataview-status', text: 'Indexing notes…' })
    } catch (error) {
      root.empty()
      root.createEl('p', {
        cls: 'opal-dataview-error',
        text: error instanceof Error ? `Dataview: ${error.message}` : 'Dataview query failed.',
      })
    }
    // Compare before mounting or sorting so an updated query order is preserved
    // when the user clears the sort, and calendar navigation does not reset.
    const embeds = prepareDataviewEmbeds(this.app, root, origin)
    const signature = root.outerHTML + taskRevision
    if (signature === this.rendered) return
    this.rendered = signature
    const previousCalendar = captureCalendarState(el)
    const current = el.ownerDocument.activeElement
    const task = current?.getAttribute('data-opal-dv-task')
    const table = root.querySelector<HTMLTableElement>('.opal-dataview-table')
    let focus: HTMLElement | undefined
    if (table) {
      this.sort ??= new DataviewTable()
      focus = this.sort.attach(table, focusedDataviewHeader(el)?.cellIndex)
    }
    if (!focus && el.contains(current) && !previousCalendar?.focus) {
      if (task) focus = controls.get(task)
      else if (current?.matches('a')) {
        const sameLink = (link: HTMLAnchorElement) =>
          link.getAttribute('href') === current.getAttribute('href') &&
          link.getAttribute('data-target') === current.getAttribute('data-target') &&
          link.textContent === current.textContent
        const index = [...el.querySelectorAll('a')]
          .filter(sameLink)
          .indexOf(current as HTMLAnchorElement)
        focus = [...root.querySelectorAll('a')].filter(sameLink)[index]
      }
      if (!focus) {
        root.tabIndex = -1
        focus = root
      }
    }
    el.replaceChildren(root)
    if (embeds) void mountDataviewEmbeds(this.app, el, embeds)
    mountCalendars(root, previousCalendar)
    focus?.focus({ preventScroll: true })
  }

  get needsPages() {
    return this.query !== undefined
  }
}

// The supported Obsidian API does not expose other community plugins. Prefer
// the existing processor if available; explicit opal-dataview fences still work.
function hasDedicatedDataview(app: App) {
  const { plugins } = app as App & {
    plugins?: { plugins?: { dataview?: unknown }; enabledPlugins?: Set<string> }
  }
  return Boolean(plugins?.plugins?.dataview || plugins?.enabledPlugins?.has('dataview'))
}

export class Dataview {
  private readonly blocks = new Set<QueryBlock>()
  private readonly reading = new Set<ReadingInline>()
  private readonly live = new Map<EditorView, boolean>()
  private readonly pending = new Set<string>()
  private readonly index: DataviewIndex
  private readonly bookmarks: DataviewBookmarks
  private bookmarkTimer?: number
  private ready = false
  private running = true
  private inlineRefreshQueued = false
  private dedicated: boolean
  private rawPages?: readonly DvPage[]
  private pages?: readonly DvPage[]

  constructor(
    plugin: Plugin,
    private enabled: boolean,
  ) {
    const { app } = plugin
    this.dedicated = hasDedicatedDataview(app)
    this.bookmarks = new DataviewBookmarks(app)
    this.index = new DataviewIndex(app.vault, (pages) => {
      this.rawPages = pages
      this.publish()
    })

    const originFrom = ({ sourcePath }: MarkdownPostProcessorContext) => {
      const file = app.vault.getFileByPath(sourcePath)
      return () => file?.path ?? sourcePath
    }
    const toggle = async (task: DvTaskResult['task'], checked: boolean) => {
      const key = JSON.stringify([task.path, task.line])
      if (!this.running || !this.enabled || this.pending.has(key))
        throw new Error('Task is unavailable. Try again.')
      this.pending.add(key)
      try {
        await writeDataviewTask(
          app.vault,
          () => {
            const { workspace } = app
            const active = workspace.activeEditor
            if (
              active?.file?.path === task.path &&
              active.editor &&
              (!(active instanceof MarkdownView) || active.getMode() === 'source')
            )
              return active.editor
            // Focus may already be in the query view. Look through open source
            // notes as well so a background dirty buffer cannot overwrite us.
            let editor: MarkdownView['editor'] | undefined
            for (const leaf of workspace.getLeavesOfType('markdown')) {
              const pane = leaf.view
              if (
                !(pane instanceof MarkdownView) ||
                pane.file?.path !== task.path ||
                pane.getMode() !== 'source'
              )
                continue
              if (editor && editor !== pane.editor && editor.getValue() !== pane.editor.getValue())
                throw new Error('Task note has conflicting open editors.')
              editor ??= pane.editor
            }
            return editor
          },
          task,
          checked,
        )
      } finally {
        this.pending.delete(key)
      }
    }
    const mount = (
      source: string,
      el: HTMLElement,
      context: MarkdownPostProcessorContext,
      standard: boolean,
    ) => {
      if (standard && hasDedicatedDataview(app)) return
      const block = new QueryBlock(el, source, originFrom(context), standard, app, toggle)
      context.addChild(block)
      this.blocks.add(block)
      block.register(() => {
        this.blocks.delete(block)
        this.syncIndex()
      })
      if (this.blockEnabled(block)) block.render(this.pages)
      else block.showSource()
      this.syncIndex()
    }
    plugin.registerMarkdownCodeBlockProcessor(
      'dataview',
      (source, el, ctx) => mount(source, el, ctx, true),
      1000,
    )
    plugin.registerMarkdownCodeBlockProcessor('opal-dataview', (source, el, ctx) =>
      mount(source, el, ctx, false),
    )
    plugin.registerMarkdownPostProcessor((el, ctx) => {
      if (hasDedicatedDataview(app) || el.closest('.markdown-source-view')) return
      const part = ReadingInline.mount(app, el, ctx.getSectionInfo(el), originFrom(ctx))
      if (!part) return
      ctx.addChild(part)
      this.reading.add(part)
      part.register(() => {
        this.reading.delete(part)
        this.syncIndex()
      })
      part.render(this.enabled, this.pages)
      this.syncIndex()
    }, 1000)
    plugin.registerEditorExtension(
      liveDataviewInline(
        app,
        () => this.enabled && !this.dedicated,
        () => this.pages,
        (view, interested) => {
          if (this.live.get(view) === interested) return
          if (interested === undefined) this.live.delete(view)
          else this.live.set(view, interested)
          this.syncIndex()
        },
      ),
    )
    plugin.addCommand({
      id: 'insert-dataview',
      name: 'Insert Dataview query',
      editorCheckCallback: (checking, editor) => {
        if (!this.enabled) return false
        const pane = app.workspace.getActiveViewOfType(MarkdownView)
        if (!pane || pane.editor !== editor) return false
        const view = paneEditor(pane)
        if (!view || !hasVisibleSource(view)) return false
        if (!checking) insertDataview(view)
        return true
      },
    })
    plugin.registerEvent(
      app.workspace.on('layout-change', () => {
        if (this.bookmarkTimer !== undefined) this.refreshBookmarks()
        const dedicated = hasDedicatedDataview(app)
        if (dedicated === this.dedicated) return
        this.dedicated = dedicated
        this.refresh()
      }),
    )
    plugin.register(() => {
      this.running = false
      this.setEnabled(false)
      this.blocks.clear()
      this.reading.clear()
      this.live.clear()
    })
    app.workspace.onLayoutReady(() => {
      if (!this.running) return
      this.ready = true
      this.dedicated = hasDedicatedDataview(app)
      this.refresh()
    })
  }

  setEnabled(enabled: boolean) {
    if (enabled === this.enabled) return
    this.enabled = enabled
    this.refresh()
  }

  private publish() {
    if (!this.rawPages) return
    const pages = this.bookmarks.apply(this.rawPages)
    if (pages === this.pages) return
    this.pages = pages
    for (const block of this.blocks) {
      if (this.blockEnabled(block) && block.needsPages) block.render(pages)
    }
    if (this.enabled && !this.dedicated) {
      for (const part of this.reading) part.render(true, pages)
    }
    this.refreshInline()
  }

  private readonly refreshBookmarks = () => {
    if (this.bookmarks.update()) this.publish()
  }

  private startIndex() {
    if (this.bookmarkTimer === undefined) {
      this.bookmarks.update()
      this.bookmarkTimer = window.setInterval(this.refreshBookmarks, 30_000)
    }
    this.index.start()
  }

  private refresh() {
    for (const block of this.blocks) {
      if (this.blockEnabled(block)) block.render(this.pages)
      else block.showSource()
    }
    for (const part of this.reading) part.render(this.enabled && !this.dedicated, this.pages)
    this.syncIndex()
    this.refreshInline()
  }

  private refreshInline() {
    if (this.inlineRefreshQueued || !this.live.size || !this.running) return
    this.inlineRefreshQueued = true
    queueMicrotask(() => {
      this.inlineRefreshQueued = false
      if (!this.running) return
      // Updating a ViewPlugin during its own transaction is not allowed.
      for (const view of this.live.keys()) invalidateDataviewInline(view)
    })
  }

  private blockEnabled(block: QueryBlock) {
    return this.enabled && !(block.standard && this.dedicated)
  }

  private syncIndex() {
    if (this.ready && this.enabled && this.running) {
      if (!this.dedicated) {
        if (this.reading.size) {
          this.startIndex()
          return
        }
        for (const interested of this.live.values()) {
          if (interested) {
            this.startIndex()
            return
          }
        }
      }
      for (const block of this.blocks) {
        if (this.blockEnabled(block) && block.needsPages) {
          this.startIndex()
          return
        }
      }
    }
    this.index.stop()
    window.clearInterval(this.bookmarkTimer)
    this.bookmarkTimer = undefined
    this.rawPages = undefined
    this.pages = undefined
  }
}
