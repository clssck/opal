import { beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyMoveRecovery, type MoveJournalV1, type MovePhase } from '../src/vault/adapter'

const storage = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  get: async (key: string) => storage.get(key),
  set: async (key: string, value: unknown) => storage.set(key, structuredClone(value)),
  del: async (key: string) => storage.delete(key),
  update: async (key: string, updater: (value: unknown) => unknown) => {
    storage.set(key, structuredClone(updater(structuredClone(storage.get(key)))))
  },
}))

import { digestText } from '../src/vault/digest'
import {
  HandleAdapter,
  MOVE_MANIFEST_LIMITS,
  supportsNativeFileMove,
} from '../src/vault/handleAdapter'
import { loadMoveJournals } from '../src/vault/persist'
import { resolveFile } from '../src/vault/walk'
import { MemoryFileSystem, type MemoryTree } from './fixtures/filesystem'

beforeEach(() => storage.clear())

function adapter(fs: MemoryFileSystem, kind: 'fsa' | 'opfs' = 'fsa'): HandleAdapter {
  return new HandleAdapter(fs.root, kind, 'test', `vault-${kind}`)
}

describe('staged verified move', () => {
  it('streams bounded chunks without arrayBuffer, verifies, removes source, and clears journal', async () => {
    const content = 'x'.repeat(512 * 1024)
    const fs = new MemoryFileSystem({ 'source.md': content, Archive: {} })
    fs.forbidArrayBuffer = true
    const phases: MovePhase[] = []
    const result = await adapter(fs).move('source.md', 'Archive/destination.md', {
      onProgress: (progress) => phases.push(progress.phase),
    })
    expect(result).toMatchObject({
      mode: 'staged',
      filesMoved: 1,
      directoriesMoved: 0,
      bytesMoved: content.length,
    })
    expect(fs.exists('source.md')).toBe(false)
    expect(fs.text('Archive/destination.md')).toBe(content)
    expect(fs.exists('.opal-moves')).toBe(true)
    expect(fs.exists(`.opal-moves/${result.id}`)).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
    expect(phases).toEqual(
      expect.arrayContaining([
        'staging',
        'verifying-stage',
        'committing',
        'verifying-destination',
        'removing-source',
        'cleanup',
        'completed',
      ]),
    )
  })

  it('copies folders, empty directories, and dot-prefixed content before source removal', async () => {
    const fs = new MemoryFileSystem({
      Source: { Empty: {}, '.config': 'hidden but owned', Nested: { 'note.md': 'note' } },
      Archive: {},
    })
    const result = await adapter(fs).move('Source', 'Archive/Moved')
    expect(result).toMatchObject({ mode: 'staged', filesMoved: 2, directoriesMoved: 3 })
    expect(fs.exists('Source')).toBe(false)
    expect(fs.exists('Archive/Moved/Empty')).toBe(true)
    expect(fs.text('Archive/Moved/.config')).toBe('hidden but owned')
    expect(fs.text('Archive/Moved/Nested/note.md')).toBe('note')
  })

  it('retains source and journal when a staged write fails', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe', Archive: {} })
    const vault = adapter(fs)
    fs.failures.write = (path) => {
      if (path.includes('.opal-moves/')) throw new Error('write failed')
    }
    await expect(vault.move('source.md', 'Archive/destination.md')).rejects.toThrow('write failed')
    expect(fs.text('source.md')).toBe('safe')
    expect(fs.exists('Archive/destination.md')).toBe(false)
    const [journal] = await loadMoveJournals('vault-fsa')
    expect(journal).toMatchObject({ phase: 'staging' })
    if (!journal) throw new Error('expected partial-stage journal')
    expect(classifyMoveRecovery(journal, await vault.inspectMoveRecovery(journal))).toBe(
      'restart-staging',
    )
    fs.failures.write = undefined
    await expect(vault.recoverMove(journal)).resolves.toBe('restart-staging')
    expect(fs.exists('source.md')).toBe(false)
    expect(fs.text('Archive/destination.md')).toBe('safe')
  })

  it('retains source when destination verification fails', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe', Archive: {} })
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'verifying-destination') fs.remove('Archive/destination.md')
        },
      }),
    ).rejects.toThrow()
    expect(fs.text('source.md')).toBe('safe')
    expect(await loadMoveJournals('vault-fsa')).toMatchObject([{ phase: 'verifying-destination' }])
  })
  it('rejects same-size destination byte corruption before deleting the source', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe bytes', Archive: {} })
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'verifying-destination') {
            fs.putText('Archive/destination.md', 'evil bytes', true)
          }
        },
      }),
    ).rejects.toThrow(/destination verification/)
    expect(fs.text('source.md')).toBe('safe bytes')
    expect(fs.text('Archive/destination.md')).toBe('evil bytes')
  })

  it('never clobbers a destination that appears during staging', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'source', Archive: {} })
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'committing') fs.putText('Archive/destination.md', 'external')
        },
      }),
    ).rejects.toThrow(/already exists/)
    expect(fs.text('source.md')).toBe('source')
    expect(fs.text('Archive/destination.md')).toBe('external')
  })
  it('preserves an ambiguous partial destination after commit write failure', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'source', Archive: {} })
    let committing = false
    fs.failures.write = (path) => {
      if (committing && path === 'Archive/destination.md') throw new Error('commit failed')
    }
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'committing') committing = true
        },
      }),
    ).rejects.toThrow('commit failed')
    expect(fs.text('source.md')).toBe('source')
    expect(fs.exists('Archive/destination.md')).toBe(true)
    expect(fs.text('Archive/destination.md')).toBe('')
  })

  it('preserves external data created after the lock recheck and before handle creation', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'source', Archive: {} })
    fs.failures.beforeCreate = (path) => {
      if (path !== 'Archive/destination.md') return
      fs.failures.beforeCreate = undefined
      fs.putText(path, 'external')
    }
    fs.failures.write = (path) => {
      if (path === 'Archive/destination.md') throw new Error('forced copy failure')
    }
    await expect(adapter(fs).move('source.md', 'Archive/destination.md')).rejects.toThrow(
      /already exists/,
    )
    expect(fs.text('source.md')).toBe('source')
    expect(fs.text('Archive/destination.md')).toBe('external')
    expect(await loadMoveJournals('vault-fsa')).toMatchObject([{ phase: 'committing' }])
  })

  it('uses digest even when same-size source edits preserve mtime', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe bytes', Archive: {} })
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'verifying-destination') fs.putText('source.md', 'evil bytes', true)
        },
      }),
    ).rejects.toThrow(/source changed/)
    expect(fs.text('source.md')).toBe('evil bytes')
    expect(fs.text('Archive/destination.md')).toBe('safe bytes')
    expect(await loadMoveJournals('vault-fsa')).toMatchObject([{ phase: 'needs-recovery' }])
  })

  it('rechecks source bytes after removing-source progress before deletion', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe bytes', Archive: {} })
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        onProgress: ({ phase }) => {
          if (phase === 'removing-source') fs.putText('source.md', 'evil bytes', true)
        },
      }),
    ).rejects.toThrow(/source changed/)
    expect(fs.text('source.md')).toBe('evil bytes')
    expect(fs.text('Archive/destination.md')).toBe('safe bytes')
    expect(await loadMoveJournals('vault-fsa')).toMatchObject([{ phase: 'needs-recovery' }])
  })

  it('retains source and destination when source removal fails', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe', Archive: {} })
    const vault = adapter(fs)
    fs.failures.remove = (path) => {
      if (path === 'source.md') throw new Error('remove failed')
    }
    await expect(vault.move('source.md', 'Archive/destination.md')).rejects.toThrow('remove failed')
    expect(fs.text('source.md')).toBe('safe')
    expect(fs.text('Archive/destination.md')).toBe('safe')
    const [journal] = await loadMoveJournals('vault-fsa')
    expect(journal).toMatchObject({ phase: 'removing-source' })
    if (!journal) throw new Error('expected recovery journal')
    const evidence = await vault.inspectMoveRecovery(journal)
    expect(evidence).toEqual({ source: 'matches', destination: 'matches', stage: 'matches' })
    expect(classifyMoveRecovery(journal, evidence)).toBe('finish-source-removal')
    fs.failures.remove = undefined
    await expect(vault.recoverMove(journal)).resolves.toBe('finish-source-removal')
    expect(fs.exists('source.md')).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })
  it('rechecks recovery source bytes after phase persistence before deletion', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe bytes', Archive: {} })
    const vault = adapter(fs)
    fs.failures.remove = (path) => {
      if (path === 'source.md') throw new Error('remove failed')
    }
    await expect(vault.move('source.md', 'Archive/destination.md')).rejects.toThrow('remove failed')
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected recovery journal')
    fs.failures.remove = undefined
    await expect(
      vault.recoverMove(journal, {
        onProgress: ({ phase }) => {
          if (phase === 'removing-source') fs.putText('source.md', 'evil bytes', true)
        },
      }),
    ).rejects.toThrow(/evidence changed/)
    expect(fs.text('source.md')).toBe('evil bytes')
    expect(fs.text('Archive/destination.md')).toBe('safe bytes')
  })

  it('executes cleanup recovery before clearing an orphan-stage journal', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe', Archive: {} })
    const vault = adapter(fs)
    fs.failures.remove = (path) => {
      if (path.startsWith('.opal-moves/')) throw new Error('cleanup failed')
    }
    await expect(vault.move('source.md', 'Archive/destination.md')).rejects.toThrow(
      'cleanup failed',
    )
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected cleanup journal')
    expect(journal.phase).toBe('cleanup')
    expect(classifyMoveRecovery(journal, await vault.inspectMoveRecovery(journal))).toBe(
      'cleanup-stage',
    )
    fs.failures.remove = undefined
    await expect(vault.recoverMove(journal)).resolves.toBe('cleanup-stage')
    expect(fs.exists(`.opal-moves/${journal.id}`)).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it('retains both journals when concurrent moves fail independently', async () => {
    const fs = new MemoryFileSystem({ 'a.md': 'a', 'b.md': 'b', Archive: {} })
    const vault = adapter(fs)
    fs.failures.remove = (path) => {
      if (path === 'a.md' || path === 'b.md') throw new Error(`retain ${path}`)
    }
    const results = await Promise.allSettled([
      vault.move('a.md', 'Archive/a.md'),
      vault.move('b.md', 'Archive/b.md'),
    ])
    expect(results.map((result) => result.status)).toEqual(['rejected', 'rejected'])
    expect((await loadMoveJournals('vault-fsa')).map((journal) => journal.from).sort()).toEqual([
      'a.md',
      'b.md',
    ])
  })

  it('aborts promptly while waiting behind a held destination lock', async () => {
    const fs = new MemoryFileSystem({ 'a.md': 'a', 'b.md': 'b', Archive: {} })
    const vault = adapter(fs)
    const firstAtCreate = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    let holdFirst = true
    fs.failures.beforeCreateAsync = async (path) => {
      if (path !== 'Archive/destination.md' || !holdFirst) return
      holdFirst = false
      firstAtCreate.resolve()
      await releaseFirst.promise
    }
    const first = vault.move('a.md', 'Archive/destination.md')
    await firstAtCreate.promise

    const controller = new AbortController()
    const secondAtLock = Promise.withResolvers<void>()
    const second = vault.move('b.md', 'Archive/destination.md', {
      signal: controller.signal,
      onProgress: ({ phase }) => {
        if (phase === 'committing') secondAtLock.resolve()
      },
    })
    await secondAtLock.promise
    controller.abort(new DOMException('stop waiting', 'AbortError'))
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
    expect(fs.exists('Archive/destination.md')).toBe(false)
    expect(fs.text('b.md')).toBe('b')

    releaseFirst.resolve()
    await expect(first).resolves.toMatchObject({ mode: 'staged' })
    expect(fs.text('Archive/destination.md')).toBe('a')
  })

  it('cooperatively aborts between chunks without claiming physical cancellation', async () => {
    const fs = new MemoryFileSystem({ 'source.md': 'safe', Archive: {} })
    const controller = new AbortController()
    await expect(
      adapter(fs).move('source.md', 'Archive/destination.md', {
        signal: controller.signal,
        onProgress: ({ phase }) => {
          if (phase === 'staging') controller.abort(new DOMException('stop', 'AbortError'))
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(fs.text('source.md')).toBe('safe')
  })
})

describe('bounded move recovery inspection', () => {
  it('inspects source, destination, and stage serially while preserving matching evidence', async () => {
    const fs = new MemoryFileSystem({
      Source: { 'note.md': 'safe' },
      Archive: { Moved: { 'note.md': 'safe' } },
      '.opal-moves': { move: { payload: { 'note.md': 'safe' } } },
    })
    const vault = adapter(fs)
    const source = await vault.stat('Source/note.md')
    if (!source) throw new Error('expected source stat')
    const journal: MoveJournalV1 = {
      version: 1,
      id: 'move',
      vaultId: 'vault-fsa',
      vaultKind: 'fsa',
      from: 'Source',
      to: 'Archive/Moved',
      stagePath: '.opal-moves/move/payload',
      mode: 'staged',
      phase: 'committing',
      manifest: {
        sourceKind: 'folder',
        directories: [''],
        files: [
          {
            path: 'note.md',
            size: 4,
            mtimeMs: source.mtimeMs,
            digest: digestText('safe'),
          },
        ],
        bytes: 4,
      },
      createdAt: 1,
    }
    let activeReads = 0
    let maximumActiveReads = 0
    fs.failures.beforeGetFile = async () => {
      activeReads++
      maximumActiveReads = Math.max(maximumActiveReads, activeReads)
      await Promise.resolve()
      activeReads--
    }

    await expect(vault.inspectMoveRecovery(journal)).resolves.toEqual({
      source: 'matches',
      destination: 'matches',
      stage: 'matches',
    })
    expect(maximumActiveReads).toBe(1)
  })

  it('rejects an over-depth recovery tree before hashing its deepest file', async () => {
    let nested: MemoryTree = { 'note.md': 'safe' }
    for (let depth = 0; depth <= MOVE_MANIFEST_LIMITS.maxDepth; depth++) {
      nested = { [`level-${depth}`]: nested }
    }
    const fs = new MemoryFileSystem({ Source: nested })
    const journal: MoveJournalV1 = {
      version: 1,
      id: 'deep',
      vaultId: 'vault-fsa',
      vaultKind: 'fsa',
      from: 'Source',
      to: 'Destination',
      stagePath: '.opal-moves/deep/payload',
      mode: 'staged',
      phase: 'staging',
      manifest: { sourceKind: 'folder', directories: [''], files: [], bytes: 0 },
      createdAt: 1,
    }

    await expect(adapter(fs).inspectMoveRecovery(journal)).rejects.toThrow(/path depth limit/)
  })

  it('rejects an oversized persisted manifest before inspecting recovery paths', async () => {
    const journal: MoveJournalV1 = {
      version: 1,
      id: 'oversized',
      vaultId: 'vault-fsa',
      vaultKind: 'fsa',
      from: 'missing-source',
      to: 'missing-destination',
      stagePath: '.opal-moves/oversized/payload',
      mode: 'staged',
      phase: 'staging',
      manifest: {
        sourceKind: 'file',
        directories: [],
        files: [
          {
            path: '',
            size: MOVE_MANIFEST_LIMITS.maxBytes + 1,
            mtimeMs: 1,
            digest: 'untrusted',
          },
        ],
        bytes: MOVE_MANIFEST_LIMITS.maxBytes + 1,
      },
      createdAt: 1,
    }

    await expect(adapter(new MemoryFileSystem()).inspectMoveRecovery(journal)).rejects.toThrow(
      /aggregate byte limit/,
    )
  })
})

describe('native move capability', () => {
  it('reports capability only for an OPFS file handle with runtime move support', async () => {
    const unsupported = new MemoryFileSystem({ 'a.md': 'a' })
    const unsupportedFile = await resolveFile(unsupported.root, 'a.md')
    expect(supportsNativeFileMove('opfs', unsupportedFile)).toBe(false)

    const supported = new MemoryFileSystem({ 'a.md': 'a' })
    supported.nativeMove = true
    const supportedFile = await resolveFile(supported.root, 'a.md')
    expect(supportsNativeFileMove('fsa', supportedFile)).toBe(false)
    expect(supportsNativeFileMove('opfs', supportedFile)).toBe(true)
  })

  it('uses native move only for OPFS files and never for FSA files or folders', async () => {
    const nativeFs = new MemoryFileSystem({ 'a.md': 'a', Folder: {} })
    nativeFs.nativeMove = true
    expect(await adapter(nativeFs, 'opfs').move('a.md', 'b.md')).toMatchObject({ mode: 'native' })
    expect(nativeFs.exists('a.md')).toBe(false)
    expect(nativeFs.text('b.md')).toBe('a')

    const fsaFs = new MemoryFileSystem({ 'a.md': 'a' })
    fsaFs.nativeMove = true
    expect(await adapter(fsaFs, 'fsa').move('a.md', 'b.md')).toMatchObject({ mode: 'staged' })

    const folderFs = new MemoryFileSystem({ A: { 'a.md': 'a' } })
    folderFs.nativeMove = true
    expect(await adapter(folderFs, 'opfs').move('A', 'B')).toMatchObject({ mode: 'staged' })
  })
  it('classifies and executes a native retry after a pre-call crash', async () => {
    const fs = new MemoryFileSystem({ 'a.md': 'a' })
    fs.nativeMove = true
    const vault = adapter(fs, 'opfs')
    const controller = new AbortController()
    await expect(
      vault.move('a.md', 'b.md', {
        signal: controller.signal,
        onProgress: ({ phase }) => {
          if (phase === 'committing') controller.abort(new DOMException('crash', 'AbortError'))
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    const [journal] = await loadMoveJournals('vault-opfs')
    if (!journal) throw new Error('expected native journal')
    const evidence = await vault.inspectMoveRecovery(journal)
    expect(classifyMoveRecovery(journal, evidence)).toBe('retry-native')
    await expect(vault.recoverMove(journal)).resolves.toBe('retry-native')
    expect(fs.exists('a.md')).toBe(false)
    expect(fs.text('b.md')).toBe('a')
  })
})

function recoveryJournal(phase: MovePhase): MoveJournalV1 {
  return {
    version: 1,
    id: 'move',
    vaultId: 'vault',
    vaultKind: 'fsa',
    from: 'a',
    to: 'b',
    stagePath: '.opal-moves/move/payload',
    mode: 'staged',
    phase,
    manifest: { sourceKind: 'file', directories: [], files: [], bytes: 0 },
    createdAt: 1,
  }
}

describe('crash recovery classification', () => {
  it.each([
    ['cleanup', 'missing', 'matches', 'matches', 'cleanup-stage'],
    ['completed', 'missing', 'matches', 'missing', 'clear'],
    ['removing-source', 'matches', 'matches', 'matches', 'finish-source-removal'],
    ['committing', 'matches', 'missing', 'matches', 'resume-commit'],
    ['committing', 'matches', 'matches', 'matches', 'finish-source-removal'],
    ['staging', 'matches', 'missing', 'matches', 'resume-commit'],
    ['staging', 'matches', 'missing', 'changed', 'restart-staging'],
    ['staging', 'matches', 'missing', 'missing', 'restart-staging'],
    ['preparing', 'matches', 'matches', 'missing', 'needs-recovery'],
    ['staging', 'matches', 'matches', 'matches', 'needs-recovery'],
    ['verifying-destination', 'changed', 'matches', 'matches', 'needs-recovery'],
    ['committing', 'matches', 'changed', 'matches', 'needs-recovery'],
    ['committing', 'unknown', 'matches', 'matches', 'needs-recovery'],
  ] as const)(
    'classifies %s with source=%s destination=%s stage=%s as %s',
    (phase, source, destination, stage, expected) => {
      expect(classifyMoveRecovery(recoveryJournal(phase), { source, destination, stage })).toBe(
        expected,
      )
    },
  )
  it('clears a native committing journal when the move completed before phase persistence', () => {
    const journal: MoveJournalV1 = {
      ...recoveryJournal('committing'),
      vaultKind: 'opfs',
      mode: 'native',
      stagePath: null,
    }
    expect(
      classifyMoveRecovery(journal, {
        source: 'missing',
        destination: 'matches',
        stage: 'missing',
      }),
    ).toBe('clear')
  })
})
