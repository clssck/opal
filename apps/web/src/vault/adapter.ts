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

interface MoveRecoveryRule {
  mode: MoveJournalV1['mode']
  source: MoveEvidence
  destination: MoveEvidence
  /** Omitted when the staging area is irrelevant to the decision. */
  stage?: MoveEvidence
  phases: readonly MovePhase[]
  action: Exclude<MoveRecoveryAction, 'needs-recovery'>
}

// First matching rule wins; any other evidence/phase combination needs a human.
const MOVE_RECOVERY_RULES: readonly MoveRecoveryRule[] = [
  {
    mode: 'native',
    source: 'missing',
    destination: 'matches',
    phases: ['committing', 'verifying-destination', 'completed'],
    action: 'clear',
  },
  {
    mode: 'native',
    source: 'matches',
    destination: 'missing',
    stage: 'missing',
    phases: ['preparing', 'committing'],
    action: 'retry-native',
  },
  {
    mode: 'staged',
    source: 'missing',
    destination: 'matches',
    stage: 'matches',
    phases: ['removing-source', 'cleanup', 'completed'],
    action: 'cleanup-stage',
  },
  {
    mode: 'staged',
    source: 'missing',
    destination: 'matches',
    stage: 'missing',
    phases: ['cleanup', 'completed'],
    action: 'clear',
  },
  {
    mode: 'staged',
    source: 'matches',
    destination: 'matches',
    stage: 'matches',
    phases: ['committing', 'verifying-destination', 'removing-source'],
    action: 'finish-source-removal',
  },
  {
    mode: 'staged',
    source: 'matches',
    destination: 'missing',
    stage: 'matches',
    phases: ['staging', 'verifying-stage', 'committing', 'verifying-destination'],
    action: 'resume-commit',
  },
  {
    mode: 'staged',
    source: 'matches',
    destination: 'missing',
    stage: 'changed',
    phases: ['staging'],
    action: 'restart-staging',
  },
  {
    mode: 'staged',
    source: 'matches',
    destination: 'missing',
    stage: 'missing',
    phases: ['preparing', 'staging'],
    action: 'restart-staging',
  },
]

export function classifyMoveRecovery(
  journal: MoveJournalV1,
  evidence: MoveRecoveryEvidence,
): MoveRecoveryAction {
  const rule = MOVE_RECOVERY_RULES.find(
    (candidate) =>
      candidate.mode === journal.mode &&
      candidate.source === evidence.source &&
      candidate.destination === evidence.destination &&
      (candidate.stage === undefined || candidate.stage === evidence.stage) &&
      candidate.phases.includes(journal.phase),
  )
  return rule?.action ?? 'needs-recovery'
}

export interface ReadResult {
  content: string
  stat: FileStat
}

export interface ReadBinaryResult {
  data: ArrayBuffer
  stat: FileStat
}

/** Thrown when a folder is too large or too deep to verify a move of it. */
export class MoveManifestLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoveManifestLimitError'
  }
}
export interface ReadBinaryOptions {
  /** Refuse the file before materializing it when its current size exceeds this bound. */
  maxBytes?: number
  /** Cancel a streaming read when its owner is superseded. */
  signal?: AbortSignal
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
  readBinary(path: string, options?: ReadBinaryOptions): Promise<ReadBinaryResult>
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
