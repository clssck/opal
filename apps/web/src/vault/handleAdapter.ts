import type { FileStat } from '../types'
import {
  type BinaryWriteData,
  ConflictError,
  classifyMoveRecovery,
  type DiscoveryEvent,
  type DiscoveryOptions,
  ExistsError,
  type MoveEvidence,
  type MoveJournalV1,
  type MoveManifest,
  type MoveManifestFile,
  type MoveOptions,
  type MovePhase,
  type MoveProgress,
  type MoveRecoveryAction,
  type MoveRecoveryEvidence,
  type MoveResult,
  type ReadBinaryResult,
  type ReadResult,
  type VaultAdapter,
  type VaultKind,
} from './adapter'
import { digestFile, digestText } from './digest'
import { clearMoveJournal, saveMoveJournal } from './persist'
import { discover, joinPath, nameOf, parentPath, resolveDir, resolveFile } from './walk'

type MovableFileHandle = FileSystemFileHandle & {
  move?: (destination: FileSystemDirectoryHandle, name?: string) => Promise<void>
}
const fallbackDestinationLocks = new Map<string, Promise<void>>()

export const MOVE_MANIFEST_LIMITS = {
  maxFiles: 50_000,
  maxDirectories: 10_000,
  maxDepth: 64,
  maxBytes: 10 * 1024 * 1024 * 1024,
  maxDurationMs: 15_000,
  batchSize: 128,
} as const

class MoveManifestLimitError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MoveManifestLimitError'
  }
}

interface ManifestDeadline {
  readonly signal: AbortSignal
  readonly expiresAt: number
}

interface ManifestCaptureState {
  files: number
  directories: number
  bytes: number
  entriesSinceYield: number
}

async function withDestinationLock<T>(
  vaultId: string,
  path: string,
  signal: AbortSignal | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  abortIfRequested(signal)
  const name = `opal:move-destination:${encodeURIComponent(vaultId)}:${encodeURIComponent(path)}`
  if (typeof navigator !== 'undefined' && navigator.locks) {
    return navigator.locks.request(name, signal ? { signal } : {}, operation)
  }
  const previous = fallbackDestinationLocks.get(name) ?? Promise.resolve()
  const released = Promise.withResolvers<void>()
  const queued = previous.then(() => released.promise)
  fallbackDestinationLocks.set(name, queued)
  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal?.reason ?? new DOMException('Move aborted', 'AbortError'))
    signal?.addEventListener('abort', onAbort, { once: true })
  })
  try {
    await (signal ? Promise.race([previous, aborted]) : previous)
    abortIfRequested(signal)
    return await operation()
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    released.resolve()
    void queued
      .finally(() => {
        if (fallbackDestinationLocks.get(name) === queued) fallbackDestinationLocks.delete(name)
      })
      .catch(() => undefined)
  }
}

export function supportsNativeFileMove(
  kind: VaultKind,
  handle: FileSystemFileHandle,
): handle is MovableFileHandle & { move: NonNullable<MovableFileHandle['move']> } {
  return kind === 'opfs' && typeof (handle as MovableFileHandle).move === 'function'
}

function abortIfRequested(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted()
  throw new DOMException('Move aborted', 'AbortError')
}

function checkManifestDeadline(deadline: ManifestDeadline): void {
  abortIfRequested(deadline.signal)
  if (performance.now() <= deadline.expiresAt) return
  throw new MoveManifestLimitError('Move manifest inspection exceeded the time limit.')
}

async function withManifestDeadline<T>(
  signal: AbortSignal | undefined,
  operation: (deadline: ManifestDeadline) => Promise<T>,
): Promise<T> {
  abortIfRequested(signal)
  const controller = new AbortController()
  const forwardAbort = (): void => controller.abort(signal?.reason)
  signal?.addEventListener('abort', forwardAbort, { once: true })
  const deadline: ManifestDeadline = {
    signal: controller.signal,
    expiresAt: performance.now() + MOVE_MANIFEST_LIMITS.maxDurationMs,
  }
  const timeout = globalThis.setTimeout(
    () =>
      controller.abort(
        new MoveManifestLimitError('Move manifest inspection exceeded the time limit.'),
      ),
    MOVE_MANIFEST_LIMITS.maxDurationMs,
  )
  try {
    return await operation(deadline)
  } finally {
    globalThis.clearTimeout(timeout)
    signal?.removeEventListener('abort', forwardAbort)
  }
}

