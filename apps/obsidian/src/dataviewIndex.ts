import type { DvListItem, DvPage } from '@opal/core/dataview'
import {
  dataviewNote,
  dataviewPath,
  localCsvPaths,
  parseCsvPage,
  parseIndexedMetadata,
  parseLists,
  type IndexedMetadata,
} from '@opal/core/metadata'
import type { TFile, Vault } from 'obsidian'
import type { IndexCache } from './indexCache'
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

// A page whose list tree is not built yet keeps only its note here: the source
// until the first read, then the tree. Pages never hold a closure or the
// vault, so an old snapshot cannot pin anything beyond its own text. The shared
// descriptor is added to a page that has no `lists` key; redefining a data
// property as an accessor would turn every page into a dictionary object.
const lazyLists = new WeakMap<DvPage, string | DvListItem[]>()
const listsDescriptor: PropertyDescriptor = {
  get(this: DvPage) {
    const state = lazyLists.get(this)!
    if (typeof state !== 'string') return state
    const lists = parseLists(state)
    lazyLists.set(this, lists)
    return lists
  },
  enumerable: true,
  configurable: true,
}

function deferLists(page: DvPage, state: string | DvListItem[]): void {
  lazyLists.set(page, state)
  Object.defineProperty(page, 'lists', listsDescriptor)
}

// A spread or destructure would read the accessor and build the tree.
function withoutLists(page: DvPage): Omit<DvPage, 'lists'> {
  const copy: Record<string, unknown> = {}
  const source = page as unknown as Record<string, unknown>
  for (const key of Object.keys(page)) if (key !== 'lists') copy[key] = source[key]
  return copy as unknown as Omit<DvPage, 'lists'>
}

function samePage(a: DvPage, b: DvPage): boolean {
  // The same note always builds the same tree: compare around it.
  const source = lazyLists.get(a)
  if (typeof source === 'string' && source === lazyLists.get(b))
    return sameValue(withoutLists(a), withoutLists(b))
  return sameValue(a, b)
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function mapping(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function inlineFields(value: unknown): value is Record<string, string[]> {
  return mapping(value) && Object.values(value).every(strings)
}

// IndexedDB stores the parser's structured clone, not a live page (whose
// enumerable lists getter would eagerly materialize every deferred tree).
function isMetadata(data: unknown, path: string): data is IndexedMetadata {
  if (
    !mapping(data) ||
    !mapping(data.fields) ||
    !inlineFields(data.inline) ||
    !(data.frontmatter === null || mapping(data.frontmatter)) ||
    !strings(data.tags) ||
    !strings(data.outlinks) ||
    !strings(data.csvSources) ||
    !Array.isArray(data.tasks) ||
    !data.tasks.every(
      (task) =>
        mapping(task) &&
        task.path === path &&
        Number.isInteger(task.line) &&
        typeof task.text === 'string' &&
        typeof task.raw === 'string' &&
        typeof task.checked === 'boolean' &&
        typeof task.status === 'string' &&
        strings(task.tags) &&
        (task.dependsOn === undefined || strings(task.dependsOn)) &&
        (task.queryTags === undefined || strings(task.queryTags)) &&
        (task.bullets === undefined ||
          (Array.isArray(task.bullets) &&
            task.bullets.every(
              (bullet) =>
                mapping(bullet) &&
                typeof bullet.text === 'string' &&
                Number.isInteger(bullet.line) &&
                Number.isInteger(bullet.depth),
            ))) &&
        (task.reminder === undefined || typeof task.reminder === 'string'),
    )
  )
    return false
  if (typeof data.listSource === 'string') return data.lists === undefined
  return (
    data.listSource === undefined &&
    Array.isArray(data.lists) &&
    data.lists.every(
      (item) =>
        mapping(item) &&
        Number.isInteger(item.line) &&
        typeof item.text === 'string' &&
        typeof item.symbol === 'string' &&
        strings(item.tags) &&
        (item.inline === undefined || inlineFields(item.inline)) &&
        (item.outlinks === undefined ||
          (Array.isArray(item.outlinks) &&
            item.outlinks.every((link) => mapping(link) && typeof link.target === 'string'))),
    )
  )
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

  constructor(vault: Vault, onUpdate?: PageListener, cache?: IndexCache) {
    super(vault, BATCH_MS, cache)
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

  protected restore(file: TFile, data: unknown) {
    if (!isMetadata(data, file.path)) return
    return this.update(file, this.note(file.path, data))
  }

  protected parse(
    file: TFile,
    text: string,
    previous?: DvPage,
    save?: (data: IndexedMetadata) => void,
  ): DvPage {
    const { path } = file
    if (previous && previous.path !== path) this.remove(previous)
    if (file.extension.toLowerCase() === 'csv')
      return this.update(file, parseCsvPage(path, text), previous)
    const metadata = parseIndexedMetadata(text, path)
    save?.(metadata)
    return this.update(file, this.note(path, metadata), previous)
  }

  private note(path: string, metadata: IndexedMetadata) {
    const sources = this.sources.get(path)
    if (metadata.csvSources.length) {
      if (!sameValue(sources, metadata.csvSources)) {
        this.sources.set(path, metadata.csvSources)
        this.refreshExtras()
      }
    } else if (this.sources.delete(path)) {
      this.refreshExtras()
    }
    const page = dataviewNote(path, metadata)
    if (metadata.listSource !== undefined) deferLists(page, metadata.listSource)
    return page
  }

  private update(file: TFile, page: DvPage, previous?: DvPage) {
    if (file.stat) {
      const { ctime, mtime, size } = file.stat
      Object.assign(page, { ctime, mtime, size })
    }
    if (previous && samePage(previous, page)) return previous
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
    const state = lazyLists.get(page)
    const moved: DvPage = {
      ...(state === undefined ? page : withoutLists(page)),
      ...dataviewPath(path),
      tasks: page.tasks.length ? page.tasks.map((task) => ({ ...task, path })) : page.tasks,
    }
    if (state !== undefined) deferLists(moved, state)
    return moved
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
