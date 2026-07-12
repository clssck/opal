import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MoveJournalV1 } from '../src/vault/adapter'

const storage = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  get: async (key: string) => storage.get(key),
  set: async (key: string, value: unknown) => storage.set(key, structuredClone(value)),
  del: async (key: string) => storage.delete(key),
  update: async (key: string, updater: (value: unknown) => unknown) => {
    storage.set(key, structuredClone(updater(structuredClone(storage.get(key)))))
  },
}))

import {
  clearMoveJournal,
  clearMoveJournals,
  loadMoveJournals,
  moveJournalStorageKey,
  saveMoveJournal,
} from '../src/vault/persist'

function journal(vaultId: string, id: string, phase: MoveJournalV1['phase']): MoveJournalV1 {
  return {
    version: 1,
    id,
    vaultId,
    vaultKind: 'fsa',
    from: 'old.md',
    to: 'new.md',
    stagePath: `.opal-moves/${id}/payload`,
    mode: 'staged',
    phase,
    manifest: {
      sourceKind: 'file',
      directories: [],
      files: [{ path: '', size: 3, mtimeMs: 1, digest: 'abc' }],
      bytes: 3,
    },
    createdAt: 1,
  }
}

beforeEach(() => storage.clear())

describe('vault-scoped move journals', () => {
  it('uses encoded, versioned per-vault keys and isolates journals', async () => {
    await saveMoveJournal(journal('vault/one', 'a', 'staging'))
    await saveMoveJournal(journal('vault two', 'b', 'committing'))
    expect([...storage.keys()].sort()).toEqual([
      'opal:move-journals:v1:vault%20two',
      'opal:move-journals:v1:vault%2Fone',
    ])
    expect((await loadMoveJournals('vault/one')).map((value) => value.id)).toEqual(['a'])
    expect((await loadMoveJournals('vault two')).map((value) => value.id)).toEqual(['b'])
  })

  it('updates by id and clears one journal without touching siblings', async () => {
    await saveMoveJournal(journal('vault', 'a', 'staging'))
    await saveMoveJournal(journal('vault', 'b', 'committing'))
    await saveMoveJournal(journal('vault', 'a', 'verifying-stage'))
    expect((await loadMoveJournals('vault')).map(({ id, phase }) => [id, phase])).toEqual([
      ['a', 'verifying-stage'],
      ['b', 'committing'],
    ])
    await clearMoveJournal('vault', 'a')
    expect((await loadMoveJournals('vault')).map((value) => value.id)).toEqual(['b'])
    await clearMoveJournals('vault')
    expect(await loadMoveJournals('vault')).toEqual([])
  })

  it('uses atomic update transactions for concurrent save and clear mutations', async () => {
    await Promise.all([
      saveMoveJournal(journal('vault', 'a', 'staging')),
      saveMoveJournal(journal('vault', 'b', 'committing')),
    ])
    expect((await loadMoveJournals('vault')).map((value) => value.id)).toEqual(['a', 'b'])
    await Promise.all([
      clearMoveJournal('vault', 'a'),
      saveMoveJournal(journal('vault', 'c', 'preparing')),
    ])
    expect((await loadMoveJournals('vault')).map((value) => value.id)).toEqual(['b', 'c'])
  })

  it('ignores journals from an unknown version or mismatched vault', async () => {
    storage.set(moveJournalStorageKey('vault'), [
      { ...journal('vault', 'old', 'staging'), version: 2 },
      journal('other', 'wrong-vault', 'staging'),
      journal('vault', 'valid', 'staging'),
    ])
    expect((await loadMoveJournals('vault')).map((value) => value.id)).toEqual(['valid'])
  })
})
