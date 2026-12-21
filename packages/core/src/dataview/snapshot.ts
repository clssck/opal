import { Settings } from 'luxon'
import { localCsvPaths } from '../metadata'
import { DataviewError, type DvPage } from './types'
import type { Source } from './vendor/data-index/source'
import { type DataObject, Link } from './vendor/data-model/value'
import type { LinkHandler } from './vendor/expression/context'
import { csvFields, inferOutlink, serializePage, type PageData } from './values'

// A revision is immutable. Share its lookup tables, reverse links and lazily
// typed values between queries without retaining a closed vault or editor.
const snapshots = new WeakMap<readonly DvPage[], Snapshot>()

// Typing a page (dates, links, tasks) dominates a refresh, yet a published page
// is immutable and an edit republishes every other page unchanged. Keep each
// page's typed value across snapshots and reuse it only after checking every
// outside input it read: how each link resolved, its inlinks, and the Luxon
// zone and locale that shaped its dates.
interface Memo<T> {
  zone: unknown
  locale: string
  // Flat [link path, resolved path, ...] pairs from the build.
  trace: string[]
  value: T
}

interface RecordMemo extends Memo<PageData> {
  outlinks: Link[]
  inlinks: string[]
}

const recordMemos = new WeakMap<DvPage, RecordMemo>()
const csvMemos = new WeakMap<DvPage, Memo<DataObject[]>>()

export function snapshotFor(pages: readonly DvPage[]): Snapshot {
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
  private readonly folded = new Map<string, DvPage>()
  private readonly names = new Map<string, DvPage[]>()
  private readonly records = new Map<DvPage, PageData>()
  private readonly csvData = new Map<DvPage, DataObject[]>()
  private readonly outgoing = new Map<DvPage, Link[]>()
  private incoming?: Map<string, Set<DvPage>>

  constructor(private readonly pages: readonly DvPage[]) {
    for (const page of pages) {
      this.paths.set(page.path, page)
      this.folded.set(page.path.toLowerCase(), page)
      if (page.csv) continue
      const key = page.name.toLowerCase()
      const matches = this.names.get(key)
      if (matches) matches.push(page)
      else this.names.set(key, [page])
    }
  }

  private find(path: string): DvPage | undefined {
    return (
      this.paths.get(path) ??
      this.paths.get(`${path}.md`) ??
      this.folded.get(path.toLowerCase()) ??
      this.folded.get(`${path.toLowerCase()}.md`)
    )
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
    const candidates = this.names.get(name)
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
    if (memo.zone !== Settings.defaultZone || memo.locale !== Settings.defaultLocale) return false
    for (let i = 0; i < memo.trace.length; i += 2)
      if (this.destination(memo.trace[i], origin) !== memo.trace[i + 1]) return false
    return true
  }

  private build<T>(page: DvPage, make: (resolve: (link: Link) => Link) => T): Memo<T> {
    const trace: string[] = []
    const zone = Settings.defaultZone
    const locale = Settings.defaultLocale
    const value = make((link) => {
      const resolved = this.link(link, page.path)
      trace.push(link.path, resolved.path)
      return resolved
    })
    return { zone, locale, trace, value }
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

  get(page: DvPage): PageData {
    let data = this.records.get(page)
    if (!data) {
      const outlinks = this.links(page)
      const sources = this.backlinks(page.path)
      let memo = recordMemos.get(page)
      if (
        !memo ||
        memo.outlinks.length !== outlinks.length ||
        !this.sameSources(memo.inlinks, sources) ||
        !memo.outlinks.every((link, i) => link.path === outlinks[i].path) ||
        !this.fresh(memo, page.path)
      ) {
        const inlinks = Array.from(sources ?? [], (source) => source.path)
        const built = this.build(page, (resolve) =>
          serializePage(
            page,
            outlinks,
            inlinks.map((path) => Link.file(path)),
            resolve,
          ),
        )
        memo = { ...built, outlinks, inlinks }
        recordMemos.set(page, memo)
      }
      data = memo.value
      this.records.set(page, data)
    }
    return data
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
