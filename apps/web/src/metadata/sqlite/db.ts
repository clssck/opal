import type { Database, SAHPoolUtil, Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
// Embedded WASM bytes (see the inlineWasm plugin in vite.config.ts): SQLite is
// instantiated from these in-memory bytes, so no runtime connection is needed for
// the .wasm binary under the production `connect-src 'none'` CSP.
import sqliteWasmBinary from '@sqlite.org/sqlite-wasm/sqlite3.wasm?inline-bytes'

// Boots SQLite-wasm in a Worker and opens a vault's database on the OPFS SAHPool
// VFS. SAHPool is the only official VFS that needs no COOP/COEP headers (so
// cross-origin images/embeds keep working) and pages to OPFS, so RAM holds only
// SQLite's page cache regardless of vault size.
//
// Each vault gets its own VFS directory so independent vaults never contend for
// SAHPool's exclusive directory lock. Inside that directory the db filename is stable.

// SQLite 3.55 exposes Emscripten's instantiateWasm hook but no longer reads
// wasmBinary. Compile before entering the callback so errors reject boot().
async function initEmbeddedSqlite(): Promise<Sqlite3Static> {
  const module = await WebAssembly.compile(sqliteWasmBinary)
  type InitConfig = {
    instantiateWasm(
      imports: WebAssembly.Imports,
      receive: (instance: WebAssembly.Instance) => void,
    ): void
  }
  const init = sqlite3InitModule as (config: InitConfig) => Promise<Sqlite3Static>
  return init({
    instantiateWasm(imports, receive) {
      receive(new WebAssembly.Instance(module, imports))
    },
  })
}

const VFS_NAME_PREFIX = 'opal_'
const VFS_DIR = '.opal-db'
const DB_FILE = '/index.sqlite3'
const POOL_CAPACITY = 12 // one db + its journal + temp files, with headroom

let sqlite3Promise: Promise<Sqlite3Static> | null = null
const poolPromises = new Map<string, Promise<SAHPoolUtil>>()

async function boot(vaultId: string): Promise<{ sqlite3: Sqlite3Static; pool: SAHPoolUtil }> {
  if (!sqlite3Promise) {
    sqlite3Promise = initEmbeddedSqlite().catch((err) => {
      sqlite3Promise = null
      throw err
    })
  }
  const sqlite3 = await sqlite3Promise
  const poolKey = vaultId
  let poolPromise = poolPromises.get(poolKey)
  if (!poolPromise) {
    const safeVault = safeVaultPathPart(vaultId)
    poolPromise = sqlite3
      .installOpfsSAHPoolVfs({
        name: `${VFS_NAME_PREFIX}${safeVault}`,
        directory: `${VFS_DIR}/${safeVault}`,
        initialCapacity: POOL_CAPACITY,
      })
      .catch((err) => {
        poolPromises.delete(poolKey)
        throw err
      })
    poolPromises.set(poolKey, poolPromise)
  }
  const pool = await poolPromise
  if (pool.isPaused()) await pool.unpauseVfs()
  return { sqlite3, pool }
}

// OPFS-sahpool directories must be path-safe; keep the same sanitizer that was
// used for per-vault filenames before directories became per-vault.
function safeVaultPathPart(vaultId: string): string {
  return vaultId.replace(/[^a-zA-Z0-9_-]/g, '_') || 'vault'
}

function configureConnection(db: Database): void {
  // Derived cache: NORMAL sync is durable enough (we can always rebuild from the
  // vault) and faster. 32 MB page cache for comfortable large-vault queries.
  db.exec('PRAGMA synchronous=NORMAL')
  db.exec('PRAGMA cache_size=-32768')
  db.exec('PRAGMA foreign_keys=ON')
}

export interface OpenedDb {
  sqlite3: Sqlite3Static
  pool: SAHPoolUtil
  db: Database
}

export function reopenVaultDb(pool: SAHPoolUtil, _vaultId: string): Database {
  const db = new pool.OpfsSAHPoolDb(DB_FILE)
  try {
    configureConnection(db)
  } catch (err) {
    closeDb(db)
    throw err
  }
  return db
}

const SQLITE_CORRUPT = 11
const SQLITE_NOTADB = 26

/** True for SQLite's "damaged or not a database" results, including wrapped causes. */
export function isCorruptDbError(err: unknown): boolean {
  for (let current = err; current instanceof Error; current = current.cause) {
    const code = (current as Error & { resultCode?: unknown }).resultCode
    if (typeof code === 'number' && [SQLITE_CORRUPT, SQLITE_NOTADB].includes(code & 0xff)) {
      return true
    }
  }
  return false
}

/** Drops one vault's database files so the next open starts empty. Close its db first. */
export async function discardVaultDbFiles(vaultId: string): Promise<void> {
  const pool = await poolPromises.get(vaultId)
  if (!pool) return
  if (pool.isPaused()) await pool.unpauseVfs()
  for (const suffix of ['', '-journal', '-wal']) pool.unlink(`${DB_FILE}${suffix}`)
}

export async function openVaultDb(vaultId: string): Promise<OpenedDb> {
  const { sqlite3, pool } = await boot(vaultId)
  const db = reopenVaultDb(pool, vaultId)
  return { sqlite3, pool, db }
}

export function closeOpenedDb(opened: OpenedDb): void {
  closeDb(opened.db)
}

export async function purgeAllVaultDbs(opened?: OpenedDb | null): Promise<void> {
  if (opened) closeDb(opened.db)

  const poolResults = await Promise.allSettled([
    ...poolPromises.values(),
    ...(opened ? [Promise.resolve(opened.pool)] : []),
  ])
  const pools = new Set<SAHPoolUtil>()
  for (const result of poolResults) {
    if (result.status === 'fulfilled') pools.add(result.value)
  }

  await Promise.allSettled([...pools].map(removePoolVfs))
  poolPromises.clear()
  await removeOpfsEntry(VFS_DIR)
}

function closeDb(db: Database): void {
  try {
    if (db.isOpen()) db.close()
  } catch {
    // Best effort: a failed close will surface as an OPFS removal failure below.
  }
}

async function removePoolVfs(pool: SAHPoolUtil): Promise<void> {
  if (pool.isPaused()) await pool.unpauseVfs()
  await pool.removeVfs()
}

async function removeOpfsEntry(name: string): Promise<void> {
  const root = await navigator.storage.getDirectory()
  try {
    await root.removeEntry(name, { recursive: true })
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotFoundError')) throw err
  }
}
