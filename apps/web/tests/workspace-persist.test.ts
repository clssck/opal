import { describe, expect, it } from 'vitest'
import {
  VaultSessionPersistence,
  type VaultSessionStorage,
  vaultSessionKey,
} from '../src/workspace/persist'
import { splitPane } from '../src/workspace/transitions'
import { createEmptyVaultSession, type VaultSessionEnvelope } from '../src/workspace/types'

class MemoryStorage implements VaultSessionStorage {
  readonly values = new Map<string, unknown>()

  async get(key: string): Promise<unknown> {
    return this.values.get(key)
  }

  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, structuredClone(value))
  }

  async del(key: string): Promise<void> {
    this.values.delete(key)
  }
}

class ControlledStorage extends MemoryStorage {
  readonly writes: VaultSessionEnvelope[] = []
  readonly firstStarted = Promise.withResolvers<void>()
  readonly releaseFirst = Promise.withResolvers<void>()
  activeWrites = 0
  maxActiveWrites = 0

  override async set(key: string, value: unknown): Promise<void> {
    this.activeWrites += 1
    this.maxActiveWrites = Math.max(this.maxActiveWrites, this.activeWrites)
    const session = structuredClone(value) as VaultSessionEnvelope
    this.writes.push(session)
    if (this.writes.length === 1) {
      this.firstStarted.resolve()
      await this.releaseFirst.promise
    }
    await super.set(key, session)
    this.activeWrites -= 1
  }
}

function markedSession(vaultId: string, marker: string, revision: number): VaultSessionEnvelope {
  const session = createEmptyVaultSession(vaultId)
  session.drafts['note.md'] = {
    path: 'note.md',
    content: marker,
    revision,
    updatedAt: revision,
    baseStat: null,
  }
  return session
}

describe('vault session persistence', () => {
  it('isolates full workspace and preference envelopes behind one key per vault', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    const one = markedSession('vault/one', 'one', 1)
    one.preferences = {
      expandedFolders: ['Area', 'Area/Child'],
      sidebar: {
        leftOpen: true,
        rightOpen: false,
        leftWidth: 240,
        rightWidth: 360,
      },
      viewMode: 'source',
    }
    const two = markedSession('vault two', 'two', 2)
    two.preferences = {
      expandedFolders: ['Projects'],
      sidebar: {
        leftOpen: false,
        rightOpen: true,
        leftWidth: 420,
        rightWidth: 280,
      },
      viewMode: 'read',
    }
    await Promise.all([persistence.save('vault/one', one), persistence.save('vault two', two)])

    expect([...storage.values.keys()].sort()).toEqual([
      'opal:vault-session:"vault two"',
      'opal:vault-session:"vault/one"',
    ])
    expect((await persistence.load('vault/one'))?.preferences).toEqual(one.preferences)
    expect((await persistence.load('vault two'))?.preferences).toEqual(two.preferences)
  })

  it('round-trips recursive pane layout and active group state', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    const session = splitPane(createEmptyVaultSession('vault-a'), 'main', {
      splitId: 'split-1',
      newGroupId: 'right',
      orientation: 'vertical',
      ratio: 0.35,
      tabIds: [],
    })

    await persistence.save('vault-a', session)
    const restored = await persistence.load('vault-a')

    expect(restored?.workspace.activeGroupId).toBe('right')
    expect(restored?.workspace.groups.map((group) => group.id)).toEqual(['main', 'right'])
    expect(restored?.workspace.layout).toEqual(session.workspace.layout)
  })

  it('serializes malformed Unicode vault IDs without stalling their lane', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    const vaultId = 'bad\ud800vault'

    await persistence.save(vaultId, markedSession(vaultId, 'safe', 1))
    expect((await persistence.load(vaultId))?.drafts['note.md'].content).toBe('safe')
    await persistence.clear(vaultId)
    expect(await persistence.load(vaultId)).toBeNull()
  })

  it('serializes in-flight writes and coalesces queued writes to the latest envelope', async () => {
    const storage = new ControlledStorage()
    const persistence = new VaultSessionPersistence(storage)
    const first = persistence.save('vault-a', markedSession('vault-a', 'first', 1))
    await storage.firstStarted.promise

    const second = persistence.save('vault-a', markedSession('vault-a', 'second', 2))
    const third = persistence.save('vault-a', markedSession('vault-a', 'third', 3))
    storage.releaseFirst.resolve()
    await Promise.all([first, second, third])

    expect(storage.maxActiveWrites).toBe(1)
    expect(storage.writes.map((session) => session.drafts['note.md'].content)).toEqual([
      'first',
      'third',
    ])
    expect((await persistence.load('vault-a'))?.drafts['note.md'].content).toBe('third')
  })

  it('orders a full clear after an already in-flight save', async () => {
    const storage = new ControlledStorage()
    const persistence = new VaultSessionPersistence(storage)
    const save = persistence.save('vault-a', markedSession('vault-a', 'in flight', 1))
    await storage.firstStarted.promise

    const clear = persistence.clear('vault-a')
    storage.releaseFirst.resolve()
    await Promise.all([save, clear])

    expect(await persistence.load('vault-a')).toBeNull()
    expect(storage.values.has(vaultSessionKey('vault-a'))).toBe(false)
  })

  it('salvages valid drafts from a damaged layout only for their own vault and known version', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    const session = markedSession('my-vault', 'unsaved', 7)
    const damaged = { ...session, workspace: null }
    storage.values.set(vaultSessionKey('my-vault'), damaged)
    expect((await persistence.load('my-vault'))?.drafts).toEqual(session.drafts)
    storage.values.set(vaultSessionKey('another'), damaged)
    await expect(persistence.load('another')).rejects.toThrow()
    storage.values.set(vaultSessionKey('my-vault'), { ...damaged, version: 999 })
    await expect(persistence.load('my-vault')).rejects.toThrow()
  })

  it('rejects malformed data loaded from the storage boundary', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    storage.values.set(vaultSessionKey('vault-a'), { version: 1, vaultId: 'vault-a' })

    await expect(persistence.load('vault-a')).rejects.toThrow('malformed')
  })

  it('clears the full envelope without affecting another vault', async () => {
    const storage = new MemoryStorage()
    const persistence = new VaultSessionPersistence(storage)
    await persistence.save('vault-a', markedSession('vault-a', 'a', 1))
    await persistence.save('vault-b', markedSession('vault-b', 'b', 1))

    await persistence.clear('vault-a')

    expect(await persistence.load('vault-a')).toBeNull()
    expect((await persistence.load('vault-b'))?.drafts['note.md'].content).toBe('b')
    expect(storage.values.has(vaultSessionKey('vault-a'))).toBe(false)
  })
})