function pathDepth(path: string): number {
  return path === '' ? 0 : path.split('/').filter(Boolean).length
}

function assertManifestWithinLimits(manifest: MoveManifest): void {
  if (manifest.files.length > MOVE_MANIFEST_LIMITS.maxFiles) {
    throw new MoveManifestLimitError('Move manifest exceeds the file limit.')
  }
  if (manifest.directories.length > MOVE_MANIFEST_LIMITS.maxDirectories) {
    throw new MoveManifestLimitError('Move manifest exceeds the directory limit.')
  }
  let bytes = 0
  for (const directory of manifest.directories) {
    if (pathDepth(directory) > MOVE_MANIFEST_LIMITS.maxDepth) {
      throw new MoveManifestLimitError('Move manifest exceeds the path depth limit.')
    }
  }
  for (const file of manifest.files) {
    if (pathDepth(file.path) > MOVE_MANIFEST_LIMITS.maxDepth) {
      throw new MoveManifestLimitError('Move manifest exceeds the path depth limit.')
    }
    if (!Number.isSafeInteger(file.size) || file.size < 0) {
      throw new MoveManifestLimitError('Move manifest contains an invalid file size.')
    }
    bytes += file.size
    if (!Number.isSafeInteger(bytes) || bytes > MOVE_MANIFEST_LIMITS.maxBytes) {
      throw new MoveManifestLimitError('Move manifest exceeds the aggregate byte limit.')
    }
  }
  if (manifest.bytes !== bytes) {
    throw new MoveManifestLimitError('Move manifest has an invalid aggregate byte count.')
  }
}

async function manifestCheckpoint(
  deadline: ManifestDeadline,
  state: ManifestCaptureState,
): Promise<void> {
  checkManifestDeadline(deadline)
  state.entriesSinceYield++
  if (state.entriesSinceYield < MOVE_MANIFEST_LIMITS.batchSize) return
  state.entriesSinceYield = 0
  await new Promise<void>((resolve) => globalThis.setTimeout(resolve, 0))
  checkManifestDeadline(deadline)
}

// A missing entry, or a path segment of the wrong kind, is the only failure that
// proves the path is vacant.
function isAbsent(error: unknown): boolean {
  return (
    error instanceof DOMException &&
    (error.name === 'NotFoundError' || error.name === 'TypeMismatchError')
  )
}

function statOf(file: File): FileStat {
  return { size: file.size, mtimeMs: file.lastModified }
}

function manifestMatches(
  expected: MoveManifest,
  actual: MoveManifest,
  includeMtime: boolean,
): boolean {
  if (expected.sourceKind !== actual.sourceKind) return false
  if (expected.directories.length !== actual.directories.length) return false
  if (expected.files.length !== actual.files.length) return false
  for (let index = 0; index < expected.directories.length; index++) {
    if (expected.directories[index] !== actual.directories[index]) return false
  }
  for (let index = 0; index < expected.files.length; index++) {
    const left = expected.files[index]
    const right = actual.files[index]
    if (
      !left ||
      !right ||
      left.path !== right.path ||
      left.size !== right.size ||
      left.digest !== right.digest
    ) {
      return false
    }
    if (includeMtime && left.mtimeMs !== right.mtimeMs) return false
  }
  return true
}

// One journaled recovery attempt; `enter` persists each phase before its effects.
interface MoveRecoveryRun {
  readonly journal: MoveJournalV1
  readonly stagePath: string
  readonly options: MoveOptions
  readonly deadline: ManifestDeadline
  progress(phase: MovePhase, filesCopied?: number, bytesCopied?: number): MoveProgress
  enter(phase: MovePhase): Promise<void>
  cleanupStage(): Promise<void>
}

