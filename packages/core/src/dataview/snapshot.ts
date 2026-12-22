import { localCsvPaths } from '../metadata'
import { DataviewError, type DvPage } from './types'
import type { Source } from './vendor/data-index/source'
import { type DataObject, Link } from './vendor/data-model/value'
import type { LinkHandler } from './vendor/expression/context'
import { markAccessorRow } from './vendor/util/dictionary'
import {
  csvFields,
  dateRevision,
  inferOutlink,
  pageFields,
  serializeFile,
  type FileData,
} from './values'

// A revision is immutable. Share its lookup tables, reverse links and lazily
// typed values between queries without retaining a closed vault or editor.
let snapshots = new WeakMap<readonly DvPage[], Snapshot>()
let snapshotRevision = dateRevision()

// Typing a page (dates, links, tasks) dominates a refresh, yet a published page
// is immutable and an edit republishes every other page unchanged. Keep each
// page's typed value across snapshots and reuse it only after checking every
// outside input it read: how each link resolved, its inlinks, and the Luxon
// zone and locale that shaped its dates.
interface Memo<T> {
  revision: number
  // Flat [link path, resolved path, ...] pairs from the build.
  trace?: string[]
  value: T
}

interface FileMemo extends Memo<FileData> {
  outlinks: Link[]
  inlinks: string[]
}

const fieldMemos = new WeakMap<DvPage, Memo<DataObject>>()
// Each page has its own fields object. A change in typed fields also invalidates
// file.fields, aliases and day. Never put a snapshot-bound getter in these memos.
const fileMemos = new WeakMap<DataObject, FileMemo>()
const csvMemos = new WeakMap<DvPage, Memo<DataObject[]>>()

// V8 can share a descriptor array with unrelated objects such as editor
// frontmatter. A getter that captures a snapshot can then pin the whole vault.
const fileLoaders = new WeakMap<DataObject, () => FileData>()
const fileDescriptor = {
  get(this: DataObject) {
    return fileLoaders.get(this)!().file
  },
  enumerable: true,
  configurable: true,
}

const lazyFields = ['file'] as const
class PageRecord {
  constructor(
    readonly data: DataObject,
    private readonly load: () => FileData,
  ) {
    fileLoaders.set(data, load)
    Object.defineProperty(data, 'file', fileDescriptor)
    markAccessorRow(data, lazyFields)
  }
  get tasks() {
    return this.load().tasks
  }
}

export function snapshotFor(pages: readonly DvPage[]): Snapshot {
  // A later query can be the first to read file dates. Don't combine them
  // with fields interpreted under a previous set of date defaults.
  const revision = dateRevision()
  if (snapshotRevision !== revision) {
    snapshots = new WeakMap()
    snapshotRevision = revision
  }
  let snapshot = snapshots.get(pages)
  if (!snapshot) {
    snapshot = new Snapshot(pages)
    snapshots.set(pages, snapshot)
  }
  return snapshot
}

function normalizePath(path: string): string {
  const parts: string[] = []
  for (const part of path.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return ''
      parts.pop()
    } else parts.push(part)
  }
  return parts.join('/')
}

export class Snapshot {
  private readonly paths = new Map<string, DvPage>()
  private folded?: Map<string, DvPage>
  private names?: Map<string, DvPage[]>
  private readonly records = new Map<DvPage, PageRecord>()
  private readonly csvData = new Map<DvPage, DataObject[]>()
  private readonly outgoing = new Map<DvPage, Link[]>()
  private incoming?: Map<string, Set<DvPage>>

  constructor(private readonly pages: readonly DvPage[]) {
    for (const page of pages) this.paths.set(page.path, page)
  }

  // The origin and fully qualified links normally hit the exact path map.
  // Don't rebuild two vault-wide fallback indexes for every field-only refresh.
  private find(path: string): DvPage | undefined {
    const exact = this.paths.get(path) ?? this.paths.get(`${path}.md`)
    if (exact) return exact
    if (!this.folded) {
      this.folded = new Map()
      for (const page of this.pages) this.folded.set(page.path.toLowerCase(), page)
    }
    const key = path.toLowerCase()
    return this.folded.get(key) ?? this.folded.get(`${key}.md`)
  }

