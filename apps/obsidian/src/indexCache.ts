import type { App, TAbstractFile, Vault, Workspace } from 'obsidian'

export interface CacheRecord {
  path: string
  mtime: number
  ctime: number
  size: number
  data: unknown
}

export interface IndexCache {
  /** A fast producer must give pending database commits a turn. */
  readonly backpressure?: Promise<void>
  load(accept: (records: CacheRecord[]) => boolean): Promise<void>
  put(record: CacheRecord): void
  /** A trailing slash removes the entire folder, never its siblings. */
  remove(path: string): void
  flush(): Promise<void>
}

// Watch for the lifetime of the plugin, even when one or both consumers are
// disabled. A same-size edit need not advance the filesystem timestamp.
export function watchIndexCache(
  vault: Vault,
  caches: readonly IndexCache[],
  workspace: Pick<Workspace, 'onLayoutReady'>,
) {
  // Obsidian replays create for existing files during startup. Real edits,
  // deletions and both sides of renames are authoritative even before layout.
  let ready = false
  workspace.onLayoutReady(() => {
    ready = true
  })
  const invalidate = (entry: TAbstractFile, oldPath?: string) => {
    const folder = !('extension' in entry)
    for (const cache of caches) {
      if (oldPath && oldPath !== entry.path) cache.remove(folder ? `${oldPath}/` : oldPath)
      if (folder || /\.md$/i.test(entry.path)) cache.remove(folder ? `${entry.path}/` : entry.path)
    }
  }
  const refs = [
    vault.on('create', (file) => {
      if (ready) invalidate(file)
    }),
    vault.on('delete', (file) => invalidate(file)),
    vault.on('modify', (file) => invalidate(file)),
    vault.on('rename', invalidate),
  ]
  return () => {
    for (const ref of refs) vault.offref(ref)
  }
}

const ID_KEY = 'opal-index-id'
const RESET_KEY = 'opal-index-reset'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
// Bump for incompatible changes to either parsed representation. The vault is authoritative.
const VERSION = 1
const STORES = ['pages', 'words'] as const
type Store = (typeof STORES)[number]
const BATCH = 256
const MAX_PENDING = 4096
const WRITE_DELAY_MS = 50
// Large vaults can keep the renderer busy for several seconds during startup.
// A blocked open still fails immediately via onblocked.
const STALL_MS = 5000

function openDatabase(factory: IDBFactory, name: string, closed: () => boolean) {
  const { promise, resolve } = Promise.withResolvers<IDBDatabase | undefined>()
  const request = factory.open(name, VERSION)
  let abandoned = false
  const timer = window.setTimeout(fail, STALL_MS)
  function fail() {
    abandoned = true
    window.clearTimeout(timer)
    resolve(undefined)
  }
  request.onerror = request.onblocked = fail
  request.onupgradeneeded = () => {
    // IndexedDB cannot cancel an open. Never rebuild a late, abandoned database.
    if (abandoned || closed()) {
      request.transaction?.abort()
      fail()
      return
    }
    const db = request.result
    try {
      for (const store of STORES) {
        if (db.objectStoreNames.contains(store)) db.deleteObjectStore(store)
        db.createObjectStore(store, { keyPath: 'path' })
      }
    } catch {
      request.transaction?.abort()
      fail()
    }
  }
  request.onsuccess = () => {
    window.clearTimeout(timer)
    const db = request.result
    if (abandoned) {
      db.close()
      return
    }
    db.onversionchange = () => db.close()
    resolve(db)
  }
  return promise
}

// Wait for commit, not just request success: quota errors can abort the whole batch.
function transact(
  db: IDBDatabase,
  name: Store | Store[],
  mode: IDBTransactionMode,
  issue: (tx: IDBTransaction) => void,
): Promise<boolean> {
  let tx: IDBTransaction
  try {
    tx = db.transaction(name, mode)
  } catch {
    return Promise.resolve(false)
  }
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const timer = window.setTimeout(cancel, STALL_MS)
  function finish(ok: boolean) {
    window.clearTimeout(timer)
    resolve(ok)
  }
  function cancel() {
    finish(false)
    try {
      tx.abort()
    } catch {
      // A commit may already be in progress when the deadline fires.
    }
  }
  tx.onabort = () => finish(false)
  tx.oncomplete = () => finish(true)
  try {
    issue(tx)
  } catch {
    cancel()
  }
  return promise
}

function clearStores(db: IDBDatabase) {
  return transact(db, [...STORES], 'readwrite', (tx) => {
    for (const name of STORES) tx.objectStore(name).clear()
  })
}

function isCacheRecord(value: unknown): value is CacheRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'mtime' in value &&
    typeof value.mtime === 'number' &&
    'ctime' in value &&
    typeof value.ctime === 'number' &&
    'size' in value &&
    typeof value.size === 'number' &&
    'data' in value
  )
}

class Table implements IndexCache {
  private stopped = false
  private readonly pending = new Map<string, CacheRecord | undefined>()
  private timer?: number
  private writing?: Promise<void>
  private capacity?: PromiseWithResolvers<void>

  constructor(
    private readonly database: () => Promise<IDBDatabase | undefined>,
    private readonly name: Store,
    private readonly lostWrites: () => void,
  ) {}