// One VaultAdapter implementation over a FileSystemDirectoryHandle. Both the
// File System Access API and OPFS expose that handle type.
export class HandleAdapter implements VaultAdapter {
  constructor(
    readonly root: FileSystemDirectoryHandle,
    readonly kind: VaultKind,
    readonly name: string,
    readonly vaultId: string,
  ) {}

  discover(options?: DiscoveryOptions): AsyncIterable<DiscoveryEvent> {
    return discover(this.root, options)
  }

  async read(path: string): Promise<ReadResult> {
    const file = await (await resolveFile(this.root, path)).getFile()
    const content = await file.text()
    return { content, stat: { ...statOf(file), textDigest: digestText(content) } }
  }

  async readBinary(path: string): Promise<ReadBinaryResult> {
    const file = await (await resolveFile(this.root, path)).getFile()
    return { data: await file.arrayBuffer(), stat: statOf(file) }
  }

  // Only a definite "no such file" answer means null; permission loss, a
  // disconnected handle or an unreadable entry must surface to the caller.
  async stat(path: string): Promise<FileStat | null> {
    try {
      return statOf(await (await resolveFile(this.root, path)).getFile())
    } catch (error) {
      if (isAbsent(error)) return null
      throw error
    }
  }

  async write(
    path: string,
    content: string,
    expected?: FileStat,
    createParents = true,
  ): Promise<FileStat> {
    let handle: FileSystemFileHandle
    try {
      handle = await resolveFile(this.root, path, !expected, !expected && createParents)
    } catch (error) {
      if (expected && isAbsent(error)) throw new ConflictError(path, expected)
      throw error
    }
    return this.commitFile(path, handle, content, expected)
  }

  async create(path: string, content: string): Promise<FileStat> {
    return this.createExclusive(path, content)
  }

  async createBinary(path: string, data: BinaryWriteData): Promise<FileStat> {
    return this.createExclusive(path, data)
  }

  // The handle API has no exclusive create: getFileHandle({ create }) returns an
  // existing file. Refuse any file that already has content, so a note created
  // by another process between the probe and the open is never overwritten.
  private async createExclusive(path: string, data: string | BinaryWriteData): Promise<FileStat> {
    if (await this.exists(path)) throw new ExistsError(path)
    const handle = await resolveFile(this.root, path, true, false)
    const initial = statOf(await handle.getFile())
    if (initial.size !== 0) throw new ExistsError(path)
    return this.commitFile(path, handle, data, initial)
  }

  private async commitFile(
    path: string,
    handle: FileSystemFileHandle,
    data: string | BinaryWriteData,
    expected?: FileStat,
  ): Promise<FileStat> {
    const writable = await handle.createWritable()
    try {
      await writable.write(data)
      // Writes are staged until close. Recheck the live path as late as the
      // handle API permits; it offers no atomic compare-and-swap.
      if (expected) {
        const current = expected.textDigest ? (await this.read(path)).stat : await this.stat(path)
        if (
          !current ||
          current.mtimeMs !== expected.mtimeMs ||
          current.size !== expected.size ||
          current.textDigest !== expected.textDigest
        )
          throw new ConflictError(path, current ?? expected)
      }
    } catch (error) {
      await writable.abort().catch(() => undefined)
      if (expected && isAbsent(error)) throw new ConflictError(path, expected)
      throw error
    }
    await writable.close()
    const stat = statOf(await handle.getFile())
    if (typeof data === 'string') stat.textDigest = digestText(data)
    return stat
  }

  async createFolder(path: string): Promise<void> {
    const parent = await resolveDir(this.root, parentPath(path))
    await parent.getDirectoryHandle(nameOf(path), { create: true })
  }

  async exists(path: string): Promise<boolean> {
    if ((await this.stat(path)) !== null) return true
    try {
      await resolveDir(this.root, path)
      return true
    } catch (error) {
      if (isAbsent(error)) return false
      throw error
    }
  }

