import type { EventRef, TAbstractFile, TFile, Vault } from 'obsidian'
import type { CacheRecord, IndexCache } from './indexCache'

function isFile(entry: TAbstractFile): entry is TFile {
  return 'extension' in entry
}

// A read can fail while another process still holds the file or sync is replacing
// it. Retry a few times with growing delays, then wait for the next vault event.
const READ_RETRIES = 3
const READ_RETRY_MS = 100
// Reads queued ahead of the one being indexed. Processing order is unchanged;
// only the disk latency overlaps. At most this many texts wait beside the one
// being indexed.
const READ_AHEAD = 8
// Bound work even on rescans that skip thousands of unchanged files.
const LOOKAHEAD_LIMIT = READ_AHEAD * 8

// Word completion and Dataview walk the same vault at startup, at slightly
// different rates. Hand the other scan the disk read, not an editor buffer or
// a parsed entry. Bound the backlog if one feature stalls on a slow file.
type Stamp = Omit<CacheRecord, 'data'>
type DiskRead = Stamp & { text: Promise<string | undefined> }
type ReadWindow = Map<TFile, DiskRead>
const coldScans = new WeakMap<Vault, Set<ReadWindow>>()
const MAX_SHARED_FILES = 4096
const MAX_SHARED_BYTES_PER_FILE = 4096

/** TFile follows moves. Keep one derived value per file, not per path. */
export abstract class VaultIndex<T> {
  private readonly entries = new Map<TFile, T>()
  // Consume hits in vault order, not database key order: spelling preferences
  // and stable sort ties depend on the order in which notes were indexed.
  private restored?: Map<TFile, CacheRecord>
  private invalidFolders?: Set<string>
  private readonly incoming: ReadWindow = new Map()
  private scans?: Set<ReadWindow>
  // A rename can reuse the cached value, but must never override a queued edit.
  private readonly pending = new Map<TFile, boolean | string>()
  private refs: EventRef[] = []
  // undefined when idle, null while a slice is running.
  private timer?: number | null
  private generation = 0
  private rescan = false
  private files?: TFile[]
  private filePos = 0
  // Scan cursor for read-ahead; never moves backwards within one scan.
  private aheadPos = 0
  private speculativeReads = 0
  // Reads started early. A live event for the file discards its entry, so a
  // consumed read is never older than the last event that touched the file.
  private readonly prefetched: ReadWindow = new Map()
  private indexed?: MapIterator<TFile>
  private dirty = false
  // Entry count at which a partial scan may next publish; live changes reset it.
  private nextPreview = 0
  private extraDirty = false
  private extras = new Set<TFile>()
  private readonly failedReads = new Map<TFile, { attempts: number; timer: number }>()

  constructor(
    private readonly vault: Vault,
    private readonly batchMs = 0,
    private readonly cache?: IndexCache,
  ) {}

  protected abstract parse(
    file: TFile,
    text: string,
    previous?: T,
    save?: (data: unknown) => void,
  ): T
  protected abstract restore(file: TFile, data: unknown): T | undefined
  protected move?(entry: T, file: TFile): T
  protected extraFiles?(vault: Vault): Set<TFile>
  protected tracksExtra?(path: string): boolean
  protected remove?(entry: T): void
  protected publish?(entries: IterableIterator<T>): void

  start(): void {
    if (this.refs.length) return
    this.refs = [
      this.vault.on('create', this.changed),
      this.vault.on('modify', this.changed),
      this.vault.on('delete', this.changed),
      this.vault.on('rename', (entry, oldPath) => this.enqueue(entry, false, oldPath)),
    ]
    this.scans = coldScans.get(this.vault)
    if (!this.scans) coldScans.set(this.vault, (this.scans = new Set()))
    this.scans.add(this.incoming)
    this.rescan = true
    this.dirty = true // Publish even an empty initial index.
    if (this.cache) {
      this.timer = null
      void this.loadCache(this.cache, this.generation)
    } else this.scheduleUpdate(0)
  }

