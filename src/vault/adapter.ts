import type { FileStat, TFolder } from '../types'

export type VaultKind = 'fsa' | 'opfs'

export type BinaryWriteData = Blob | ArrayBuffer

export interface ReadResult {
  content: string
  stat: FileStat
}

export interface ReadBinaryResult {
  data: ArrayBuffer
  stat: FileStat
}

/** Thrown by write() when the file on disk changed since Opal last read it. */
export class ConflictError extends Error {
  constructor(
    readonly path: string,
    readonly disk: FileStat,
  ) {
    super(`"${path}" was modified outside Opal since you opened it.`)
    this.name = 'ConflictError'
  }
}

/** Thrown by create()/createBinary() when the target path already exists. */
export class ExistsError extends Error {
  constructor(readonly path: string) {
    super(`"${path}" already exists.`)
    this.name = 'ExistsError'
  }
}

// The storage contract Opal builds on. Two impls back it (FSA + OPFS), both via
// HandleAdapter. All methods take/return vault-relative paths (see types.ts).
export interface VaultAdapter {
  readonly kind: VaultKind
  readonly name: string
  /** Stable per-vault id for the persistent index cache. */
  readonly vaultId: string
  /** Root directory handle — passed to the metadata worker for off-thread indexing. */
  readonly root: FileSystemDirectoryHandle

  list(): Promise<TFolder>
  read(path: string): Promise<ReadResult>
  readBinary(path: string): Promise<ReadBinaryResult>
  /** Current stat, or null if the path does not exist. */
  stat(path: string): Promise<FileStat | null>
  /**
   * Overwrite a file (creating it if absent). If `expected` (the stat from when
   * Opal last read/wrote it) is given and the on-disk file differs — newer mtime
   * OR different size — throws ConflictError rather than clobbering an edit made
   * outside Opal (FSA exposes no file-watch events).
   */
  write(path: string, content: string, expected?: FileStat): Promise<FileStat>
  /** Create a binary file; throws ExistsError if it already exists. */
  createBinary(path: string, data: BinaryWriteData): Promise<FileStat>
  /** Create a new text file; throws ExistsError if it already exists. */
  create(path: string, content: string): Promise<FileStat>
  createFolder(path: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  /** Remove a file or folder (folders recursively). */
  remove(path: string): Promise<void>
  exists(path: string): Promise<boolean>
}
