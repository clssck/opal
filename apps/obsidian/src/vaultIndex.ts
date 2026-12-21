import type { EventRef, TAbstractFile, TFile, Vault } from 'obsidian'

function isFile(entry: TAbstractFile): entry is TFile {
  return 'extension' in entry
}

// A read can fail while another process still holds the file or sync is replacing
// it. Retry a few times with growing delays, then wait for the next vault event.
const READ_RETRIES = 3
const READ_RETRY_MS = 100

/** TFile follows moves. Keep one derived value per file, not per path. */
export abstract class VaultIndex<T> {
  private readonly entries = new Map<TFile, T>()
  // A rename can reuse the cached value, but must never override a queued edit.
  private readonly pending = new Map<TFile, boolean | string>()
  private refs: EventRef[] = []
  // undefined when idle, null while a slice is running.
  private timer?: ReturnType<typeof setTimeout> | null
  private generation = 0
  private rescan = false
  private files?: ArrayIterator<TFile>
  private indexed?: MapIterator<TFile>
  private dirty = false
  // Entry count at which a partial scan may next publish; live changes reset it.
  private nextPreview = 0
  private extraDirty = false
  private extras = new Set<TFile>()
  private readonly failedReads = new Map<
    TFile,
    { attempts: number; timer: ReturnType<typeof setTimeout> }
  >()

  constructor(
    private readonly vault: Vault,
    private readonly batchMs = 0,
  ) {}

  protected abstract parse(file: TFile, text: string, previous?: T): T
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
    this.rescan = true
    this.dirty = true // Publish even an empty initial index.
    this.scheduleUpdate(0)
  }

  stop(): void {
    for (const ref of this.refs) this.vault.offref(ref)
    this.refs = []
    clearTimeout(this.timer ?? undefined)
    this.timer = undefined
    this.generation++
    this.rescan = false
    this.dirty = false
    this.files = undefined
    this.indexed = undefined
    this.pending.clear()
    for (const { timer } of this.failedReads.values()) clearTimeout(timer)
    this.failedReads.clear()
    this.entries.clear()
    this.extraDirty = false
    this.extras.clear()
  }

  private cancelRetry(file: TFile) {
    const retry = this.failedReads.get(file)
    if (!retry) return
    clearTimeout(retry.timer)
    this.failedReads.delete(file)
  }

  private retryRead(file: TFile, generation: number) {
    const attempts = (this.failedReads.get(file)?.attempts ?? 0) + 1
    this.cancelRetry(file)
    if (attempts > READ_RETRIES) return
    const timer = setTimeout(() => {
      // A queued rename only moves cached metadata. Upgrade it to a read,
      // but never replace a newer editor buffer or an already queued read.
      const pending = this.pending.get(file)
      if (generation !== this.generation || (pending !== undefined && pending !== false)) return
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
    this.cancelRetry(file)
    this.pending.set(file, text)
    this.scheduleUpdate()
  }

  protected refreshExtras(): void {
    this.extraDirty = true
    this.schedule(this.batchMs)
  }

  private enqueue(entry: TAbstractFile, reload: boolean, oldPath?: string) {
    if (isFile(entry)) {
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
      this.rescan = true
      this.extraDirty = true
    }
    this.scheduleUpdate()
  }

  private include(file: TFile): boolean {
    return file.extension.toLowerCase() === 'md' || this.extras.has(file)
  }

  // Live changes and recovered reads must not wait for scan progress.
  private scheduleUpdate(delay = this.batchMs) {
    this.nextPreview = 0
    this.schedule(delay)
  }

  private schedule(delay = 0) {
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.drain(this.generation)
    }, delay)
  }

  private async drain(generation: number) {
    if (this.rescan) {
      this.rescan = false
      this.files = this.vault.getMarkdownFiles().values()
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

    // Prioritize live edits over the background scan. Even cached reads can
    // resolve as microtasks, so yield to the editor between short slices.
    const deadline = performance.now() + 4
    do {
      const change = this.pending.size ? this.pending.entries().next().value : undefined
      let file = change?.[0] ?? this.files?.next().value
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
        this.cancelRetry(file)
        if (previous !== undefined) {
          this.entries.delete(file)
          this.remove?.(previous)
          this.dirty = true
        }
        continue
      }

      let text: string | undefined
      let unreadable = false
      if (typeof change?.[1] === 'string') {
        text = change[1]
      } else if (change?.[1] || previous === undefined) {
        // Keep the last good revision while the read is retried.
        text = await this.vault.cachedRead(file).catch(() => undefined)
        unreadable = text === undefined
        if (generation !== this.generation) return
        if (file.path !== path && typeof this.pending.get(file) !== 'string')
          this.pending.set(file, true)
        const pending = this.pending.get(file)
        if ((pending !== undefined && pending !== false) || this.vault.getFileByPath(path) !== file)
          continue
      }
      let next = previous
      if (text !== undefined) {
        this.cancelRetry(file)
        next = this.parse(file, text, previous)
      } else {
        if (unreadable) this.retryRead(file, generation)
        if (previous !== undefined && this.move) next = this.move(previous, file)
      }
      if (next !== undefined && next !== previous) {
        this.entries.set(file, next)
        this.dirty = true
      }
    } while (performance.now() < deadline)

    this.timer = undefined
    if (this.rescan || this.files || this.indexed || this.pending.size || this.extraDirty) {
      this.schedule()
    }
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