  private async loadCache(cache: IndexCache, generation: number) {
    const restored = new Map<TFile, CacheRecord>()
    this.restored = restored
    await cache.load((records) => {
      if (generation !== this.generation) return false
      for (const record of records) {
        if (typeof record?.path !== 'string') continue
        const file = this.vault.getFileByPath(record.path)
        if (!file || file.extension.toLowerCase() !== 'md' || !this.matches(file, record)) {
          cache.remove(record.path)
          continue
        }
        if (!this.pending.has(file)) restored.set(file, record)
      }
      return true
    })
    if (generation !== this.generation) return
    this.timer = undefined
    this.scheduleUpdate(0)
  }

  private matches(file: TFile, record: Stamp) {
    const stat = file.stat
    return (
      stat &&
      file.path === record.path &&
      stat.mtime === record.mtime &&
      stat.ctime === record.ctime &&
      stat.size === record.size
    )
  }

  stop(): void {
    for (const ref of this.refs) this.vault.offref(ref)
    this.refs = []
    window.clearTimeout(this.timer ?? undefined)
    this.timer = undefined
    this.generation++
    this.finishColdScan()
    this.rescan = false
    this.dirty = false
    this.files = undefined
    this.indexed = undefined
    this.pending.clear()
    this.prefetched.clear()
    for (const { timer } of this.failedReads.values()) window.clearTimeout(timer)
    this.failedReads.clear()
    this.entries.clear()
    this.extraDirty = false
    this.extras.clear()
  }

  private finishColdScan() {
    this.restored = undefined
    this.invalidFolders = undefined
    this.scans?.delete(this.incoming)
    this.scans = undefined
    this.incoming.clear()
  }

  private readFile(file: TFile): DiskRead {
    const shared = this.incoming.get(file)
    if (shared) {
      this.incoming.delete(file)
      if (shared.path === file.path && (!file.stat || this.matches(file, shared))) return shared
    }
    // TFile and its stat can both mutate before a read (including a prefetch)
    // resolves. Carry the original revision across both scans.
    const read = {
      path: file.path,
      mtime: file.stat?.mtime,
      ctime: file.stat?.ctime,
      size: file.stat?.size,
      text: this.vault.cachedRead(file).catch(() => undefined),
    }
    if (this.scans && this.scans.size > 1 && (read.size ?? 0) <= MAX_SHARED_BYTES_PER_FILE) {
      for (const other of this.scans) {
        if (other !== this.incoming && other.size < MAX_SHARED_FILES) other.set(file, read)
      }
    }
    return read
  }

  private cancelRetry(file: TFile) {
    const retry = this.failedReads.get(file)
    if (!retry) return
    window.clearTimeout(retry.timer)
    this.failedReads.delete(file)
  }

  private retryRead(file: TFile, generation: number) {
    const attempts = (this.failedReads.get(file)?.attempts ?? 0) + 1
    this.cancelRetry(file)
    if (attempts > READ_RETRIES) return
    const timer = window.setTimeout(() => {
      // A queued rename only moves cached metadata. Upgrade it to a read,
      // but never replace a newer editor buffer or an already queued read.
      const pending = this.pending.get(file)
      if (generation !== this.generation || (pending !== undefined && pending !== false)) return
      this.prefetched.delete(file)
      this.pending.set(file, true)
      this.scheduleUpdate(0)
    }, READ_RETRY_MS * attempts)
    this.failedReads.set(file, { attempts, timer })
  }

  private changed = (entry: TAbstractFile) => this.enqueue(entry, true)

  // Keep the task edit visible before Obsidian flushes the source buffer.
  // Queuing the text also supersedes any disk read already in flight.
  protected enqueueText(file: TFile, text: string) {
    if (!this.refs.length) return
    this.incoming.delete(file)
    this.cancelRetry(file)
    this.prefetched.delete(file)
    this.restored?.delete(file)
    this.pending.set(file, text)
    this.scheduleUpdate()
  }

  protected refreshExtras(): void {
    this.extraDirty = true
    this.schedule(this.batchMs)
  }

