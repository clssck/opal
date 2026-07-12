import type { FileStat, TFolder } from '../types'

export type VaultKind = 'fsa' | 'opfs'

export type BinaryWriteData = Blob | ArrayBuffer

export interface DiscoveredEntry {
  kind: 'file' | 'folder'
  path: string
  name: string
  handle: FileSystemFileHandle | FileSystemDirectoryHandle
}

export type DiscoveryEvent =
  | { type: 'root'; root: TFolder; scanned: 0 }
  | { type: 'entries'; parentPath: string; entries: readonly DiscoveredEntry[]; scanned: number }
  | { type: 'complete'; scanned: number }

export interface DiscoveryOptions {
  signal?: AbortSignal
  /** Maximum direct entries in an `entries` event. */
  batchSize?: number
  /**
   * Deterministic sorting buffers one directory at a time. Reject a directory
   * wider than this explicit bound before emitting a partial, unsorted result.
   * Defaults to 100,000.
   */
  maxBufferedEntriesPerDirectory?: number
}

export type MovePhase =
  | 'preparing'
  | 'staging'
  | 'verifying-stage'
  | 'committing'
  | 'verifying-destination'
  | 'removing-source'
  | 'cleanup'
  | 'completed'
  | 'needs-recovery'

export interface MoveManifestFile {
  /** Path relative to the moved root; empty for a moved file. */
  path: string
  size: number
  mtimeMs: number
  /** Streaming SHA-256 of the file bytes. */
  digest: string
}

export interface MoveManifest {
  sourceKind: 'file' | 'folder'
  /** Relative directory paths, including "" for a folder root. */
  directories: readonly string[]
  files: readonly MoveManifestFile[]
  bytes: number
}

export interface MoveJournalV1 {
  version: 1
  id: string
  vaultId: string
  vaultKind: VaultKind
  from: string
  to: string
  stagePath: string | null
  mode: 'native' | 'staged'
  phase: MovePhase
  manifest: MoveManifest
  createdAt: number
}

export interface MoveProgress {
  id: string
  phase: MovePhase
  filesCopied: number
  totalFiles: number
  bytesCopied: number
  totalBytes: number
}

export interface MoveOptions {
  signal?: AbortSignal
  onProgress?: (progress: MoveProgress) => void
  /** Recovery-only: leave the completed journal until the caller durably reconciles workspace state. */
  preserveJournalOnSuccess?: boolean
}

export interface MoveResult {
  id: string
  mode: 'native' | 'staged'
  filesMoved: number
  directoriesMoved: number
  bytesMoved: number
}

export type MoveEvidence = 'missing' | 'matches' | 'changed' | 'unknown'

export interface MoveRecoveryEvidence {
  source: MoveEvidence
  destination: MoveEvidence
  stage: MoveEvidence
}

export type MoveRecoveryAction =
  | 'clear'
  | 'cleanup-stage'
  | 'finish-source-removal'
  | 'resume-commit'
  | 'restart-staging'
  | 'retry-native'
  | 'needs-recovery'

export function classifyMoveRecovery(
  journal: MoveJournalV1,
  evidence: MoveRecoveryEvidence,
): MoveRecoveryAction {
  if (journal.mode === 'native') {
    if (
      evidence.destination === 'matches' &&
      evidence.source === 'missing' &&
      (journal.phase === 'committing' ||
        journal.phase === 'verifying-destination' ||
        journal.phase === 'completed')
    ) {
      return 'clear'
    }
    if (
      evidence.destination === 'missing' &&
      evidence.source === 'matches' &&
      evidence.stage === 'missing' &&
      (journal.phase === 'preparing' || journal.phase === 'committing')
    ) {
      return 'retry-native'
    }
    return 'needs-recovery'
  }

  if (evidence.destination === 'matches') {
    if (
      evidence.source === 'missing' &&
      evidence.stage === 'matches' &&
      (journal.phase === 'removing-source' ||
        journal.phase === 'cleanup' ||
        journal.phase === 'completed')
    ) {
      return 'cleanup-stage'
    }
    if (
      evidence.source === 'missing' &&
      evidence.stage === 'missing' &&
      (journal.phase === 'cleanup' || journal.phase === 'completed')
    ) {
      return 'clear'
    }
    if (
      evidence.source === 'matches' &&
      evidence.stage === 'matches' &&
      (journal.phase === 'committing' ||
        journal.phase === 'verifying-destination' ||
        journal.phase === 'removing-source')
    ) {
      return 'finish-source-removal'
    }
    return 'needs-recovery'
  }
  if (evidence.destination !== 'missing' || evidence.source !== 'matches') {
    return 'needs-recovery'
  }
  if (
    evidence.stage === 'matches' &&
    (journal.phase === 'staging' ||
      journal.phase === 'verifying-stage' ||
      journal.phase === 'committing' ||
      journal.phase === 'verifying-destination')
  ) {
    return 'resume-commit'
  }
  if (evidence.stage === 'changed' && journal.phase === 'staging') {
    return 'restart-staging'
  }
  if (
    evidence.stage === 'missing' &&
    (journal.phase === 'preparing' || journal.phase === 'staging')
  ) {
    return 'restart-staging'
  }
  return 'needs-recovery'
}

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

  /** Stream the canonical vault tree in parent-before-child batches. */
  discover(options?: DiscoveryOptions): AsyncIterable<DiscoveryEvent>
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
  move(from: string, to: string, options?: MoveOptions): Promise<MoveResult>
  inspectMoveRecovery(journal: MoveJournalV1, signal?: AbortSignal): Promise<MoveRecoveryEvidence>
  recoverMove(journal: MoveJournalV1, options?: MoveOptions): Promise<MoveRecoveryAction>
  /** Remove a file or folder (folders recursively). */
  remove(path: string): Promise<void>
  exists(path: string): Promise<boolean>
}