  async remove(path: string): Promise<void> {
    const parent = await resolveDir(this.root, parentPath(path))
    await parent.removeEntry(nameOf(path), { recursive: true })
  }

  async move(from: string, to: string, options: MoveOptions = {}): Promise<MoveResult> {
    const id = crypto.randomUUID()
    if (from === to) {
      return { id, mode: 'staged', filesMoved: 0, directoriesMoved: 0, bytesMoved: 0 }
    }
    if (!from || !to) throw new Error('The vault root cannot be moved.')
    if (to.startsWith(`${from}/`)) throw new Error(`Cannot move "${from}" into itself.`)
    abortIfRequested(options.signal)
    if (await this.exists(to)) throw new ExistsError(to)
    await resolveDir(this.root, parentPath(to))

    const sourceFile = await this.resolveFileIfPresent(from)
    const manifest = await this.captureManifest(from, options.signal)
    const native = sourceFile && supportsNativeFileMove(this.kind, sourceFile)
    const stagePath = native ? null : `.opal-moves/${id}/payload`
    let journal: MoveJournalV1 = {
      version: 1,
      id,
      vaultId: this.vaultId,
      vaultKind: this.kind,
      from,
      to,
      stagePath,
      mode: native ? 'native' : 'staged',
      phase: 'preparing',
      manifest,
      createdAt: Date.now(),
    }
    await saveMoveJournal(journal)

    const progress = (phase: MovePhase, filesCopied = 0, bytesCopied = 0): MoveProgress => ({
      id,
      phase,
      filesCopied,
      totalFiles: manifest.files.length,
      bytesCopied,
      totalBytes: manifest.bytes,
    })
    const enter = async (phase: MovePhase): Promise<void> => {
      journal = { ...journal, phase }
      await saveMoveJournal(journal)
      options.onProgress?.(progress(phase))
      abortIfRequested(options.signal)
    }

    if (sourceFile && supportsNativeFileMove(this.kind, sourceFile)) {
      await enter('committing')
      if (await this.exists(to)) throw new ExistsError(to)
      const destination = await resolveDir(this.root, parentPath(to))
      // This runtime-gated operation is available only on OPFS file handles.
      // The browser call itself cannot be physically interrupted once started.
      await sourceFile.move(destination, nameOf(to))
      await enter('verifying-destination')
      const destinationManifest = await this.captureManifest(to, options.signal)
      if (!manifestMatches(manifest, destinationManifest, false)) {
        throw new Error('Native move destination verification failed.')
      }
      if (await this.exists(from)) throw new Error('Native move left the source in place.')
      await enter('completed')
      await clearMoveJournal(this.vaultId, id)
      return {
        id: journal.id,
        mode: journal.mode,
        filesMoved: manifest.files.length,
        directoriesMoved: manifest.directories.length,
        bytesMoved: manifest.bytes,
      }
    }

    if (!stagePath) throw new Error('Staged move is missing its staging path.')
    await enter('staging')
    await this.copyManifest(from, stagePath, manifest, options, (files, bytes) => {
      options.onProgress?.(progress('staging', files, bytes))
    })
    await enter('verifying-stage')
    const stagedManifest = await this.captureManifest(stagePath, options.signal)
    if (!manifestMatches(manifest, stagedManifest, false)) {
      throw new Error('Move staging verification failed.')
    }

    await enter('committing')
    await withDestinationLock(this.vaultId, to, options.signal, async () => {
      if (await this.exists(to)) throw new ExistsError(to)
      await this.copyManifest(
        stagePath,
        to,
        manifest,
        options,
        (files, bytes) => options.onProgress?.(progress('committing', files, bytes)),
        true,
      )
      await enter('verifying-destination')
      const destinationManifest = await this.captureManifest(to, options.signal)
      if (!manifestMatches(manifest, destinationManifest, false)) {
        throw new Error('Move destination verification failed.')
      }
      await enter('removing-source')
      const finalDestination = await this.captureManifest(to, options.signal)
      const currentSource = await this.captureManifest(from, options.signal)
      if (
        !manifestMatches(manifest, finalDestination, false) ||
        !manifestMatches(manifest, currentSource, true)
      ) {
        await enter('needs-recovery')
        throw new Error(
          'Move source changed or destination changed before source removal; both copies were preserved.',
        )
      }
      await this.remove(from)
    })
    await enter('cleanup')
    await this.remove(`.opal-moves/${id}`)
    await enter('completed')
    await clearMoveJournal(this.vaultId, id)
    return {
      id: journal.id,
      mode: journal.mode,
      filesMoved: manifest.files.length,
      directoriesMoved: manifest.directories.length,
      bytesMoved: manifest.bytes,
    }
  }

