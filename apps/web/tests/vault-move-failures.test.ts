import { beforeEach, describe, expect, it, vi } from 'vitest'
import { classifyMoveRecovery, ExistsError } from '../src/vault/adapter'

const storage = vi.hoisted(() => new Map<string, unknown>())
vi.mock('idb-keyval', () => ({
  get: async (key: string) => storage.get(key),
  set: async (key: string, value: unknown) => storage.set(key, structuredClone(value)),
  del: async (key: string) => storage.delete(key),
  update: async (key: string, updater: (value: unknown) => unknown) => {
    storage.set(key, structuredClone(updater(structuredClone(storage.get(key)))))
  },
}))

import { HandleAdapter } from '../src/vault/handleAdapter'
import { loadMoveJournals } from '../src/vault/persist'
import { MemoryFileSystem } from './fixtures/filesystem'

beforeEach(() => storage.clear())

const PNG = Uint8Array.from({ length: 256 }, (_, index) => index)

function adapter(fs: MemoryFileSystem): HandleAdapter {
  return new HandleAdapter(fs.root, 'fsa', 'test', 'vault-fsa')
}

async function bytes(vault: HandleAdapter, path: string): Promise<number[]> {
  return [...new Uint8Array((await vault.readBinary(path)).data)]
}

describe('rename, move and delete with attachments and dangling links', () => {
  it('moves a folder with an attachment byte-for-byte and leaves referencing notes untouched', async () => {
    const fs = new MemoryFileSystem({
      Project: { 'Plan.md': 'See [[Diagram.png]] and [[Gone]]', 'Diagram.png': PNG },
      Other: { 'Ref.md': '![[Diagram.png]]' },
      Archive: {},
    })
    const vault = adapter(fs)
    await vault.move('Project', 'Archive/Project')

    expect(fs.exists('Project')).toBe(false)
    expect(await bytes(vault, 'Archive/Project/Diagram.png')).toEqual([...PNG])
    // The adapter never rewrites note text; links stay as written for the index to re-resolve.
    expect(fs.text('Archive/Project/Plan.md')).toBe('See [[Diagram.png]] and [[Gone]]')
    expect(fs.text('Other/Ref.md')).toBe('![[Diagram.png]]')
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it('renames an attachment in place and keeps its sibling note intact', async () => {
    const fs = new MemoryFileSystem({ 'a.png': PNG, 'Note.md': '![[a.png]]' })
    const vault = adapter(fs)
    await vault.move('a.png', 'b.png')
    expect(await vault.stat('a.png')).toBeNull()
    expect(await bytes(vault, 'b.png')).toEqual([...PNG])
    expect(fs.text('Note.md')).toBe('![[a.png]]')
  })

  it.each([
    ['an existing file', 'taken.md', 'file'],
    ['an existing folder', 'Taken', 'folder'],
  ])('refuses %s as destination without creating a journal or staging data', async (_label, to) => {
    const fs = new MemoryFileSystem({
      'note.md': 'mine',
      'taken.md': 'theirs',
      Taken: { 'x.md': 'x' },
    })
    await expect(adapter(fs).move('note.md', to)).rejects.toBeInstanceOf(ExistsError)
    expect(fs.text('note.md')).toBe('mine')
    expect(fs.text('taken.md')).toBe('theirs')
    expect(fs.text('Taken/x.md')).toBe('x')
    expect(fs.exists('.opal-moves')).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it.each([
    ['missing source', 'ghost.md', 'dest.md', 'NotFoundError'],
    ['missing destination folder', 'note.md', 'Nowhere/dest.md', 'NotFoundError'],
  ])('rejects a %s before any journal is written', async (_label, from, to, name) => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine' })
    await expect(adapter(fs).move(from, to)).rejects.toMatchObject({ name })
    expect(fs.text('note.md')).toBe('mine')
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it('rejects moving a folder into itself and moving the vault root', async () => {
    const fs = new MemoryFileSystem({ A: { 'x.md': 'x' } })
    await expect(adapter(fs).move('A', 'A/B')).rejects.toThrow(/into itself/)
    await expect(adapter(fs).move('', 'Z')).rejects.toThrow(/root/)
    expect(fs.text('A/x.md')).toBe('x')
  })

  it('deletes only the named subtree and rejects a missing path without side effects', async () => {
    const fs = new MemoryFileSystem({
      Gone: { 'a.md': 'a', Nested: { 'pic.png': PNG } },
      Keep: { 'b.md': 'b' },
    })
    const vault = adapter(fs)
    await vault.remove('Gone')
    expect(fs.exists('Gone')).toBe(false)
    expect(fs.text('Keep/b.md')).toBe('b')
    await expect(vault.remove('Gone')).rejects.toMatchObject({ name: 'NotFoundError' })
    await expect(vault.remove('Missing/deep.md')).rejects.toMatchObject({ name: 'NotFoundError' })
    expect(fs.text('Keep/b.md')).toBe('b')
  })

  it('keeps data when removal is denied', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine' })
    fs.failures.remove = () => {
      throw new DOMException('Denied', 'NotAllowedError')
    }
    await expect(adapter(fs).remove('note.md')).rejects.toMatchObject({ name: 'NotAllowedError' })
    expect(fs.text('note.md')).toBe('mine')
  })
})

describe('permission loss and disconnected handles during a move', () => {
  it('does not start a move when the destination probe is denied', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine', Archive: {} })
    const denied = new DOMException('Denied', 'NotAllowedError')
    vi.spyOn(fs.root, 'getFileHandle').mockRejectedValue(denied)
    await expect(adapter(fs).move('note.md', 'Archive/note.md')).rejects.toBe(denied)
    vi.restoreAllMocks()
    expect(fs.text('note.md')).toBe('mine')
    expect(fs.exists('Archive/note.md')).toBe(false)
    expect(fs.exists('.opal-moves')).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it('preserves both copies when the source is unreadable at removal, then finishes after reconnect', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine', Archive: {} })
    const vault = adapter(fs)
    const real = fs.root.getFileHandle.bind(fs.root)
    let disconnected = false
    vi.spyOn(fs.root, 'getFileHandle').mockImplementation(async (name, options) => {
      if (disconnected && name === 'note.md') throw new DOMException('Gone', 'InvalidStateError')
      return real(name, options)
    })
    await expect(
      vault.move('note.md', 'Archive/note.md', {
        onProgress: ({ phase }) => {
          if (phase === 'removing-source') disconnected = true
        },
      }),
    ).rejects.toMatchObject({ name: 'InvalidStateError' })

    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected a journal')
    expect(journal.phase).toBe('removing-source')
    expect(fs.text('Archive/note.md')).toBe('mine')

    // While the handle is still disconnected the source evidence is unknown, never "missing".
    const evidence = await vault.inspectMoveRecovery(journal)
    expect(evidence.source).toBe('unknown')
    expect(classifyMoveRecovery(journal, evidence)).toBe('needs-recovery')
    await expect(vault.recoverMove(journal)).resolves.toBe('needs-recovery')
    expect(fs.text('note.md')).toBe('mine')
    expect(await loadMoveJournals('vault-fsa')).toHaveLength(1)

    disconnected = false
    await expect(vault.recoverMove(journal)).resolves.toBe('finish-source-removal')
    expect(fs.exists('note.md')).toBe(false)
    expect(fs.text('Archive/note.md')).toBe('mine')
    expect(fs.exists('.opal-moves/' + journal.id)).toBe(false)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])
  })

  it('never reports a denied destination as missing evidence', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine', Archive: {} })
    const vault = adapter(fs)
    fs.failures.remove = (path) => {
      if (path === 'note.md') throw new Error('remove failed')
    }
    await expect(vault.move('note.md', 'Archive/note.md')).rejects.toThrow('remove failed')
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected a journal')
    const real = fs.root.getDirectoryHandle.bind(fs.root)
    vi.spyOn(fs.root, 'getDirectoryHandle').mockImplementation(async (name, options) => {
      if (name === 'Archive') throw new DOMException('Denied', 'NotAllowedError')
      return real(name, options)
    })
    expect((await vault.inspectMoveRecovery(journal)).destination).toBe('unknown')
    vi.restoreAllMocks()
  })
})

describe('interrupted moves reopened by a fresh adapter', () => {
  it('resumes an interrupted folder commit after a reload and tolerates a stale second recovery', async () => {
    const fs = new MemoryFileSystem({
      Project: { 'Plan.md': 'plan', 'Diagram.png': PNG, Empty: {} },
      Archive: {},
    })
    const controller = new AbortController()
    await expect(
      adapter(fs).move('Project', 'Archive/Project', {
        signal: controller.signal,
        onProgress: ({ phase }) => {
          if (phase === 'committing') controller.abort(new DOMException('crash', 'AbortError'))
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    // A reload: new adapter instance over the same disk, journal read from storage.
    const reopened = adapter(fs)
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected a journal')
    await expect(reopened.recoverMove(journal)).resolves.toBe('resume-commit')
    expect(fs.exists('Project')).toBe(false)
    expect(await bytes(reopened, 'Archive/Project/Diagram.png')).toEqual([...PNG])
    expect(fs.exists('Archive/Project/Empty')).toBe(true)
    expect(await loadMoveJournals('vault-fsa')).toEqual([])

    // A stale copy of the journal must never delete or rewrite the finished move.
    await expect(reopened.recoverMove(journal)).resolves.toBe('needs-recovery')
    expect(fs.text('Archive/Project/Plan.md')).toBe('plan')
    expect(fs.exists('Project')).toBe(false)
  })

  it('refuses to delete or overwrite when the source was edited after the crash', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'original', Archive: {} })
    fs.failures.remove = (path) => {
      if (path === 'note.md') throw new Error('crash before removal')
    }
    await expect(adapter(fs).move('note.md', 'Archive/note.md')).rejects.toThrow('crash')
    fs.failures.remove = undefined
    fs.putText('note.md', 'edited after crash')

    const reopened = adapter(fs)
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected a journal')
    await expect(reopened.recoverMove(journal)).resolves.toBe('needs-recovery')
    expect(fs.text('note.md')).toBe('edited after crash')
    expect(fs.text('Archive/note.md')).toBe('original')
    expect(await loadMoveJournals('vault-fsa')).toHaveLength(1)
  })

  it('never overwrites a destination that appeared while the move was interrupted', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'mine', Archive: {} })
    const controller = new AbortController()
    await expect(
      adapter(fs).move('note.md', 'Archive/note.md', {
        signal: controller.signal,
        onProgress: ({ phase }) => {
          if (phase === 'committing') controller.abort(new DOMException('crash', 'AbortError'))
        },
      }),
    ).rejects.toMatchObject({ name: 'AbortError' })
    fs.putText('Archive/note.md', 'someone else')

    const reopened = adapter(fs)
    const [journal] = await loadMoveJournals('vault-fsa')
    if (!journal) throw new Error('expected a journal')
    await expect(reopened.recoverMove(journal)).resolves.toBe('needs-recovery')
    expect(fs.text('Archive/note.md')).toBe('someone else')
    expect(fs.text('note.md')).toBe('mine')
    expect(await loadMoveJournals('vault-fsa')).toHaveLength(1)
  })
})
