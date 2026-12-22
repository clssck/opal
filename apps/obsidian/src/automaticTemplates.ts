import { type TemplateSettings, templateFor } from '@opal/core/templates'
import type { Editor, TFile, Vault, Workspace } from 'obsidian'
import { sourceEditor, writeNote } from './noteEdit'

const OCCUPIED = new Error('Template destination is no longer empty.')

interface TemplateJob {
  path: string
  controller: AbortController
  timer?: number
}

interface AutomaticTemplateHost {
  settings(): TemplateSettings
  render(source: string, path: string, signal: AbortSignal): Promise<string | null>
  retitling(file: TFile): boolean
  error(error: unknown): void
}

export class AutomaticTemplates {
  private readonly pending = new Map<TFile, TemplateJob>()
  private readonly seen = new WeakSet<TFile>()

  constructor(
    private readonly vault: Vault,
    private readonly workspace: Workspace,
    private readonly host: AutomaticTemplateHost,
  ) {}

  created(file: TFile) {
    if (
      this.seen.has(file) ||
      !this.host.settings().rules.length ||
      file.extension.toLowerCase() !== 'md'
    )
      return
    this.seen.add(file)
    this.schedule(file)
  }

  renamed() {
    // Obsidian also mutates descendants' paths in place on folder renames.
    for (const [file, job] of this.pending) {
      if (job.path === file.path) continue
      window.clearTimeout(job.timer)
      job.controller.abort()
      this.schedule(file)
    }
  }

  ignore(file: TFile) {
    this.seen.add(file)
    this.cancel(file)
  }

  edited(file: TFile, editor: Editor) {
    if (this.pending.has(file) && editor.getValue()) this.cancel(file)
  }

  deleted() {
    for (const [file] of this.pending) {
      if (this.vault.getFileByPath(file.path) !== file) this.cancel(file)
    }
  }

  stop() {
    for (const [file] of this.pending) this.cancel(file)
  }

  private cancel(file: TFile) {
    const job = this.pending.get(file)
    if (!job) return
    this.pending.delete(file)
    window.clearTimeout(job.timer)
    job.controller.abort()
  }

  private schedule(file: TFile) {
    const path = file.path
    const job: TemplateJob = { path, controller: new AbortController() }
    this.pending.set(file, job)
    const provisional = /^Untitled(?: \d+)?$/i.test(file.basename)
    const start = () => {
      if (provisional && this.host.retitling(file)) {
        job.timer = window.setTimeout(start, 250)
      } else {
        void this.apply(file, job).finally(() => {
          if (this.pending.get(file) === job) this.cancel(file)
        })
      }
    }
    // Native New note creates a placeholder before the name editor commits.
    // A rename restarts against the final path; keeping Untitled is also valid.
    job.timer = window.setTimeout(start, provisional ? 1000 : 0)
  }

  private async apply(file: TFile, job: TemplateJob) {
    const { path, controller } = job
    const { signal } = controller
    const { vault, workspace, host } = this
    const templatePath = templateFor(path, host.settings())
    const template = templatePath ? vault.getFileByPath(templatePath) : null
    if (!template || !templatePath) return
    const current = () =>
      !signal.aborted &&
      file.path === path &&
      vault.getFileByPath(path) === file &&
      template.path === templatePath &&
      vault.getFileByPath(templatePath) === template &&
      templateFor(path, host.settings()) === templatePath
    const editor = () => sourceEditor(workspace, file)
    const emptyBuffer = () => {
      try {
        return (editor()?.getValue() ?? '') === ''
      } catch {
        // Split panes with diverging buffers are never safe to seed.
        return false
      }
    }
    try {
      if (
        !current() ||
        !emptyBuffer() ||
        (await vault.read(file)) !== '' ||
        !current() ||
        !emptyBuffer()
      )
        return
      const source = await vault.cachedRead(template)
      if (!current() || !emptyBuffer()) return
      const rendered = await host.render(source, path, signal)
      if (
        !rendered ||
        !current() ||
        !emptyBuffer() ||
        (await vault.read(file)) !== '' ||
        !current() ||
        !emptyBuffer()
      )
        return
      const seed = (content: string) => {
        if (content !== '') throw OCCUPIED
        return rendered
      }
      const open = editor()
      try {
        await writeNote(vault, editor, path, seed, { available: current }, 'opal-auto-template')
      } catch (error) {
        if (error === OCCUPIED || open || !current() || !emptyBuffer() || !editor()) throw error
        // Opening an empty editor while Vault.process acquires its lock changes
        // the safe target from disk to that buffer.
        await writeNote(vault, editor, path, seed, { available: current }, 'opal-auto-template')
      }
    } catch (error) {
      if (error !== OCCUPIED && current() && emptyBuffer()) host.error(error)
    }
  }
}

export function captureTemplateSelection(editor: Editor) {
  const [range, extra] = editor.listSelections()
  if (!range || extra) return
  const { anchor, head } = range
  const selection = editor.getSelection()
  const source = editor.getValue()
  return {
    selection,
    insert(content: string) {
      const [current, another] = editor.listSelections()
      if (
        !current ||
        another ||
        current.anchor.line !== anchor.line ||
        current.anchor.ch !== anchor.ch ||
        current.head.line !== head.line ||
        current.head.ch !== head.ch ||
        source !== editor.getValue()
      )
        return false
      editor.replaceSelection(content, 'opal-template')
      return true
    },
  }
}