  private byName(name: string) {
    if (!this.names) {
      this.names = new Map()
      for (const page of this.pages) {
        if (page.csv) continue
        const key = page.name.toLowerCase()
        const matches = this.names.get(key)
        if (matches) matches.push(page)
        else this.names.set(key, [page])
      }
    }
    return this.names.get(name)
  }

  resolve(target: string, origin: string): DvPage | undefined {
    if (!target) return this.paths.get(origin)
    const base = origin.slice(0, origin.lastIndexOf('/') + 1)
    if (/^\.{1,2}\//.test(target)) return this.find(normalizePath(base + target))
    if (target.startsWith('/')) return this.find(normalizePath(target))
    const direct =
      (target.includes('/') ? this.find(target) : undefined) ??
      this.find(base + target) ??
      this.find(target)
    if (direct) return direct
    const name = target
      .slice(target.lastIndexOf('/') + 1)
      .replace(/\.md$/i, '')
      .toLowerCase()
    const candidates = this.byName(name)
    if (!candidates) return
    let best: DvPage | undefined
    let bestScore = -1
    const suffix = '/' + target.replace(/\.md$/i, '').toLowerCase()
    for (const page of candidates) {
      if (!('/' + page.link.toLowerCase()).endsWith(suffix)) continue
      let shared = 0
      for (let i = 0; i < base.length && page.path[i] === base[i]; i++)
        if (base[i] === '/') shared = i + 1
      if (
        shared > bestScore ||
        (shared === bestScore && best && page.path.length < best.path.length)
      ) {
        bestScore = shared
        best = page
      }
    }
    return best
  }

  private destination(path: string, origin: string): string {
    const resolved = this.paths.get(path) ?? this.resolve(path, origin)
    if (resolved) return resolved.path
    // Attachments are not metadata pages. Resolve relative links before
    // passing the vault path to a host, without permitting traversal above it.
    if (/^\.{1,2}\//.test(path)) {
      const base = origin.slice(0, origin.lastIndexOf('/') + 1)
      return normalizePath(base + path) || path
    }
    return path
  }

  link(link: Link, origin: string): Link {
    const path = this.destination(link.path, origin)
    return path === link.path ? link : link.withPath(path)
  }

  private fresh(memo: Memo<unknown>, origin: string): boolean {
    if (memo.revision !== snapshotRevision) return false
    if (!memo.trace) return true
    for (let i = 0; i < memo.trace.length; i += 2)
      if (this.destination(memo.trace[i], origin) !== memo.trace[i + 1]) return false
    return true
  }

  private build<T>(page: DvPage, make: (resolve: (link: Link) => Link) => T): Memo<T> {
    let trace: string[] | undefined
    const value = make((link) => {
      const resolved = this.link(link, page.path)
      ;(trace ??= []).push(link.path, resolved.path)
      return resolved
    })
    return { revision: snapshotRevision, trace, value }
  }

  private links(page: DvPage): Link[] {
    let links = this.outgoing.get(page)
    if (!links) {
      links = (page.outlinks ?? []).map((target) => this.link(inferOutlink(target), page.path))
      this.outgoing.set(page, links)
    }
    return links
  }

  private sameSources(paths: string[], sources: Set<DvPage> | undefined): boolean {
    if (!sources) return paths.length === 0
    if (paths.length !== sources.size) return false
    let i = 0
    for (const source of sources) if (source.path !== paths[i++]) return false
    return true
  }

  private backlinks(path: string): Set<DvPage> | undefined {
    if (!this.incoming) {
      this.incoming = new Map()
      for (const page of this.pages) {
        if (!page.outlinks?.length) continue
        for (const link of this.links(page)) {
          const sources = this.incoming.get(link.path)
          if (sources) sources.add(page)
          else this.incoming.set(link.path, new Set([page]))
        }
      }
    }
    return this.incoming.get(path)
  }

  csvRows(page: DvPage): DataObject[] {
    let rows = this.csvData.get(page)
    if (!rows) {
      let memo = csvMemos.get(page)
      if (!memo || !this.fresh(memo, page.path)) {
        memo = this.build(page, (resolve) => page.csv!.map((row) => csvFields(row, resolve)))
        csvMemos.set(page, memo)
      }
      rows = memo.value
      this.csvData.set(page, rows)
    }
    return rows
  }

  get(page: DvPage) {
    const cached = this.records.get(page)
    if (cached) return cached
    let memo = fieldMemos.get(page)
    if (!memo || !this.fresh(memo, page.path)) {
      memo = this.build(page, (resolve) => pageFields(page, resolve))
      fieldMemos.set(page, memo)
    }
    // WHERE and SORT often discard most rows before a projection reads file.
    // Keep file enumerable for grouping, flattening and task row spreads.
    const fields = memo.value
    let file: FileData | undefined
    const load = () => (file ??= this.fileData(page, fields))
    const record = new PageRecord({ ...fields }, load)
    this.records.set(page, record)
    return record
  }

  private fileData(page: DvPage, fields: DataObject): FileData {
    const outlinks = this.links(page)
    const sources = this.backlinks(page.path)
    let memo = fileMemos.get(fields)
    if (
      !memo ||
      memo.outlinks.length !== outlinks.length ||
      !this.sameSources(memo.inlinks, sources) ||
      !memo.outlinks.every((link, i) => link.path === outlinks[i].path) ||
      !this.fresh(memo, page.path)
    ) {
      const inlinks = Array.from(sources ?? [], (source) => source.path)
      const built = this.build(page, (resolve) =>
        serializeFile(
          page,
          fields,
          outlinks,
          inlinks.map((path) => Link.file(path)),
          resolve,
        ),
      )
      memo = { ...built, outlinks, inlinks }
      fileMemos.set(fields, memo)
    }
    return memo.value
  }

  handlers(origin: string): LinkHandler {
    const lookup = (path: string) => this.paths.get(path) ?? this.resolve(path, origin)
    return {
      normalize: (path) => lookup(path)?.path ?? path,
      exists: (path) => !!lookup(path),
      resolve: (path): DataObject | null => {
        const page = lookup(path)
        return page && !page.csv ? this.get(page).data : null
      },
    }
  }

  select(source: Source, origin: string): Set<DvPage> {
    switch (source.type) {
      case 'empty':
        return new Set()
      case 'tag': {
        const tag = source.tag.slice(1).toLowerCase()
        const matches = new Set<DvPage>()
        for (const page of this.pages) {
          if (page.csv) continue
          for (const raw of page.tags) {
            const current = raw.replace(/^#/, '').toLowerCase()
            if (current === tag || current.startsWith(`${tag}/`)) {
              matches.add(page)
              break
            }
          }
        }
        return matches
      }
      case 'folder': {
        const folder = source.folder.replace(/^\/+|\/+$/g, '').toLowerCase()
        const matches = new Set<DvPage>()
        for (const page of this.pages) {
          if (!page.csv && (!folder || page.path.toLowerCase().startsWith(`${folder}/`)))
            matches.add(page)
        }
        if (!matches.size && folder) {
          const page = this.find(source.folder)
          if (page && !page.csv) matches.add(page)
        }
        return matches
      }
      case 'csv': {
        for (const path of localCsvPaths(source.path, origin)) {
          const page = this.paths.get(path)
          if (page?.csv) return new Set([page])
        }
        throw new DataviewError(`Local CSV not found in this vault: ${source.path}`)
      }
      case 'link': {
        const page = this.resolve(source.file, origin)
        if (source.direction === 'incoming')
          return new Set(this.backlinks(page?.path ?? source.file))
        const matches = new Set<DvPage>()
        if (page)
          for (const link of this.links(page)) {
            const other = this.paths.get(link.path)
            if (other && !other.csv) matches.add(other)
          }
        return matches
      }
      case 'negate': {
        const skipped = this.select(source.child, origin)
        const matches = new Set<DvPage>()
        for (const page of this.pages) if (!page.csv && !skipped.has(page)) matches.add(page)
        return matches
      }
      case 'binaryop': {
        const left = this.select(source.left, origin)
        const right = this.select(source.right, origin)
        if (source.op === '|') {
          for (const page of right) left.add(page)
        } else {
          for (const page of left) if (!right.has(page)) left.delete(page)
        }
        return left
      }
    }
  }
}
