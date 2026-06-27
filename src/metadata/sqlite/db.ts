import type { Database, SAHPoolUtil, Sqlite3Static } from '@sqlite.org/sqlite-wasm'
import sqlite3InitModule from '@sqlite.org/sqlite-wasm'
// Embedded WASM bytes (see the inlineWasm plugin in vite.config.ts): SQLite is
// instantiated from these in-memory bytes, so the app NEVER fetches the .wasm at
// runtime. The shipped CSP sets `connect-src 'none'` (no network requests of any
// kind), which would block a runtime fetch; embedding keeps that guarantee.
import sqliteWasmBinary from '@sqlite.org/sqlite-wasm/sqlite3.wasm?inline-bytes'
import { SCHEMA_SQL } from './schema'

// Boots SQLite-wasm in a Worker and opens a vault's database on the OPFS SAHPool
// VFS. SAHPool is the only official VFS that needs no COOP/COEP headers (so
// cross-origin images/embeds keep working) and pages to OPFS, so RAM holds only
// SQLite's page cache regardless of vault size.
//
// Each vault gets its own VFS directory so independent vaults never contend for
// SAHPool's exclusive directory lock. Inside that directory the db filename is stable.

// The Emscripten init accepts a config object (print/printErr/wasmBinary) that
// the shipped .d.ts omits.
type InitConfig = {
  print?: (msg: string) => void
  printErr?: (msg: string) => void
  wasmBinary?: ArrayBuffer | Uint8Array
}
const init = sqlite3InitModule as unknown as (config?: InitConfig) => Promise<Sqlite3Static>

const VFS_NAME_PREFIX = 'opal_'
const VFS_DIR = '.opal-db'
const DB_FILE = '/index.sqlite3'
const POOL_CAPACITY = 12 // one db + its journal + temp files, with headroom

let sqlite3Promise: Promise<Sqlite3Static> | null = null
const poolPromises = new Map<string, Promise<SAHPoolUtil>>()

async function boot(vaultId: string): Promise<{ sqlite3: Sqlite3Static; pool: SAHPoolUtil }> {
  if (!sqlite3Promise) {
    sqlite3Promise = init({ wasmBinary: sqliteWasmBinary }).catch((err) => {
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
  configureConnection(db)
  return db
}

export async function openVaultDb(vaultId: string): Promise<OpenedDb> {
  const { sqlite3, pool } = await boot(vaultId)
  const db = reopenVaultDb(pool, vaultId)
  db.exec(SCHEMA_SQL)
  return { sqlite3, pool, db }
}