  async load(accept: (records: CacheRecord[]) => boolean) {
    if (this.writing || this.pending.size) await this.flush()
    if (this.stopped) return
    const db = await this.database()
    if (!db) return this.disable()
    let after: string | undefined
    while (!this.stopped) {
      let request!: { readonly result: unknown[] }
      const ok = await transact(db, this.name, 'readonly', (tx) => {
        const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true)
        request = tx.objectStore(this.name).getAll(range, BATCH)
      })
      if (!ok) return this.disable()
      if (this.stopped) return
      const rows = request.result
      if (!rows.length) return
      const last = rows[rows.length - 1]
      const records = rows.every(isCacheRecord) ? rows : rows.filter(isCacheRecord)
      if (!accept(records) || rows.length < BATCH) return
      if (!last || typeof last !== 'object' || !('path' in last) || typeof last.path !== 'string')
        return
      after = last.path
      const writing = this.backpressure
      if (writing) await writing
    }
  }

  get backpressure() {
    // One committed batch makes room to resume parsing. Waiting for the
    // entire queue to drain serializes disk reads behind every pending write.
    if (this.pending.size < MAX_PENDING / 2) return
    this.capacity ??= Promise.withResolvers<void>()
    return this.capacity.promise
  }

  put(record: CacheRecord) {
    this.queue(record.path, record)
  }

  remove(path: string) {
    if (path.endsWith('/')) {
      for (const key of this.pending.keys()) if (key.startsWith(path)) this.pending.delete(key)
    }
    this.queue(path, undefined)
  }

  private queue(path: string, record: CacheRecord | undefined) {
    if (this.stopped) {
      if (!record) this.lostWrites()
      return
    }
    this.pending.set(path, record)
    // A stalled backend must not retain an entire scan. Fall back to the vault
    // rather than return stale rows after dropping only some of the mutations.
    if (this.pending.size > MAX_PENDING) return this.disable()
    if (this.writing) return
    if (this.pending.size >= BATCH) void this.flush()
    else this.timer ??= window.setTimeout(() => void this.flush(), WRITE_DELAY_MS)
  }

  private disable(writeFailed = false) {
    if (writeFailed || this.pending.size) this.lostWrites()
    this.stopped = true
    this.pending.clear()
    this.capacity?.resolve()
    this.capacity = undefined
  }

  flush(): Promise<void> {
    if (this.writing) return this.writing
    window.clearTimeout(this.timer)
    this.timer = undefined
    if (!this.pending.size) return Promise.resolve()
    return (this.writing = this.drain())
  }

  private async drain() {
    const db = await this.database()
    if (!db) this.disable()
    while (db && this.pending.size) {
      const ok = await transact(db, this.name, 'readwrite', (tx) => {
        const store = tx.objectStore(this.name)
        let count = 0
        for (const [path, record] of this.pending) {
          if (record) store.put(record)
          else if (path.endsWith('/')) {
            // '0' immediately follows '/' in IndexedDB string key order.
            store.delete(IDBKeyRange.bound(path, path.slice(0, -1) + '0', false, true))
          } else store.delete(path)
          this.pending.delete(path)
          if (++count === BATCH) break
        }
      })
      if (!ok) this.disable(true)
      else {
        this.capacity?.resolve()
        this.capacity = undefined
      }
    }
    this.writing = undefined
  }

  discard() {
    window.clearTimeout(this.timer)
    this.pending.clear()
    this.disable()
  }

  close() {
    this.stopped = true
    return this.flush()
  }
}

export function createIndexCache(
  app: App,
):
  | { pages: IndexCache; words: IndexCache; clear: () => Promise<boolean>; close(): void }
  | undefined {
  try {
    // Obsidian scopes this key to the vault on this device. Neither the ID nor
    // the parsed metadata belongs in synced plugin settings or in the vault.
    const saved: unknown = app.loadLocalStorage(ID_KEY)
    const id = typeof saved === 'string' && UUID.test(saved) ? saved : crypto.randomUUID()
    if (id !== saved) app.saveLocalStorage(ID_KEY, id)
    let closed = false
    let lost = false
    const lostWrites = () => {
      if (lost) return
      lost = true
      try {
        app.saveLocalStorage(RESET_KEY, id)
      } catch {
        // If both storage APIs are unavailable only the live scan can run.
      }
    }
    // Indexes start after layout readiness. Don't spend the open deadline
    // waiting for Obsidian to finish booting (or open unused stores).
    let db: Promise<IDBDatabase | undefined> | undefined
    const database = () => {
      if (db) return db
      try {
        // Keep listening even without IndexedDB. A missed invalidation must
        // mark the old cache dirty, just like an aborted write, but an outage
        // with no edits does not require rebuilding the entire vault.
        const factory = window.indexedDB
        if (!factory || !window.IDBKeyRange) return (db = Promise.resolve(undefined))
        const reset = app.loadLocalStorage(RESET_KEY) === id
        db = openDatabase(factory, `opal-index-${id}`, () => closed).then(async (connection) => {
          if (!connection || !reset) return connection
          // An aborted transaction may have dropped a deletion. Clear both
          // derived stores before trusting any of their old stamps again.
          if (!(await clearStores(connection))) {
            connection.close()
            return undefined
          }
          try {
            if (!lost) app.saveLocalStorage(RESET_KEY, null)
          } catch {
            // Safe to repeat the rebuild next time.
          }
          return connection
        })
      } catch {
        db = Promise.resolve(undefined)
      }
      return db
    }
    const pages = new Table(database, 'pages', lostWrites)
    const words = new Table(database, 'words', lostWrites)
    return {
      pages,
      words,
      async clear() {
        if (closed) return false
        const connection = await database()
        if (!connection || closed) return false
        // Drop queued writes first. IndexedDB orders the clear after any batch
        // already in flight; live results must not repopulate it before reload.
        pages.discard()
        words.discard()
        const cleared = await clearStores(connection)
        if (!cleared) lostWrites()
        return cleared
      },
      close() {
        if (closed) return
        closed = true
        void Promise.all([pages.close(), words.close(), db]).then(([, , connection]) => {
          connection?.close()
        })
      },
    }
  } catch {
    // Older hosts, disabled storage and private profiles still index from disk.
    return undefined
  }
}