  async inspectMoveRecovery(
    journal: MoveJournalV1,
    signal?: AbortSignal,
  ): Promise<MoveRecoveryEvidence> {
    return withManifestDeadline(signal, (deadline) =>
      this.inspectMoveRecoveryWithinDeadline(journal, deadline),
    )
  }

  private async inspectMoveRecoveryWithinDeadline(
    journal: MoveJournalV1,
    deadline: ManifestDeadline,
  ): Promise<MoveRecoveryEvidence> {
    if (journal.vaultId !== this.vaultId || journal.vaultKind !== this.kind) {
      throw new Error('Move journal belongs to a different vault.')
    }
    assertManifestWithinLimits(journal.manifest)
    const source = await this.manifestEvidence(journal.from, journal.manifest, true, deadline)
    const destination = await this.manifestEvidence(
      journal.to,
      journal.manifest,
      false,
      deadline,
    )
    const stage = journal.stagePath
      ? await this.manifestEvidence(journal.stagePath, journal.manifest, false, deadline)
      : 'missing'
    return { source, destination, stage }
  }

  async recoverMove(
    persisted: MoveJournalV1,
    options: MoveOptions = {},
  ): Promise<MoveRecoveryAction> {
    return withManifestDeadline(options.signal, async (deadline) => {
      const boundedOptions = { ...options, signal: deadline.signal }
      const evidence = await this.inspectMoveRecoveryWithinDeadline(persisted, deadline)
      const action = classifyMoveRecovery(persisted, evidence)
      if (action === 'needs-recovery') return action

      const expectedStage = `.opal-moves/${persisted.id}/payload`
      if (
        persisted.mode === 'staged' &&
        action !== 'clear' &&
        persisted.stagePath !== expectedStage
      ) {
        throw new Error('Move journal has an invalid staging path.')
      }
      const run = this.moveRecoveryRun(persisted, expectedStage, boundedOptions, deadline)
      if (action === 'cleanup-stage') await run.cleanupStage()
      else if (action === 'finish-source-removal') await this.finishRecoveredSourceRemoval(run)
      else if (action === 'retry-native') await this.retryNativeMove(run)
      else if (action !== 'clear') await this.recommitStagedMove(run, action, evidence)
      if (!options.preserveJournalOnSuccess) await clearMoveJournal(this.vaultId, persisted.id)
      return action
    })
  }

  private moveRecoveryRun(
    persisted: MoveJournalV1,
    stagePath: string,
    options: MoveOptions,
    deadline: ManifestDeadline,
  ): MoveRecoveryRun {
    let journal = persisted
    const progress = (phase: MovePhase, filesCopied = 0, bytesCopied = 0): MoveProgress => ({
      id: persisted.id,
      phase,
      filesCopied,
      totalFiles: persisted.manifest.files.length,
      bytesCopied,
      totalBytes: persisted.manifest.bytes,
    })
    return {
      journal: persisted,
      stagePath,
      options,
      deadline,
      progress,
      enter: async (phase: MovePhase): Promise<void> => {
        journal = { ...journal, phase }
        await saveMoveJournal(journal)
        options.onProgress?.(progress(phase))
        abortIfRequested(options.signal)
      },
      cleanupStage: (): Promise<void> => this.remove(parentPath(stagePath)),
    }
  }

