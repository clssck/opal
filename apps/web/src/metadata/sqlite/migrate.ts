import type { Database } from '@sqlite.org/sqlite-wasm'
import { SCHEMA_SQL, SCHEMA_VERSION } from './schema'

// Touch every table a query depends on, so damage that SQLite only reports when a
// page is read surfaces while the cache can still be discarded and rebuilt.
const PROBED_TABLES = ['notes', 'links', 'tags', 'tasks', 'notes_fts_docsize']

export function assertCacheReadable(db: Database): void {
  for (const table of PROBED_TABLES) db.selectValue(`SELECT count(*) FROM ${table}`)
}

export function ensureSchemaVersion(db: Database): void {
  let version = ''
  try {
    const raw = db.selectValue("SELECT value FROM meta_kv WHERE key = 'schema_version'")
    if (raw !== undefined && raw !== null) version = String(raw)
  } catch {
    version = ''
  }

  if (version === String(SCHEMA_VERSION)) return

  db.exec(`
    DROP TRIGGER IF EXISTS notes_ai;
    DROP TRIGGER IF EXISTS notes_ad;
    DROP TRIGGER IF EXISTS notes_au;
    DROP TABLE IF EXISTS links;
    DROP TABLE IF EXISTS tags;
    DROP TABLE IF EXISTS tasks;
    DROP TABLE IF EXISTS notes_fts;
    DROP TABLE IF EXISTS notes;
    DROP TABLE IF EXISTS csv_snapshots;
    DROP TABLE IF EXISTS meta_kv;
  `)
  db.exec(SCHEMA_SQL)
  db.prepare('INSERT INTO meta_kv(key, value) VALUES (?, ?)')
    .bind(['schema_version', String(SCHEMA_VERSION)])
    .stepFinalize()
}
