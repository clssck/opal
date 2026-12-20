import type { Database, PreparedStatement } from '@sqlite.org/sqlite-wasm'
import { describe, expect, it } from 'vitest'
import { ensureSchemaVersion } from '../src/metadata/sqlite/migrate'
import { SCHEMA_SQL, SCHEMA_VERSION } from '../src/metadata/sqlite/schema'

class FakeStatement {
  constructor(private readonly db: FakeDb) {}

  bind(values: unknown[]): PreparedStatement {
    this.db.boundValues = values
    return this as unknown as PreparedStatement
  }

  stepFinalize(): void {
    this.db.finalized = true
  }
}

class FakeDb {
  execSql: string[] = []
  boundValues: unknown[] | null = null
  finalized = false

  constructor(private readonly version: string | null) {}

  selectValue(): string | null {
    if (this.version === null) throw new Error('meta_kv missing')
    return this.version
  }

  exec(sql: string): void {
    this.execSql.push(sql)
  }

  prepare(): PreparedStatement {
    return new FakeStatement(this) as unknown as PreparedStatement
  }
}

describe('ensureSchemaVersion', () => {
  it.each(['3', '4', '5', '7'])('rebuilds a cache with stale metadata (schema %s)', (version) => {
    const db = new FakeDb(version)

    ensureSchemaVersion(db as unknown as Database)

    expect(db.execSql).toHaveLength(2)
    expect(db.execSql[0]).toContain('DROP TABLE IF EXISTS links')
    expect(db.execSql[1]).toBe(SCHEMA_SQL)
    expect(db.boundValues).toEqual(['schema_version', String(SCHEMA_VERSION)])
    expect(db.finalized).toBe(true)
  })

  it('rebuilds a cache with no schema metadata', () => {
    const db = new FakeDb(null)

    ensureSchemaVersion(db as unknown as Database)

    expect(db.execSql[0]).toContain('DROP TABLE IF EXISTS links')
    expect(db.execSql[1]).toBe(SCHEMA_SQL)
  })

  it('leaves a current cache unopened by migration DDL', () => {
    const db = new FakeDb(String(SCHEMA_VERSION))

    ensureSchemaVersion(db as unknown as Database)

    expect(db.execSql).toEqual([])
    expect(db.boundValues).toBeNull()
  })
})