  private async finishRecoveredSourceRemoval(run: MoveRecoveryRun): Promise<void> {
    const { journal, options, deadline } = run
    await run.enter('removing-source')
    const destination = await this.captureManifest(journal.to, options.signal, deadline)
    const source = await this.captureManifest(journal.from, options.signal, deadline)
    if (
      !manifestMatches(journal.manifest, source, true) ||
      !manifestMatches(journal.manifest, destination, false)
    ) {
      await run.enter('needs-recovery')
      throw new Error('Move recovery evidence changed; both copies were preserved.')
    }
    await this.remove(journal.from)
    await run.enter('cleanup')
    await run.cleanupStage()
    await run.enter('completed')
  }

  private async retryNativeMove(run: MoveRecoveryRun): Promise<void> {
    const { journal, options } = run
    const source = await this.resolveFileIfPresent(journal.from)
    if (!source || !supportsNativeFileMove(this.kind, source)) {
      throw new Error('Native move capability is no longer available.')
    }
    await run.enter('committing')
    await withDestinationLock(this.vaultId, journal.to, options.signal, async () => {
      if (await this.exists(journal.to)) throw new ExistsError(journal.to)
      const destination = await resolveDir(this.root, parentPath(journal.to))
      await source.move(destination, nameOf(journal.to))
      await run.enter('verifying-destination')
      const actual = await this.captureManifest(journal.to, options.signal, run.deadline)
      if (!manifestMatches(journal.manifest, actual, false) || (await this.exists(journal.from))) {
        throw new Error('Native move retry verification failed.')
      }
    })
    await run.enter('completed')
  }

  private async recommitStagedMove(
    run: MoveRecoveryRun,
    action: 'resume-commit' | 'restart-staging',
    evidence: MoveRecoveryEvidence,
  ): Promise<void> {
    const { journal, options, stagePath } = run
    if (journal.stagePath !== stagePath) {
      throw new Error('Move journal has an invalid staging path.')
    }
    if (action === 'restart-staging') {
      if (evidence.stage === 'changed') await run.cleanupStage()
      await run.enter('staging')
      await this.copyManifest(journal.from, stagePath, journal.manifest, options, (files, bytes) =>
        options.onProgress?.(run.progress('staging', files, bytes)),
      )
      await run.enter('verifying-stage')
      const staged = await this.captureManifest(stagePath, options.signal, run.deadline)
      if (!manifestMatches(journal.manifest, staged, false)) {
        throw new Error('Recovered move staging verification failed.')
      }
    }

    await run.enter('committing')
    await withDestinationLock(this.vaultId, journal.to, options.signal, async () => {
      if (await this.exists(journal.to)) throw new ExistsError(journal.to)
      await this.copyManifest(
        stagePath,
        journal.to,
        journal.manifest,
        options,
        (files, bytes) => options.onProgress?.(run.progress('committing', files, bytes)),
        true,
      )
      await run.enter('verifying-destination')
      const destination = await this.captureManifest(journal.to, options.signal, run.deadline)
      if (!manifestMatches(journal.manifest, destination, false)) {
        throw new Error('Recovered move destination verification failed.')
      }
      await run.enter('removing-source')
      const finalDestination = await this.captureManifest(journal.to, options.signal, run.deadline)
      const source = await this.captureManifest(journal.from, options.signal, run.deadline)
      if (
        !manifestMatches(journal.manifest, finalDestination, false) ||
        !manifestMatches(journal.manifest, source, true)
      ) {
        await run.enter('needs-recovery')
        throw new Error('Recovered move evidence changed; both copies were preserved.')
      }
      await this.remove(journal.from)
    })
    await run.enter('cleanup')
    await run.cleanupStage()
    await run.enter('completed')
  }

  private async resolveFileIfPresent(path: string): Promise<FileSystemFileHandle | null> {
    try {
      return await resolveFile(this.root, path)
    } catch (error) {
      if (isAbsent(error)) return null
      throw error
    }
  }

