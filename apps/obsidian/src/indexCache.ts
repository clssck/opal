import type { App } from 'obsidian'

export interface CacheRecord {
  path: string
  mtime: number
  ctime: number
  size: number
  data: unknown
}

export interface IndexCache {
  load(accept: (records: CacheRecord[]) => boolean): Promise<void>
  put(record: CacheRecord): void
  remove(path: string): void
  flush(): Promise<void>
}

const ID_KEY = 'opal-index-id'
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
  const timer = setTimeout(fail, STALL_MS)
  function fail() {
    abandoned = true
    clearTimeout(timer)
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
    clearTimeout(timer)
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
  name: Store,
  mode: IDBTransactionMode,
  issue: (store: IDBObjectStore) => void,
): Promise<boolean> {
  let tx: IDBTransaction
  try {
    tx = db.transaction(name, mode)
  } catch {
    return Promise.resolve(false)
  }
  const { promise, resolve } = Promise.withResolvers<boolean>()
  const timer = setTimeout(cancel, STALL_MS)
  function finish(ok: boolean) {
    clearTimeout(timer)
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
    issue(tx.objectStore(name))
  } catch {
    cancel()
  }
  return promise
}

class Table implements IndexCache {
  private stopped = false
  private readonly pending = new Map<string, CacheRecord | undefined>()
  private timer?: Parameters<typeof clearTimeout>[0]
  private writing?: Promise<void>

  constructor(
    private readonly database: () => Promise<IDBDatabase | undefined>,
    private readonly name: Store,
  ) {}

  async load(accept: (records: CacheRecord[]) => boolean) {
    if (this.writing || this.pending.size) await this.flush()
    if (this.stopped) return
    const db = await this.database()
    if (!db) return this.disable()
    let after: string | undefined
    while (!this.stopped) {
      let request!: IDBRequest<CacheRecord[]>
      const ok = await transact(db, this.name, 'readonly', (store) => {
        const range = after === undefined ? undefined : IDBKeyRange.lowerBound(after, true)
        request = store.getAll(range, BATCH)
      })
      if (!ok) return this.disable()
      if (this.stopped) return
      const records = request.result
      if (!records.length) return
      const last = records[records.length - 1]?.path
      if (!accept(records) || records.length < BATCH || typeof last !== 'string') return
      after = last
    }
  }

  put(record: CacheRecord) {
    this.queue(record.path, record)
  }

  remove(path: string) {
    this.queue(path, undefined)
  }

  private queue(path: string, record: CacheRecord | undefined) {
    if (this.stopped) return
    this.pending.set(path, record)
    // A stalled backend must not retain an entire scan. Fall back to the vault
    // rather than return stale rows after dropping only some of the mutations.
    if (this.pending.size > MAX_PENDING) return this.disable()
    if (this.writing) return
    if (this.pending.size >= BATCH) void this.flush()
    else this.timer ??= setTimeout(() => void this.flush(), WRITE_DELAY_MS)
  }

  private disable() {
    this.stopped = true
    this.pending.clear()
  }

  flush(): Promise<void> {
    if (this.writing) return this.writing
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.pending.size) return Promise.resolve()
    return (this.writing = this.drain())
  }

  private async drain() {
    const db = await this.database()
    if (!db) this.disable()
    while (db && this.pending.size) {
      const ok = await transact(db, this.name, 'readwrite', (store) => {
        let count = 0
        for (const [path, record] of this.pending) {
          if (record) store.put(record)
          else store.delete(path)
          this.pending.delete(path)
          if (++count === BATCH) break
        }
      })
      if (!ok) this.disable()
    }
    this.writing = undefined
  }

  close() {
    this.stopped = true
    return this.flush()
  }
}

export function createIndexCache(
  app: App,
): { pages: IndexCache; words: IndexCache; close(): void } | undefined {
  try {
    const factory = globalThis.indexedDB
    if (!factory || !globalThis.IDBKeyRange) return
    // Obsidian scopes this key to the vault on this device. Neither the ID nor
    // the parsed metadata belongs in synced plugin settings or in the vault.
    const saved: unknown = app.loadLocalStorage(ID_KEY)
    const id = typeof saved === 'string' && UUID.test(saved) ? saved : crypto.randomUUID()
    if (id !== saved) app.saveLocalStorage(ID_KEY, id)
    let closed = false
    // Indexes start after layout readiness. Don't spend the open deadline
    // waiting for Obsidian to finish booting (or open unused stores).
    let db: Promise<IDBDatabase | undefined> | undefined
    const database = () => {
      if (db) return db
      try {
        db = openDatabase(factory, `opal-index-${id}`, () => closed)
      } catch {
        db = Promise.resolve(undefined)
      }
      return db
    }
    const pages = new Table(database, 'pages')
    const words = new Table(database, 'words')
    return {
      pages,
      words,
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
