import type { FileStat, TFolder } from '../types'
import {
  type BinaryWriteData,
  ConflictError,
  ExistsError,
  type ReadBinaryResult,
  type ReadResult,
  type VaultAdapter,
  type VaultKind,
} from './adapter'
import { buildTree, nameOf, parentPath, resolveDir, resolveFile } from './walk'

// One VaultAdapter implementation over a FileSystemDirectoryHandle. Both the
// File System Access API (real local folder) and OPFS (demo/fallback) expose
// that same handle type, so a single impl serves both.
export class HandleAdapter implements VaultAdapter {
  constructor(
    readonly root: FileSystemDirectoryHandle,
    readonly kind: VaultKind,
    readonly name: string,
    readonly vaultId: string,
  ) {}

  list(): Promise<TFolder> {
    return buildTree(this.root)
  }

  async read(path: string): Promise<ReadResult> {
    const file = await (await resolveFile(this.root, path)).getFile()
    return { content: await file.text(), stat: statOf(file) }
  }

  async readBinary(path: string): Promise<ReadBinaryResult> {
    const file = await (await resolveFile(this.root, path)).getFile()
    return { data: await file.arrayBuffer(), stat: statOf(file) }
  }

  async stat(path: string): Promise<FileStat | null> {
    try {
      return statOf(await (await resolveFile(this.root, path)).getFile())
    } catch {
      return null
    }
  }

  async write(
    path: string,
    content: string,
    expected?: FileStat,
    createParents = true,
  ): Promise<FileStat> {
    if (expected) {
      const current = await this.stat(path)
      if (!current || current.mtimeMs !== expected.mtimeMs || current.size !== expected.size) {
        throw new ConflictError(path, current ?? expected)
      }
    }
    const handle = await resolveFile(this.root, path, true, createParents)
    const writable = await handle.createWritable()
    await writable.write(content)
    await writable.close()
    return statOf(await handle.getFile())
  }

  async create(path: string, content: string): Promise<FileStat> {
    if (await this.exists(path)) throw new ExistsError(path)
    return this.write(path, content, undefined, false)
  }

  async createBinary(path: string, data: BinaryWriteData): Promise<FileStat> {
    if (await this.exists(path)) throw new ExistsError(path)
    return this.writeBinary(path, data, false)
  }

  async createFolder(path: string): Promise<void> {
    // Create only the leaf folder; its parent must already exist, so an
    // externally-deleted parent is never silently recreated (the recursive
    // resolveDir(create=true) path stays reserved for write/demo seeding).
    const parent = await resolveDir(this.root, parentPath(path))
    await parent.getDirectoryHandle(nameOf(path), { create: true })
  }

  async exists(path: string): Promise<boolean> {
    if ((await this.stat(path)) !== null) return true
    try {
      await resolveDir(this.root, path)
      return true
    } catch {
      return false
    }
  }

  async remove(path: string): Promise<void> {
    const parent = await resolveDir(this.root, parentPath(path))
    await parent.removeEntry(nameOf(path), { recursive: true })
  }

  async rename(from: string, to: string): Promise<void> {
    if (from === to) return
    if (to.startsWith(`${from}/`)) throw new Error(`Cannot move "${from}" into itself.`)
    if (await this.exists(to)) throw new ExistsError(to)
    if ((await this.stat(from)) !== null) {
      // File: FSA has no move, so copy bytes to the new path then drop the old.
      const { data } = await this.readBinary(from)
      await this.writeBinary(to, data)
      await this.remove(from)
      return
    }
    // Folder: recreate the whole subtree (including empty dirs), then drop the source.
    await this.copyDir(await resolveDir(this.root, from), to)
    await this.remove(from)
  }

  private async copyDir(dir: FileSystemDirectoryHandle, toPath: string): Promise<void> {
    await this.createFolder(toPath)
    for await (const entry of dir.values()) {
      const childTo = `${toPath}/${entry.name}`
      if (entry.kind === 'directory') {
        const sub = entry as FileSystemDirectoryHandle // narrowed by kind
        await this.copyDir(sub, childTo)
      } else {
        const file = entry as FileSystemFileHandle // narrowed by kind
        await this.writeBinary(childTo, await (await file.getFile()).arrayBuffer())
      }
    }
  }

  private async writeBinary(
    path: string,
    data: BinaryWriteData,
    createParents = true,
  ): Promise<FileStat> {
    const handle = await resolveFile(this.root, path, true, createParents)
    const writable = await handle.createWritable()
    await writable.write(data)
    await writable.close()
    return statOf(await handle.getFile())
  }
}

function statOf(file: File): FileStat {
  return { size: file.size, mtimeMs: file.lastModified }
}