  private async captureManifest(
    path: string,
    signal?: AbortSignal,
    deadline?: ManifestDeadline,
  ): Promise<MoveManifest> {
    if (!deadline) {
      return withManifestDeadline(signal, (bounded) =>
        this.captureManifest(path, bounded.signal, bounded),
      )
    }
    checkManifestDeadline(deadline)
    const state: ManifestCaptureState = {
      files: 0,
      directories: 0,
      bytes: 0,
      entriesSinceYield: 0,
    }
    const fileHandle = await this.resolveFileIfPresent(path)
    checkManifestDeadline(deadline)
    if (fileHandle) {
      const file = await fileHandle.getFile()
      checkManifestDeadline(deadline)
      state.files = 1
      state.bytes = file.size
      if (!Number.isSafeInteger(state.bytes) || state.bytes < 0) {
        throw new MoveManifestLimitError('Move manifest contains an invalid file size.')
      }
      if (state.bytes > MOVE_MANIFEST_LIMITS.maxBytes) {
        throw new MoveManifestLimitError('Move manifest exceeds the aggregate byte limit.')
      }
      return {
        sourceKind: 'file',
        directories: [],
        files: [
          {
            path: '',
            size: file.size,
            mtimeMs: file.lastModified,
            digest: await digestFile(file, deadline.signal),
          },
        ],
        bytes: file.size,
      }
    }

    const directory = await resolveDir(this.root, path)
    checkManifestDeadline(deadline)
    const directories: string[] = []
    const files: MoveManifestFile[] = []
    const visit = async (
      dir: FileSystemDirectoryHandle,
      relative: string,
      depth: number,
    ): Promise<void> => {
      checkManifestDeadline(deadline)
      if (depth > MOVE_MANIFEST_LIMITS.maxDepth) {
        throw new MoveManifestLimitError('Move manifest exceeds the path depth limit.')
      }
      state.directories++
      if (state.directories > MOVE_MANIFEST_LIMITS.maxDirectories) {
        throw new MoveManifestLimitError('Move manifest exceeds the directory limit.')
      }
      directories.push(relative)
      let entries: FileSystemHandle[] = []
      const processEntries = async (): Promise<void> => {
        entries.sort((left, right) =>
          left.name === right.name ? 0 : left.name < right.name ? -1 : 1,
        )
        for (const entry of entries) {
          checkManifestDeadline(deadline)
          const child = joinPath(relative, entry.name)
          const childDepth = depth + 1
          if (childDepth > MOVE_MANIFEST_LIMITS.maxDepth) {
            throw new MoveManifestLimitError('Move manifest exceeds the path depth limit.')
          }
          if (entry.kind === 'directory') {
            await visit(entry as FileSystemDirectoryHandle, child, childDepth)
          } else {
            state.files++
            if (state.files > MOVE_MANIFEST_LIMITS.maxFiles) {
              throw new MoveManifestLimitError('Move manifest exceeds the file limit.')
            }
            const file = await (entry as FileSystemFileHandle).getFile()
            checkManifestDeadline(deadline)
            if (!Number.isSafeInteger(file.size) || file.size < 0) {
              throw new MoveManifestLimitError('Move manifest contains an invalid file size.')
            }
            state.bytes += file.size
            if (!Number.isSafeInteger(state.bytes) || state.bytes > MOVE_MANIFEST_LIMITS.maxBytes) {
              throw new MoveManifestLimitError('Move manifest exceeds the aggregate byte limit.')
            }
            files.push({
              path: child,
              size: file.size,
              mtimeMs: file.lastModified,
              digest: await digestFile(file, deadline.signal),
            })
          }
          await manifestCheckpoint(deadline, state)
        }
        entries = []
      }
      for await (const entry of dir.values()) {
        checkManifestDeadline(deadline)
        entries.push(entry)
        if (entries.length === MOVE_MANIFEST_LIMITS.batchSize) await processEntries()
      }
      if (entries.length > 0) await processEntries()
    }
    await visit(directory, '', 0)
    directories.sort((left, right) => (left === right ? 0 : left < right ? -1 : 1))
    files.sort((left, right) =>
      left.path === right.path ? 0 : left.path < right.path ? -1 : 1,
    )
    return {
      sourceKind: 'folder',
      directories,
      files,
      bytes: state.bytes,
    }
  }

