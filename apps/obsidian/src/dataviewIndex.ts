import type { DvPage } from '@opal/core/dataview'
import {
  dataviewNote,
  dataviewPath,
  localCsvPaths,
  parseCsvPage,
  parseMetadata,
} from '@opal/core/metadata'
import type { TFile, Vault } from 'obsidian'
import { VaultIndex } from './vaultIndex'

const pathOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
const BATCH_MS = 32

// Parsed metadata contains JSON-safe values. Compare without retaining the source
// or allocating serialized copies on every edit.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) && a.length === b.length && a.every((value, i) => sameValue(value, b[i]))
    )
  }
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(b)) return false
  const left = a as Record<string, unknown>
  const right = b as Record<string, unknown>
  let count = 0
  for (const key in left) {
    if (!Object.hasOwn(left, key)) continue
    if (!Object.hasOwn(right, key) || !sameValue(left[key], right[key])) return false
    count++
  }
  for (const key in right) {
    if (Object.hasOwn(right, key) && --count < 0) return false
  }
  return true
}

type PageListener = (pages: readonly DvPage[]) => void

export class DataviewIndex extends VaultIndex<DvPage> {
  private readonly sources = new Map<string, string[]>()
  private readonly candidates = new Set<string>()
  private readonly listeners = new Set<PageListener>()
  private pages?: readonly DvPage[]
  // Published page -> its latest unpublished revision. Superseded edits are
  // folded into one link so intermediate pages can be collected.
  private readonly revisions = new Map<DvPage, DvPage>()
  private readonly roots = new Map<DvPage, DvPage>()
  private readonly additions: DvPage[] = []
  private orderDirty = false

  constructor(vault: Vault, onUpdate?: PageListener) {
    super(vault, BATCH_MS)
    if (onUpdate) this.listeners.add(onUpdate)
  }

  // Tasks needs a continuous feed for reminders; Dataview only subscribes
  // while a query is visible. A late subscriber reuses the same snapshot.
  subscribe(listener: PageListener) {
    this.listeners.add(listener)
    this.start()
    if (this.pages) listener(this.pages)
    return () => {
      if (this.listeners.delete(listener) && !this.listeners.size) this.stop()
    }
  }

  edited(file: TFile, text: string) {
    this.enqueueText(file, text)
  }

  stop(): void {
    super.stop()
    this.sources.clear()
    this.candidates.clear()
    this.pages = undefined
    this.clearChanges()
  }

  protected parse(file: TFile, text: string, previous?: DvPage): DvPage {
    const { path } = file
    if (previous && previous.path !== path) this.remove(previous)
    let page: DvPage
    if (file.extension.toLowerCase() === 'csv') {
      page = parseCsvPage(path, text)
    } else {
      const metadata = parseMetadata(text, undefined, path)
      const sources = this.sources.get(path)
      if (metadata.csvSources.length) {
        if (!sameValue(sources, metadata.csvSources)) {
          this.sources.set(path, metadata.csvSources)
          this.refreshExtras()
        }
      } else if (this.sources.delete(path)) {
        this.refreshExtras()
      }
      page = dataviewNote(path, metadata)
    }
    if (file.stat) {
      const { ctime, mtime, size } = file.stat
      Object.assign(page, { ctime, mtime, size })
    }
    if (previous && sameValue(previous, page)) return previous
    if (this.pages && !this.orderDirty) {
      if (previous) {
        const root = this.roots.get(previous) ?? previous
        this.roots.delete(previous)
        this.roots.set(page, root)
        this.revisions.set(root, page)
      } else this.additions.push(page)
    }
    return page
  }

  protected move(page: DvPage, file: TFile): DvPage {
    const { path } = file
    if (page.path === path) return page
    this.orderDirty = true
    const sources = this.sources.get(page.path)
    if (sources) {
      this.sources.delete(page.path)
      this.sources.set(path, sources)
      this.refreshExtras()
    }
    return {
      ...page,
      ...dataviewPath(path),
      tasks: page.tasks.length ? page.tasks.map((task) => ({ ...task, path })) : page.tasks,
    }
  }

  protected remove(page: DvPage): void {
    this.orderDirty = true
    if (this.sources.delete(page.path)) this.refreshExtras()
  }

  protected tracksExtra(path: string): boolean {
    return this.candidates.has(path)
  }

  protected extraFiles(vault: Vault): Set<TFile> {
    this.candidates.clear()
    const files = new Set<TFile>()
    for (const [origin, sources] of this.sources) {
      for (const source of sources) {
        let found = false
        for (const path of localCsvPaths(source, origin)) {
          this.candidates.add(path)
          if (found) continue
          const file = vault.getFileByPath(path)
          if (file) {
            files.add(file)
            found = true
          }
        }
      }
    }
    return files
  }

  protected publish(entries: IterableIterator<DvPage>): void {
    const previous = this.pages
    const reuseOrder = previous && !this.orderDirty
    let pages: DvPage[]
    if (reuseOrder) {
      pages = this.revisions.size
        ? previous.map((page) => this.revisions.get(page) ?? page)
        : previous.slice()
      for (const page of this.additions) pages.push(this.revisions.get(page) ?? page)
    } else {
      // Renames and removals fall back to vault order before sorting collator ties.
      pages = [...entries]
    }
    // A stable sort puts new pages after existing pages with the same sort key.
    if (!reuseOrder || this.additions.length)
      pages.sort((a, b) => pathOrder.compare(a.path, b.path))
    this.pages = pages
    this.clearChanges()
    for (const listener of this.listeners) listener(this.pages)
  }

  private clearChanges(): void {
    this.revisions.clear()
    this.roots.clear()
    this.additions.length = 0
    this.orderDirty = false
  }
}
