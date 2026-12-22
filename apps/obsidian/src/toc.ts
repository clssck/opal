import { Transaction } from '@codemirror/state'
import {
  generateTocList,
  hasToc,
  parseHeadings,
  tocCommand,
  updateTocInContent,
} from '@opal/core/toc'
import {
  type Editor,
  Keymap,
  type MarkdownPostProcessorContext,
  MarkdownRenderChild,
  MarkdownView,
  type Plugin,
  type TAbstractFile,
  type TFile,
} from 'obsidian'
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

const TOC_LINK = 'a.opal-toc-link'

// A rendered ```toc fence. Its state is the note's headings, or null while the
// module is off and the fence shows its source.
interface Fence {
  readonly path: string
  readonly block: MarkdownRenderChild
  refresh(): void
}

export class NativeToc {
  private drafts = new WeakMap<TAbstractFile, Draft>()
  private readonly renamed = new WeakMap<TAbstractFile, number>()
  private renameRevision = 0
  private readonly fences = new Set<Fence>()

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
    // Obsidian has no `toc` fence of its own. Mirror the Web renderer: a clickable
    // outline of the note's headings that falls back to source when the module is off.
    plugin.registerMarkdownCodeBlockProcessor('toc', (source, el, context) =>
      this.mount(source, el, context),
    )
    plugin.registerEvent(
      plugin.app.metadataCache.on('changed', (file) => {
        for (const fence of this.fences) if (fence.path === file.path) fence.refresh()
      }),
    )
    plugin.register(() => {
      this.setEnabled(false)
      for (const { block } of this.fences) block.unload()
    })
  }

  setEnabled(enabled: boolean) {
    if (this.enabled === enabled) return
    this.enabled = enabled
    if (!enabled) this.drafts = new WeakMap()
    for (const fence of this.fences) fence.refresh()
  }

  private mount(source: string, el: HTMLElement, context: MarkdownPostProcessorContext) {
    const path = context.sourcePath
    const block = new MarkdownRenderChild(el)
    let shown: string | null | undefined
    const refresh = () => {
      const headings = this.enabled
        ? (this.plugin.app.metadataCache.getCache(path)?.headings ?? [])
        : null
      const key = headings && JSON.stringify(headings.map((h) => [h.level, h.heading]))
      if (key === shown) return
      shown = key
      const focused = el.contains(el.ownerDocument.activeElement)
      const index = [...el.querySelectorAll(TOC_LINK)].indexOf(
        el.ownerDocument.activeElement as Element,
      )
      el.empty()
      let landing: HTMLElement
      if (!headings) {
        landing = el.createEl('pre')
        landing.createEl('code', { text: source })
      } else if (headings.length === 0) {
        landing = el.createEl('nav', {
          cls: 'opal-toc opal-toc-empty',
          text: 'No headings in this note',
          attr: { 'aria-label': 'Table of contents' },
        })
      } else {
        landing = el.createEl('nav', {
          cls: 'opal-toc',
          attr: { 'aria-label': 'Table of contents' },
        })
        const top = Math.min(...headings.map((h) => h.level))
        headings.forEach((h, i) => {
          const link = landing.createEl('a', {
            cls: 'opal-toc-link',
            text: h.heading,
            attr: { href: '#', 'data-index': String(i) },
          })
          link.setCssProps({ '--opal-toc-depth': String(h.level - top) })
        })
      }
      if (!focused) return
      // The focused link was replaced. Keep the keyboard where it was.
      const links = el.querySelectorAll<HTMLElement>(TOC_LINK)
      const next = links[Math.min(Math.max(index, 0), links.length - 1)] ?? landing
      if (next === landing) landing.tabIndex = -1
      next.focus({ preventScroll: true })
    }
    const linkOf = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest<HTMLElement>(TOC_LINK)
      return link && el.contains(link) ? link : null
    }
    // Keep Live Preview from moving the cursor before the link opens.
    block.registerDomEvent(el, 'mousedown', (event) => {
      if (linkOf(event)) event.stopPropagation()
    })
    block.registerDomEvent(el, 'click', (event) => {
      const link = linkOf(event)
      if (!link) return
      event.preventDefault()
      event.stopPropagation()
      if (this.enabled) void this.reveal(path, link, el, event)
    })
    const fence: Fence = { path, block, refresh }
    context.addChild(block)
    this.fences.add(fence)
    block.register(() => this.fences.delete(fence))
    refresh()
  }

  // Resolve by position in the current heading list, so a duplicate title opens
  // its own heading and a link rendered before an edit never opens another one.
  private async reveal(path: string, link: HTMLElement, from: HTMLElement, event: MouseEvent) {
    const { vault, workspace, metadataCache } = this.plugin.app
    const heading = metadataCache.getCache(path)?.headings?.[Number(link.dataset.index)]
    const file = vault.getFileByPath(path)
    if (!file || file.extension.toLowerCase() !== 'md') {
      this.notice('This note no longer exists.')
      return
    }
    if (!heading || heading.heading !== link.textContent) {
      for (const fence of this.fences) if (fence.path === path) fence.refresh()
      return
    }
    const { line } = heading.position.start
    const target = Keymap.isModEvent(event)
    try {
      if (!target) {
        const leaf = workspace
          .getLeavesOfType('markdown')
          .find(
            ({ view }) =>
              view instanceof MarkdownView && view.file === file && view.containerEl.contains(from),
          )
        if (leaf) {
          workspace.setActiveLeaf(leaf, { focus: true })
          leaf.setEphemeralState({ line })
          return
        }
      }
      await workspace.getLeaf(target).openFile(file, { active: true, eState: { line } })
    } catch {
      if (this.enabled) this.notice(`Could not open ${path}.`)
    }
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