  private async manifestEvidence(
    path: string,
    manifest: MoveManifest,
    includeMtime: boolean,
    deadline: ManifestDeadline,
  ): Promise<MoveEvidence> {
    try {
      const actual = await this.captureManifest(path, deadline.signal, deadline)
      return manifestMatches(manifest, actual, includeMtime) ? 'matches' : 'changed'
    } catch (error) {
      if (deadline.signal.aborted || error instanceof MoveManifestLimitError) throw error
      if (error instanceof DOMException && error.name === 'NotFoundError') return 'missing'
      return 'unknown'
    }
  }

  private async copyManifest(
    sourceBase: string,
    targetBase: string,
    manifest: MoveManifest,
    options: MoveOptions,
    onChunk: (files: number, bytes: number) => void,
    exclusiveTarget = false,
  ): Promise<void> {
    if (manifest.sourceKind === 'folder') {
      await this.createManifestDirectories(targetBase, manifest, options.signal, exclusiveTarget)
    }
    let filesCopied = 0
    let bytesCopied = 0
    for (const item of manifest.files) {
      abortIfRequested(options.signal)
      const sourcePath =
        manifest.sourceKind === 'file' ? sourceBase : joinPath(sourceBase, item.path)
      const targetPath =
        manifest.sourceKind === 'file' ? targetBase : joinPath(targetBase, item.path)
      const source = await resolveFile(this.root, sourcePath)
      const target = await this.createCopyTarget(targetPath, exclusiveTarget)
      bytesCopied += await this.streamCopy(source, target, options.signal, (chunkBytes) => {
        onChunk(filesCopied, bytesCopied + chunkBytes)
      })
      filesCopied++
      onChunk(filesCopied, bytesCopied)
    }
  }

  private async createManifestDirectories(
    targetBase: string,
    manifest: MoveManifest,
    signal: AbortSignal | undefined,
    exclusiveTarget: boolean,
  ): Promise<void> {
    if (exclusiveTarget) {
      if (await this.exists(targetBase)) throw new ExistsError(targetBase)
      const root = await resolveDir(this.root, targetBase, true)
      if (!(await root.keys().next()).done) throw new ExistsError(targetBase)
    }
    for (const relative of manifest.directories) {
      abortIfRequested(signal)
      await resolveDir(this.root, joinPath(targetBase, relative), true)
    }
  }

  // An exclusive copy refuses to write into any file that already exists or has
  // content, so recovery can never overwrite a concurrent user file.
  private async createCopyTarget(
    targetPath: string,
    exclusiveTarget: boolean,
  ): Promise<FileSystemFileHandle> {
    if (exclusiveTarget && (await this.exists(targetPath))) throw new ExistsError(targetPath)
    const target = await resolveFile(this.root, targetPath, true)
    if (exclusiveTarget && (await target.getFile()).size !== 0) throw new ExistsError(targetPath)
    return target
  }

  private async streamCopy(
    source: FileSystemFileHandle,
    target: FileSystemFileHandle,
    signal: AbortSignal | undefined,
    onChunk: (bytes: number) => void,
  ): Promise<number> {
    const file = await source.getFile()
    const reader = file.stream().getReader()
    const writable = await target.createWritable()
    let copied = 0
    try {
      while (true) {
        abortIfRequested(signal)
        const next = await reader.read()
        abortIfRequested(signal)
        if (next.done) break
        await writable.write(next.value)
        copied += next.value.byteLength
        onChunk(copied)
      }
      await writable.close()
      return copied
    } catch (error) {
      await reader.cancel(error).catch(() => undefined)
      await writable.abort(error).catch(() => undefined)
      throw error
    }
  }
}