  private enqueue(entry: TAbstractFile, reload: boolean, oldPath?: string) {
    if (isFile(entry)) {
      this.prefetched.delete(entry)
      this.restored?.delete(entry)
      this.incoming.delete(entry)
      if (this.tracksExtra?.(entry.path) || (oldPath && this.tracksExtra?.(oldPath))) {
        this.extraDirty = true
      }
      if (
        entry.extension.toLowerCase() === 'md' ||
        this.extras.has(entry) ||
        this.entries.has(entry)
      ) {
        const extensionChanged =
          oldPath !== undefined &&
          /\.md$/i.test(oldPath) !== (entry.extension.toLowerCase() === 'md')
        if (reload || extensionChanged || !this.pending.has(entry)) {
          this.pending.set(entry, reload || extensionChanged)
        }
      } else if (!this.extraDirty) {
        return
      }
    } else {
      // A folder event need not include events for its descendants.
      // A load already in flight can still deliver rows from before deletion.
      if (this.restored) {
        this.invalidFolders ??= new Set()
        this.invalidFolders.add(entry.path)
        if (oldPath) this.invalidFolders.add(oldPath)
      }
      this.incoming.clear()
      this.rescan = true
      this.extraDirty = true
    }
    this.scheduleUpdate()
  }

  private changedFolder(path: string) {
    if (!this.invalidFolders) return false
    for (let i = path.indexOf('/'); i >= 0; i = path.indexOf('/', i + 1)) {
      if (this.invalidFolders.has(path.slice(0, i))) return true
    }
    return false
  }

  private include(file: TFile): boolean {
    return file.extension.toLowerCase() === 'md' || this.extras.has(file)
  }

  private startRead(file: TFile) {
    // Invalidating a pending result doesn't cancel Obsidian's disk read.
    this.speculativeReads++
    const read = this.readFile(file)
    this.prefetched.set(file, read)
    void read.text.then(() => {
      this.speculativeReads--
    })
  }

  // The read is reused only if no event and no move touched the file since it began.
  private takeRead(file: TFile, path: string): DiskRead {
    const ahead = this.prefetched.get(file)
    this.prefetched.delete(file)
    return ahead?.path === path ? ahead : this.readFile(file)
  }

  // Start the reads the loop below is about to need, up to the window size.
  // Live changes first; the cold scan only fills in when nothing is queued.
  private readAhead() {
    let room = READ_AHEAD - Math.max(this.prefetched.size, this.speculativeReads)
    if (!room) return
    let inspected = 0
    for (const [file, change] of this.pending) {
      if (room <= 0 || ++inspected > LOOKAHEAD_LIMIT) return
      if (
        change === true &&
        !this.prefetched.has(file) &&
        this.include(file) &&
        this.vault.getFileByPath(file.path) === file
      ) {
        this.startRead(file)
        room--
      }
    }
    const files = this.files
    if (!files || this.pending.size) return
    if (this.aheadPos < this.filePos) this.aheadPos = this.filePos
    while (room > 0 && this.aheadPos < files.length && inspected++ < LOOKAHEAD_LIMIT) {
      const file = files[this.aheadPos++]
      if (
        !this.entries.has(file) &&
        !this.restored?.has(file) &&
        !this.prefetched.has(file) &&
        this.include(file) &&
        this.vault.getFileByPath(file.path) === file
      ) {
        this.startRead(file)
        room--
      }
    }
  }

  // Live changes and recovered reads must not wait for scan progress.
  private scheduleUpdate(delay = this.batchMs) {
    this.nextPreview = 0
    this.schedule(delay)
  }

  private schedule(delay = 0) {
    if (this.timer !== undefined) return
    // Nested zero-delay timers are clamped in Chromium. A scheduler turn
    // still yields to input without paying that delay between scan slices.
    const host: Window & { scheduler?: { yield(): Promise<void> } } = window
    if (!delay && typeof host.scheduler?.yield === 'function') {
      const generation = this.generation
      this.timer = null
      void host.scheduler.yield().then(() => {
        if (generation === this.generation) return this.drain(generation)
      })
      return
    }
    this.timer = window.setTimeout(() => {
      this.timer = null
      void this.drain(this.generation)
    }, delay)
  }

