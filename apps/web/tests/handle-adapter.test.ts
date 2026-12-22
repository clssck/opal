import { describe, expect, it, type Mock, vi } from 'vitest'
import { ConflictError, ExistsError } from '../src/vault/adapter'
import { HandleAdapter } from '../src/vault/handleAdapter'
import { restoreVault } from '../src/vault/open'
import { MemoryFileSystem } from './fixtures/filesystem'

function fixture() {
  const fs = new MemoryFileSystem({ 'note.md': 'original', Assets: {} })
  const vault = new HandleAdapter(fs.root, 'fsa', 'test', 'disposable')
  return { fs, vault }
}

describe('vault handle failures', () => {
  it('bounds and aborts binary reads before full-file materialization', async () => {
    const { fs, vault } = fixture()
    fs.forbidArrayBuffer = true
    await expect(vault.readBinary('note.md', { maxBytes: 3 })).rejects.toBeInstanceOf(
      RangeError,
    )

    const controller = new AbortController()
    controller.abort(new DOMException('stale', 'AbortError'))
    await expect(
      vault.readBinary('note.md', { maxBytes: 8, signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })

    const current = await vault.readBinary('note.md', {
      maxBytes: 8,
      signal: new AbortController().signal,
    })
    expect(new TextDecoder().decode(current.data)).toBe('original')
  })

  it('distinguishes a missing file from a folder on a real type mismatch', async () => {
    const { fs, vault } = fixture()
    expect(await vault.stat('missing')).toBeNull()
    expect(await vault.exists('missing')).toBe(false)
    const mismatch = new DOMException('Directory', 'TypeMismatchError')
    vi.spyOn(fs.root, 'getFileHandle').mockRejectedValue(mismatch)
    expect(await vault.stat('Assets')).toBeNull()
    expect(await vault.exists('Assets')).toBe(true)
  })

  it.each(['NotAllowedError', 'InvalidStateError', 'NotReadableError', 'AbortError'])(
    'propagates %s rather than treating an inaccessible file as missing or modified',
    async (name) => {
      const { fs, vault } = fixture()
      const { stat } = await vault.read('note.md')
      const error = new DOMException('Inaccessible', name)
      vi.spyOn(fs.root, 'getFileHandle').mockRejectedValue(error)
      await expect(vault.stat('note.md')).rejects.toBe(error)
      await expect(vault.exists('note.md')).rejects.toBe(error)
      await expect(vault.write('note.md', 'new', stat)).rejects.toBe(error)
      expect(fs.text('note.md')).toBe('original')
    },
  )

  it('does not turn a disconnected directory lookup into a free path', async () => {
    const { fs, vault } = fixture()
    const error = new DOMException('Disconnected', 'InvalidStateError')
    vi.spyOn(fs.root, 'getDirectoryHandle').mockRejectedValueOnce(error)
    await expect(vault.exists('Assets')).rejects.toBe(error)
  })

  it.each(['text', 'binary'])('never overwrites a %s file after a denied probe', async (kind) => {
    const { fs, vault } = fixture()
    const error = new DOMException('Denied', 'NotAllowedError')
    vi.spyOn(fs.root, 'getFileHandle').mockRejectedValueOnce(error)
    const creation =
      kind === 'text'
        ? vault.create('note.md', 'replacement')
        : vault.createBinary('note.md', new Uint8Array([0, 255]).buffer)
    await expect(creation).rejects.toBe(error)
    expect(fs.text('note.md')).toBe('original')
  })

  it.each(['text', 'binary'])(
    'preserves a %s file created between the probe and creation',
    async (kind) => {
      const { fs, vault } = fixture()
      fs.failures.beforeCreate = (path) => fs.putText(path, 'external')
      const creation =
        kind === 'text'
          ? vault.create('new.md', 'replacement')
          : vault.createBinary('new.md', new Uint8Array([0, 255]).buffer)
      await expect(creation).rejects.toBeInstanceOf(ExistsError)
      expect(fs.text('new.md')).toBe('external')
    },
  )

  it('still reports conflicts for genuine deletion and refuses to recreate the note', async () => {
    const { fs, vault } = fixture()
    const { stat } = await vault.read('note.md')
    fs.remove('note.md')
    await expect(vault.write('note.md', 'local', stat)).rejects.toBeInstanceOf(ConflictError)
    expect(fs.exists('note.md')).toBe(false)
  })

  it.each(['fsa', 'opfs'] as const)(
    'rejects same-size, same-time external edits on %s',
    async (kind) => {
      const fs = new MemoryFileSystem({ 'Ά.md': 'αβγ', Archive: { 'Ά.md': 'bystander' } })
      const vault = new HandleAdapter(fs.root, kind, 'test', 'same-stat')
      const { stat } = await vault.read('Ά.md')
      fs.putText('Ά.md', 'δεζ', true)
      await expect(vault.write('Ά.md', 'my changes', stat)).rejects.toBeInstanceOf(ConflictError)
      expect(fs.text('Ά.md')).toBe('δεζ')
      expect(fs.text('Archive/Ά.md')).toBe('bystander')
    },
  )

  it.each(['delete', 'edit'])(
    'aborts on an external %s before the staged write closes',
    async (action) => {
      const { fs, vault } = fixture()
      const { stat } = await vault.read('note.md')
      fs.failures.write = (path) => {
        if (action === 'delete') fs.remove(path)
        else fs.putText(path, 'external', true)
      }
      await expect(vault.write('note.md', 'local', stat)).rejects.toBeInstanceOf(ConflictError)
      if (action === 'delete') expect(fs.exists('note.md')).toBe(false)
      else expect(fs.text('note.md')).toBe('external')
    },
  )

  it('does not activate a saved vault after denial or a disconnected permission query', async () => {
    const { fs } = fixture()
    const disconnected = new DOMException('Disconnected', 'InvalidStateError')
    const handle = fs.root as FileSystemDirectoryHandle & {
      queryPermission: Mock<() => Promise<PermissionState>>
      requestPermission: Mock<() => Promise<PermissionState>>
    }
    handle.queryPermission = vi.fn(async (): Promise<PermissionState> => 'prompt')
    handle.requestPermission = vi.fn(async (): Promise<PermissionState> => 'denied')
    await expect(restoreVault(handle)).resolves.toBeNull()
    handle.queryPermission = vi.fn().mockRejectedValue(disconnected)
    await expect(restoreVault(handle)).rejects.toBe(disconnected)
    expect(fs.text('note.md')).toBe('original')
  })
})
