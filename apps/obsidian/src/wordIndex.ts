import { NgramModel } from '@opal/core/ngram'
import type { EventRef, TAbstractFile, TFile, Vault } from 'obsidian'

function isFile(entry: TAbstractFile): entry is TFile {
  return 'extension' in entry
}

function isMarkdown(file: TFile) {
  return file.extension.toLowerCase() === 'md'
}

export class VaultWordIndex {
  private model?: NgramModel
  private refs: EventRef[] = []
  // undefined when idle, null while a slice is running.
  private timer?: ReturnType<typeof setTimeout> | null
  private generation = 0
  private rescan = false
  private files?: ArrayIterator<TFile>
  // TFile follows moves. Keep the last indexed text so edits can undo its exact counts.
  private readonly contents = new Map<TFile, string>()
  private readonly pending = new Set<TFile>()

  constructor(private readonly vault: Vault) {}

  start(): void {
    if (this.model) return
    this.model = new NgramModel()
    this.refs = [
      this.vault.on('create', this.changed),
      this.vault.on('modify', this.changed),
      this.vault.on('delete', this.changed),
      this.vault.on('rename', (file) => {
        if (isFile(file) && isMarkdown(file) && this.contents.has(file)) return
        this.changed(file)
      }),
    ]
    this.rescan = true
    this.schedule()
  }

  stop(): void {
    for (const ref of this.refs) this.vault.offref(ref)
    this.refs = []
    clearTimeout(this.timer ?? undefined)
    this.timer = undefined
    this.model = undefined
    this.generation++
    this.rescan = false
    this.files = undefined
    this.pending.clear()
    this.contents.clear()
  }

  complete(context: string[], prefix: string, limit: number): Promise<string[]> {
    return Promise.resolve(this.model?.complete(context, prefix, limit) ?? [])
  }

  private changed = (entry: TAbstractFile) => {
    if (isFile(entry)) {
      if (!isMarkdown(entry) && !this.contents.has(entry)) return
      this.pending.add(entry)
    } else {
      // A folder event need not include events for its descendants. Reconcile
      // membership once per burst, without rereading unchanged notes.
      this.rescan = true
    }
    this.schedule()
  }

  private schedule() {
    if (!this.model || this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain(this.generation)
    }, 0)
  }

  private async drain(generation: number) {
    if (this.rescan) {
      this.rescan = false
      this.files = this.vault.getMarkdownFiles().values()
      for (const file of this.contents.keys()) {
        if (this.vault.getFileByPath(file.path) !== file) this.pending.add(file)
      }
    }

    // Prioritize live edits over the background scan. Even cached reads can
    // resolve as microtasks, so yield to the editor between short slices.
    const deadline = performance.now() + 4
    do {
      const changed = this.pending.size ? this.pending.values().next().value : undefined
      const file = changed ?? this.files?.next().value
      if (!file) {
        this.files = undefined
        break
      }
      if (changed) this.pending.delete(file)
      else if (this.contents.has(file)) continue
      await this.update(file, generation)
      if (this.generation !== generation) return
    } while (performance.now() < deadline)

    this.timer = undefined
    if (this.rescan || this.files || this.pending.size) this.schedule()
  }

  private async update(file: TFile, generation: number) {
    const path = file.path
    const previous = this.contents.get(file)
    if (!isMarkdown(file) || this.vault.getFileByPath(path) !== file) {
      if (previous !== undefined) {
        this.model?.remove(previous)
        this.contents.delete(file)
      }
      return
    }

    // Keep the last good revision on read errors. A subsequent change retries it.
    const text = await this.vault.cachedRead(file).catch(() => undefined)
    const model = generation === this.generation ? this.model : undefined
    if (!model) return
    if (file.path !== path) this.pending.add(file)
    if (text === undefined || text === previous || this.pending.has(file)) return
    if (this.vault.getFileByPath(path) !== file) return
    if (previous !== undefined) model.remove(previous)
    model.add(text)
    this.contents.set(file, text)
  }
}