  private async drain(generation: number) {
    if (this.rescan) {
      this.rescan = false
      this.files = this.vault.getMarkdownFiles()
      this.filePos = 0
      this.aheadPos = 0
      this.indexed = this.entries.size ? this.entries.keys() : undefined
    }

    if (this.extraDirty && this.extraFiles) {
      this.extraDirty = false
      const next = this.extraFiles(this.vault)
      for (const file of this.extras) {
        if (!next.has(file) && !this.pending.has(file)) this.pending.set(file, false)
      }
      for (const file of next) {
        if (!this.extras.has(file)) this.pending.set(file, true)
      }
      this.extras = next
    } else {
      this.extraDirty = false
    }

    // Reads for notes removed by a folder event have no file event to discard them.
    for (const [file, ahead] of this.prefetched) {
      if (!this.include(file) || this.vault.getFileByPath(ahead.path) !== file) {
        this.prefetched.delete(file)
      }
    }

    // Prioritize live edits over the background scan. Even cached reads can
    // resolve as microtasks, so yield to the editor between short slices.
    const deadline = performance.now() + 4
    do {
      const change = this.pending.size ? this.pending.entries().next().value : undefined
      let file = change?.[0] ?? this.files?.[this.filePos]
      if (!change && file) this.filePos++
      if (!file) {
        this.files = undefined
        // Check for removed descendants in the same short slices as the scan.
        file = this.indexed?.next().value
        if (!file) {
          this.indexed = undefined
          break
        }
        if (this.include(file) && this.vault.getFileByPath(file.path) === file) continue
      }
      if (change) this.pending.delete(file)
      const path = file.path
      const previous = this.entries.get(file)
      if (!this.include(file) || this.vault.getFileByPath(path) !== file) {
        this.prefetched.delete(file)
        this.cancelRetry(file)
        if (previous !== undefined) {
          this.entries.delete(file)
          this.remove?.(previous)
          this.dirty = true
        }
        continue
      }

      const cached = this.restored?.get(file)
      if (cached) {
        this.restored!.delete(file)
        if (
          !change &&
          previous === undefined &&
          !this.changedFolder(path) &&
          this.matches(file, cached)
        ) {
          const value = this.restore(file, cached.data)
          if (value !== undefined) {
            this.entries.set(file, value)
            this.dirty = true
            continue
          }
          this.cache!.remove(path)
        }
      }

      let text: string | undefined
      let unreadable = false
      if (typeof change?.[1] === 'string') {
        text = change[1]
      } else if (change?.[1] || previous === undefined) {
        // Keep the last good revision while the read is retried.
        const read = this.takeRead(file, path)
        this.readAhead()
        text = await read.text
        unreadable = text === undefined
        if (generation !== this.generation) return
        if (
          (file.path !== path || (file.stat && !this.matches(file, read))) &&
          typeof this.pending.get(file) !== 'string'
        )
          this.pending.set(file, true)
        const pending = this.pending.get(file)
        if ((pending !== undefined && pending !== false) || this.vault.getFileByPath(path) !== file)
          continue
      }
      let next = previous
      if (text !== undefined) {
        this.cancelRetry(file)
        // Never persist an editor buffer under the on-disk revision's stamp.
        const cache = this.cache
        const save =
          cache &&
          typeof change?.[1] !== 'string' &&
          file.stat &&
          file.extension.toLowerCase() === 'md'
            ? (data: unknown) => {
                const { ctime, mtime, size } = file.stat
                cache.put({ path, ctime, mtime, size, data })
              }
            : undefined
        next = this.parse(file, text, previous, save)
      } else {
        if (unreadable) this.retryRead(file, generation)
        if (previous !== undefined && this.move) next = this.move(previous, file)
      }
      if (next !== undefined && next !== previous) {
        this.entries.set(file, next)
        this.dirty = true
      }
      // Already-cached Obsidian reads can resolve as a stream of microtasks
      // faster than IndexedDB can commit. Bound the queue without dropping
      // the tail of a large scan or disabling subsequent incremental writes.
      const writing = this.cache?.backpressure
      if (writing) {
        await writing
        if (generation !== this.generation) return
      }
    } while (performance.now() < deadline)

    this.timer = undefined
    if (this.rescan || this.files || this.indexed || this.pending.size || this.extraDirty) {
      this.schedule()
    } else if (this.scans) this.finishColdScan()
    if (!this.dirty || this.rescan || this.extraDirty || this.pending.size) return
    // Every preview reruns queries and the planner over the whole snapshot.
    // Grow previews geometrically to bound total pages visited across slices,
    // but always flush the final snapshot even below the next threshold.
    if ((this.files || this.indexed) && this.entries.size < this.nextPreview) return
    this.nextPreview = this.entries.size * 1.5
    this.dirty = false
    this.publish?.(this.entries.values())
  }
}
