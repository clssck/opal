import { emptyCanvas, parseCanvas, serializeCanvas } from '@opal/canvas-ui/file'
import { EditorState, type TransactionSpec } from '@codemirror/state'
import { localDay, readPlannerSettings } from '@opal/core/planner/model'
import { editTask, parseTasks, type TaskItem } from '@opal/core/tasks'
import { createEffect, createRoot, flush } from 'solid-js'
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import { resolveLink } from '../src/metadata/resolve'
import { taskStatusMenuTarget } from '../src/taskStatusMenu'
import { openableFilesForTree, resolveIndexForTree } from '../src/tree'
import type { FileStat } from '../src/types'
import {
  ConflictError,
  MoveManifestLimitError,
  type BinaryWriteData,
  type DiscoveryEvent,
  type MoveJournalV1,
  type MoveOptions,
  type MoveRecoveryAction,
  type MoveRecoveryEvidence,
  type MoveResult,
  type ReadBinaryResult,
  type ReadResult,
  type VaultAdapter,
  type VaultKind,
} from '../src/vault/adapter'
import { DEMO_NOTES, DEMO_VAULT_DIR, DEMO_VAULT_ID } from '../src/vault/demo'
import { HandleAdapter } from '../src/vault/handleAdapter'
import { loadVaultSession, VaultSessionPersistence } from '../src/workspace/persist'
import {
  createEmptyVaultSession,
  parseVaultSession,
  type VaultSessionEnvelope,
} from '../src/workspace/types'
import { MemoryFileSystem } from './fixtures/filesystem'

const persistence = vi.hoisted(() => ({
  sessions: new Map<string, VaultSessionEnvelope>(),
  clear: vi.fn(async (vaultId: string) => {
    persistence.sessions.delete(vaultId)
  }),
  saveError: null as Error | null,
  saveGate: null as { started: Deferred<void>; finish: Deferred<void> } | null,
  journals: [] as MoveJournalV1[],
  clearMoveJournals: vi.fn(async (vaultId: string) => {
    persistence.journals = persistence.journals.filter((journal) => journal.vaultId !== vaultId)
    await persistence.journalClearGate?.promise
  }),
  journalClearGate: null as {
    promise: Promise<void>
    resolve(): void
  } | null,
  clearPersistedVault: vi.fn(async () => undefined),
}))

interface MetadataInitAttempt {
  promise: Promise<{ count: number }>
  resolve(value: { count: number }): void
  reject(error: unknown): void
}

interface MetadataClientDouble {
  readonly initAttempts: MetadataInitAttempt[]
  readonly init: () => Promise<{ count: number }>
  readonly pause: () => Promise<void>
  readonly resume: () => Promise<void>
  readonly search: (query: string) => Promise<Array<{ path: string }>>
  readonly tasks: Mock<() => Promise<TaskItem[]>>
  readonly dispose: () => void
}

const ownershipTest = vi.hoisted(() => ({
  gate: null as {
    promise: Promise<void>
    resolve(): void
  } | null,
  current: null as {
    acquire(): Promise<void>
    release(): Promise<void>
  } | null,
}))

const metadataTest = vi.hoisted(() => ({
  holdInit: false,
  instances: [] as MetadataClientDouble[],
}))

const templateUI = vi.hoisted(() => ({
  configureTemplates: vi.fn(),
  chooseTemplate: vi.fn(),
  promptTemplate: vi.fn(),
}))
vi.mock('@opal/core/template-ui', () => templateUI)

const activeEditor = vi.hoisted(() => vi.fn())
vi.mock('../src/plugins/editor', () => ({ activeEditor }))

vi.mock(import('../src/workspace/persist'), async (original) => ({
  ...(await original()),
  loadVaultSession: vi.fn(async (vaultId: string) => {
    const value = persistence.sessions.get(vaultId)
    return value ? structuredClone(value) : null
  }),
  saveVaultSession: vi.fn(async (vaultId: string, value: VaultSessionEnvelope) => {
    if (persistence.saveError) throw persistence.saveError
    if (persistence.saveGate) {
      persistence.saveGate.started.resolve()
      await persistence.saveGate.finish.promise
    }
    persistence.sessions.set(vaultId, structuredClone(value))
  }),
  clearVaultSession: persistence.clear,
}))

vi.mock('../src/vault/persist', () => ({
  clearPersistedVault: persistence.clearPersistedVault,
  loadMoveJournals: vi.fn(async (vaultId: string) =>
    persistence.journals.filter((journal) => journal.vaultId === vaultId),
  ),
  saveMoveJournal: vi.fn(async (journal: MoveJournalV1) => {
    const index = persistence.journals.findIndex(
      (entry) => entry.id === journal.id && entry.vaultId === journal.vaultId,
    )
    const snapshot = structuredClone(journal)
    if (index < 0) persistence.journals.push(snapshot)
    else persistence.journals[index] = snapshot
  }),
  clearMoveJournal: vi.fn(async (vaultId: string, id: string) => {
    persistence.journals = persistence.journals.filter(
      (journal) => journal.vaultId !== vaultId || journal.id !== id,
    )
  }),
  clearMoveJournals: persistence.clearMoveJournals,
}))

vi.mock('../src/vault/ownership', () => ({
  createVaultOwnership: (
    _vaultId: string,
    hooks: {
      onAcquire(signal: AbortSignal): Promise<void>
      onRelease(): Promise<void>
      onChange?(active: boolean): void
    },
  ) => {
    let active = false
    let holding = false
    let acquiring: Promise<void> | null = null
    const whenActive = (): Promise<void> => {
      if (active) return Promise.resolve()
      if (acquiring) return acquiring
      const run = (async () => {
        await ownershipTest.gate?.promise
        holding = true
        await hooks.onAcquire(new AbortController().signal)
        active = true
        hooks.onChange?.(true)
      })()
      const pending = run.finally(() => {
        if (acquiring === pending) acquiring = null
      })
      acquiring = pending
      return pending
    }
    const release = async (): Promise<void> => {
      if (!active) return
      await hooks.onRelease()
      holding = false
      active = false
      hooks.onChange?.(false)
    }
    const controls = { acquire: whenActive, release }
    ownershipTest.current = controls
    return {
      start: () => void whenActive(),
      whenActive,
      isActive: () => active,
      holdsLock: () => holding,
      dispose: () => {
        active = false
        hooks.onChange?.(false)
        if (ownershipTest.current === controls) ownershipTest.current = null
      },
    }
  },
}))

vi.mock('../src/metadata', () => {
  class MetadataClientError extends Error {
    constructor(
      readonly code: string,
      message: string,
    ) {
      super(message)
    }
  }
  class MetadataClient implements MetadataClientDouble {
    readonly initAttempts: MetadataInitAttempt[] = []
    private initialized = false

    constructor() {
      metadataTest.instances.push(this)
    }

    init = vi.fn(async () => {
      if (!metadataTest.holdInit) {
        this.initialized = true
        return { count: 0 }
      }
      const attempt = Promise.withResolvers<{ count: number }>()
      this.initAttempts.push(attempt)
      const result = await attempt.promise
      this.initialized = true
      return result
    })
    pause = vi.fn(async () => {
      if (this.initialized) return
      this.initAttempts
        .at(-1)
        ?.reject(new MetadataClientError('cancelled', 'Metadata initialization was cancelled.'))
    })
    resume = vi.fn(async () => undefined)
    search = vi.fn(async (_query: string) => (this.initialized ? [{ path: 'note.md' }] : []))
    tasks = vi.fn<() => Promise<TaskItem[]>>(async () => [])
    update = vi.fn(async () => undefined)
    remove = vi.fn(async () => undefined)
    rename = vi.fn(async () => undefined)
    purgeLocalIndexes = vi.fn(async () => undefined)
    warmWordModel = vi.fn(async () => undefined)
    onProgress = vi.fn()
    onChange = vi.fn()
    onTerminalError = vi.fn()
    dispose = vi.fn(() => {
      this.initialized = false
    })
  }
  return { MetadataClient, MetadataClientError }
})

vi.hoisted(() => {
  const attrs = new Map<string, string>()
  const storage = new Map<string, string>()
  const style = { setProperty: vi.fn(), removeProperty: vi.fn() }
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      hidden: false,
      documentElement: {
        style,
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => attrs.set(name, value),
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  })
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      innerWidth: 1200,
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    },
  })
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: vi.fn(() => 0),
  })
})

import {
  activateWorkspaceTab,
  activeDocument,
  activePath,
  activeTab,
  applyManualMerge,
  closePane,
  closeTab,
  commitCreatedFiles,
  configureFolderTemplates,
  createCanvas,
  createFolder,
  createFolderNote,
  createNote,
  cycleWorkspaceTab,
  deleteEntry,
  documentForPath,
  flushPendingDrafts,
  flushPendingSave,
  flushPendingSaveAsync,
  flushSessionPersistence,
  installUnsavedChangesGuard,
  forgetVaultOnThisDevice,
  cancelMove,
  freezeEditorMutations,
  getMetadata,
  getTaskPlanner,
  insertTemplate,
  MAX_DRAFT_BYTES,
  moveWorkspaceTab,
  openCreator,
  openFile,
  openSnippetsFile,
  openVault,
  overwriteConflict,
  paneTabs,
  readNoteForExport,
  rebuildWaypointMembership,
  refreshWaypointsFor,
  reloadFromDisk,
  renameEntry,
  reopenClosedTab,
  requestProjectFolder,
  requestTemplatedNote,
  resolveMoveRecovery,
  restartVaultDiscovery,
  retryMetadata,
  save,
  setDocContent,
  setLeftWidth,
  setMode,
  setRightTab,
  setRightWidth,
  setSetting,
  setTaskStatusAt,
  showVaultSelector,
  splitPane,
  state,
  switchToDemoVault,
  syncSidebarVisibilityForViewport,
  toggleDataviewTask,
  toggleFolder,
  toggleLeft,
  toggleRight,
  toggleTaskAt,
  unfreezeEditorMutations,
  updateWaypoint,
  useRecoveredDraft,
  vaultTree,
} from '../src/store'

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
  reject(error: unknown): void
}

function deferred<T>(): Deferred<T> {
  return Promise.withResolvers<T>()
}

class TestVault implements VaultAdapter {
  readonly root = {} as FileSystemDirectoryHandle
  readonly files = new Map<string, { content: string; stat: FileStat }>()
  readonly writes: Array<{ path: string; content: string }> = []
  readonly readCounts = new Map<string, number>()
  readonly pendingReads = new Map<string, Deferred<ReadResult>[]>()
  readonly deferredReadPaths = new Set<string>()
  readonly discoveryGates: Deferred<void>[] = []
  readonly discoverySignals: AbortSignal[] = []
  deferDiscoveryAfterRoot = false
  pendingWrite: Deferred<FileStat> | null = null
  writeStarted: Promise<void> | null = null
  private writeStartedResolve: (() => void) | null = null
  writeError: Error | null = null
  moveGate: Deferred<void> | null = null
  moveStarted: Promise<void> | null = null
  removeGate: Deferred<void> | null = null
  removeStarted: Promise<void> | null = null
  private moveStartedResolve: (() => void) | null = null
  private removeStartedResolve: (() => void) | null = null
  recoveryEvidence: MoveRecoveryEvidence = {
    source: 'missing',
    destination: 'matches',
    stage: 'missing',
  }
  recoverResult: MoveRecoveryAction = 'clear'
  inspectionError: Error | null = null
  probeError: Error | null = null

  readonly kind: VaultKind
  readonly name: string

  constructor(
    readonly vaultId: string,
    kind: VaultKind = 'opfs',
    name = 'test-vault',
  ) {
    this.kind = kind
    this.name = name
  }

  async *discover(options?: { signal?: AbortSignal }): AsyncIterable<DiscoveryEvent> {
    options?.signal?.throwIfAborted()
    yield {
      type: 'root',
      root: { kind: 'folder', path: '', name: this.name, children: [] },
      scanned: 0,
    }
    if (options?.signal) this.discoverySignals.push(options.signal)
    if (this.deferDiscoveryAfterRoot) {
      const gate = deferred<void>()
      this.discoveryGates.push(gate)
      await gate.promise
    }
    const entries = [...this.files.keys()]
      .sort((left, right) => left.localeCompare(right, 'en'))
      .map((path) => ({
        kind: 'file' as const,
        path,
        name: path,
        handle: {} as FileSystemFileHandle,
      }))
    options?.signal?.throwIfAborted()
    if (entries.length > 0)
      yield { type: 'entries', parentPath: '', entries, scanned: entries.length }
    yield { type: 'complete', scanned: entries.length }
  }

  read(path: string): Promise<ReadResult> {
    this.readCounts.set(path, (this.readCounts.get(path) ?? 0) + 1)
    if (this.deferredReadPaths.has(path)) {
      const pending = deferred<ReadResult>()
      const queue = this.pendingReads.get(path) ?? []
      queue.push(pending)
      this.pendingReads.set(path, queue)
      return pending.promise
    }
    const file = this.files.get(path)
    return file
      ? Promise.resolve({ content: file.content, stat: file.stat })
      : Promise.reject(new DOMException('Missing', 'NotFoundError'))
  }

  resolveRead(path: string): void {
    const pending = this.pendingReads.get(path)?.shift()
    const file = this.files.get(path)
    if (!pending || !file) throw new Error(`No pending read for ${path}`)
    pending.resolve({ content: file.content, stat: file.stat })
  }

  rejectRead(path: string, error: unknown): void {
    const pending = this.pendingReads.get(path)?.shift()
    if (!pending) throw new Error(`No pending read for ${path}`)
    pending.reject(error)
  }

  async readBinary(): Promise<ReadBinaryResult> {
    throw new Error('not needed')
  }

  async stat(path: string): Promise<FileStat | null> {
    if (this.probeError) throw this.probeError
    return this.files.get(path)?.stat ?? null
  }

  async write(path: string, content: string): Promise<FileStat> {
    this.writes.push({ path, content })
    if (this.writeError) throw this.writeError
    if (this.pendingWrite) {
      this.writeStartedResolve?.()
      const stat = await this.pendingWrite.promise
      this.files.set(path, { content, stat })
      return stat
    }
    const stat = statFor(content, (this.files.get(path)?.stat.mtimeMs ?? 0) + 1)
    this.files.set(path, { content, stat })
    return stat
  }

  deferNextWrite(): void {
    this.pendingWrite = deferred<FileStat>()
    const started = Promise.withResolvers<void>()
    this.writeStarted = started.promise
    this.writeStartedResolve = started.resolve
  }

  resolveWrite(stat: FileStat): void {
    this.pendingWrite?.resolve(stat)
    this.pendingWrite = null
  }

  async create(path: string, content: string): Promise<FileStat> {
    const stat = statFor(content, 1)
    this.files.set(path, { content, stat })
    return stat
  }

  async createBinary(_path: string, _data: BinaryWriteData): Promise<FileStat> {
    throw new Error('not needed')
  }

  async createFolder(): Promise<void> {}

  async move(from: string, to: string, options: MoveOptions = {}): Promise<MoveResult> {
    if (this.moveGate) {
      this.moveStartedResolve?.()
      await this.moveGate.promise
    }
    options.signal?.throwIfAborted()
    const file = this.files.get(from)
    if (file) {
      this.files.delete(from)
      this.files.set(to, file)
    }
    return {
      id: 'test-move',
      mode: 'staged',
      filesMoved: file ? 1 : 0,
      directoriesMoved: 0,
      bytesMoved: file?.stat.size ?? 0,
    }
  }

  deferMove(): void {
    this.moveGate = deferred<void>()
    const started = Promise.withResolvers<void>()
    this.moveStarted = started.promise
    this.moveStartedResolve = started.resolve
  }

  rejectMove(error: unknown): void {
    this.moveGate?.reject(error)
    this.moveGate = null
  }

  async inspectMoveRecovery(
    _journal: MoveJournalV1,
    signal?: AbortSignal,
  ): Promise<MoveRecoveryEvidence> {
    signal?.throwIfAborted()
    if (this.inspectionError) throw this.inspectionError
    return this.recoveryEvidence
  }

  async recoverMove(
    journal: MoveJournalV1,
    options: MoveOptions = {},
  ): Promise<MoveRecoveryAction> {
    if (this.recoverResult === 'needs-recovery') return this.recoverResult
    if (!options.preserveJournalOnSuccess) {
      persistence.journals = persistence.journals.filter((candidate) => candidate.id !== journal.id)
    }
    return 'clear'
  }

  async remove(path: string): Promise<void> {
    if (this.removeGate) {
      this.removeStartedResolve?.()
      await this.removeGate.promise
    }
    for (const candidate of [...this.files.keys()]) {
      if (candidate === path || candidate.startsWith(`${path}/`)) this.files.delete(candidate)
    }
  }
  resolveRemove(): void {
    this.removeGate?.resolve()
    this.removeGate = null
  }

  deferRemove(): void {
    this.removeGate = deferred<void>()
    const started = Promise.withResolvers<void>()
    this.removeStarted = started.promise
    this.removeStartedResolve = started.resolve
  }

  rejectRemove(error: unknown): void {
    this.removeGate?.reject(error)
    this.removeGate = null
  }

  async exists(path: string): Promise<boolean> {
    if (this.probeError) throw this.probeError
    return this.files.has(path)
  }
}
class WaypointVault extends TestVault {
  override async *discover(options?: { signal?: AbortSignal }): AsyncIterable<DiscoveryEvent> {
    options?.signal?.throwIfAborted()
    if (options?.signal) this.discoverySignals.push(options.signal)
    const folderHandle = {} as FileSystemDirectoryHandle
    const fileHandle = {} as FileSystemFileHandle
    yield {
      type: 'root',
      root: { kind: 'folder', path: '', name: this.name, children: [] },
      scanned: 0,
    }
    yield {
      type: 'entries',
      parentPath: '',
      entries: [{ kind: 'folder', path: 'Area', name: 'Area', handle: folderHandle }],
      scanned: 1,
    }
    yield {
      type: 'entries',
      parentPath: 'Area',
      entries: [
        { kind: 'file', path: 'Area/Area.md', name: 'Area.md', handle: fileHandle },
        { kind: 'folder', path: 'Area/Child', name: 'Child', handle: folderHandle },
      ],
      scanned: 3,
    }
    yield {
      type: 'entries',
      parentPath: 'Area/Child',
      entries: [
        {
          kind: 'file',
          path: 'Area/Child/Child.md',
          name: 'Child.md',
          handle: fileHandle,
        },
      ],
      scanned: 4,
    }
    yield { type: 'complete', scanned: 4 }
  }
}

function statFor(content: string, mtimeMs: number): FileStat {
  return { size: content.length, mtimeMs }
}

function boardWithGrid(grid: number): string {
  const scene = parseCanvas(emptyCanvas())
  scene.settings.grid = grid
  return serializeCanvas(scene)
}
function completedMoveJournal(vaultId: string, from: string, to: string): MoveJournalV1 {
  return {
    version: 1,
    id: 'completed-move',
    vaultId,
    vaultKind: 'opfs',
    from,
    to,
    stagePath: '.opal-moves/completed-move/payload',
    mode: 'staged',
    phase: 'completed',
    manifest: {
      sourceKind: 'file',
      directories: [],
      files: [{ path: '', size: 4, mtimeMs: 1, digest: 'digest' }],
      bytes: 4,
    },
    createdAt: 1,
  }
}

function restoredSession(
  vaultId: string,
  diskPath: string,
  diskStat: FileStat,
): VaultSessionEnvelope {
  return {
    version: 3,
    vaultId,
    preferences: {
      expandedFolders: [],
      sidebar: { leftOpen: true, rightOpen: true, leftWidth: 280, rightWidth: 320 },
      viewMode: 'live',
    },
    workspace: {
      activeGroupId: 'main',
      layout: { kind: 'pane', groupId: 'main' },
      groups: [
        {
          id: 'main',
          activeTabId: 'tab-main',
          tabs: [
            {
              id: 'tab-main',
              path: diskPath,
              pinned: true,
              preview: false,
              lastActiveAt: 1,
              view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
            },
          ],
        },
      ],
      documents: {
        [diskPath]: {
          path: diskPath,
          content: '',
          revision: 0,
          savedRevision: 0,
          baseStat: diskStat,
          conflict: null,
        },
      },
    },
    drafts: {},
  }
}

async function emptyVault(vaultId: string): Promise<TestVault> {
  const adapter = new TestVault(vaultId)
  await openVault(adapter)
  return adapter
}

async function startHeldMetadata(vaultId: string): Promise<MetadataClientDouble> {
  metadataTest.holdInit = true
  await emptyVault(vaultId)
  expect(await createNote('', 'note')).toBe(true)
  const afterPaint = vi.mocked(requestAnimationFrame).mock.calls.at(-1)?.[0]
  expect(afterPaint).toBeTypeOf('function')
  afterPaint?.(0)
  await vi.waitFor(() => expect(metadataTest.instances).toHaveLength(1))
  const client = metadataTest.instances[0]
  await vi.waitFor(() => expect(client.init).toHaveBeenCalledTimes(1))
  return client
}

describe('persisted workspace continuity store', () => {
  beforeEach(() => {
    unfreezeEditorMutations()
    persistence.journals = []
    persistence.sessions.clear()
    persistence.clearMoveJournals.mockClear()
    persistence.journalClearGate = null
    ownershipTest.gate = null
    ownershipTest.current = null
    metadataTest.holdInit = false
    metadataTest.instances.length = 0
    persistence.saveError = null
    persistence.saveGate = null
    persistence.clear.mockClear()
    templateUI.configureTemplates.mockReset()
    templateUI.chooseTemplate.mockReset()
    templateUI.promptTemplate.mockReset()
    activeEditor.mockReset()
    vi.clearAllMocks()
  })

  it('opens image tabs without decoding binary files as text documents', async () => {
    const adapter = await emptyVault('image-tab')
    const path = 'Assets/preview.png'
    const initialStat = statFor('binary-image', 1)
    adapter.files.set(path, { content: 'binary-image', stat: initialStat })

    expect(await openFile(path, { preview: false })).toBe(true)
    expect(activePath()).toBe(path)
    expect(adapter.readCounts.get(path)).toBeUndefined()
    expect(activeDocument()).toMatchObject({
      path,
      content: '',
      revision: 0,
      savedRevision: 0,
      baseStat: initialStat,
      conflict: null,
    })

    const changedStat = statFor('changed-binary-image', 2)
    adapter.files.set(path, { content: 'changed-binary-image', stat: changedStat })
    expect(await openFile(path, { preview: false })).toBe(true)
    expect(adapter.readCounts.get(path)).toBeUndefined()
    expect(activeDocument()?.baseStat).toEqual(changedStat)
  })

  it('creates a board in a real vault fixture, discovers it, and reloads its tab while disabled', async () => {
    const fs = new MemoryFileSystem({ Diagrams: { 'Network.md': '# Network' }, Removed: {} })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'canvas-lifecycle')
    await openVault(adapter)
    const path = 'Diagrams/Network.OpalCanvas'
    expect(await createCanvas('Diagrams', '  Network.OpalCanvas  ')).toBe(true)
    expect(await createCanvas('Diagrams', 'network')).toBe(false)
    expect(fs.text(path)).toBe(emptyCanvas())
    expect(openableFilesForTree(vaultTree()).map((entry) => entry.path)).toContain(path)

    fs.remove('Removed')
    expect(await createCanvas('Removed', 'Lost')).toBe(false)
    expect(fs.exists('Removed')).toBe(false)
    expect(state.notice).toContain('no longer exists')

    const content = boardWithGrid(24)
    expect(activeDocument()?.path).toBe(path)
    expect(setDocContent(path, content, activeDocument()?.revision)).toBe(true)
    const modules = { ...state.settings.modules }
    try {
      openCreator('canvas', 'Diagrams')
      expect(state.creator?.kind).toBe('canvas')
      setSetting('modules', { ...modules, canvas: false })
      expect(state.creator).toBeNull()
      expect(await createCanvas('Diagrams', 'Disabled')).toBe(false)
      expect(fs.exists('Diagrams/Disabled.opalcanvas')).toBe(false)
      expect(setDocContent(path, emptyCanvas())).toBe(false)
      // Disabling new edits must not discard an edit accepted before the toggle.
      expect(await flushPendingSaveAsync()).toBe(true)
      expect(fs.text(path)).toBe(content)

      await showVaultSelector()
      await openVault(adapter)
      expect(activeDocument()).toMatchObject({ path, content, conflict: null })
      expect(await openFile('Diagrams/Network.md', { preview: false })).toBe(true)
      const boardTab = paneTabs().find((tab) => tab.path === path)
      await activateWorkspaceTab(boardTab?.id ?? '')
      expect(activePath()).toBe(path)
      await closeTab(boardTab?.id ?? '')
      expect(activePath()).toBe('Diagrams/Network.md')
      expect(await reopenClosedTab()).toBe(true)
      expect(activeDocument()).toMatchObject({ path, content, conflict: null })
    } finally {
      setSetting('modules', modules)
    }
  })

  it('keeps canvas edits and external writes separate until the conflict is resolved', async () => {
    const path = 'Services.opalcanvas'
    const fs = new MemoryFileSystem({ [path]: emptyCanvas() })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'canvas-conflict'))
    expect(await openFile(path, { preview: false })).toBe(true)
    const local = boardWithGrid(16)
    const external = boardWithGrid(32)
    expect(setDocContent(path, local)).toBe(true)
    await flushPendingDrafts()
    fs.putText(path, external)

    expect(await flushPendingSaveAsync()).toBe(false)
    expect(activeDocument()).toMatchObject({
      content: local,
      conflict: { kind: 'external-change', diskContent: external },
    })
    expect(state.session?.drafts[path]?.content).toBe(local)
    expect(fs.text(path)).toBe(external)
    expect(setDocContent(path, external)).toBe(false)
    applyManualMerge(path, '# not a canvas')
    expect(activeDocument()?.content).toBe(local)

    await overwriteConflict(path)
    expect(fs.text(path)).toBe(local)
    expect(activeDocument()?.conflict).toBeNull()
    expect(state.session?.drafts[path]).toBeUndefined()
    fs.putText(path, external)
    await reloadFromDisk(path)
    expect(activeDocument()?.content).toBe(external)

    expect(setDocContent(path, local)).toBe(true)
    await flushPendingDrafts()
    const newer = boardWithGrid(48)
    expect(setDocContent(path, newer)).toBe(true)
    fs.remove(path)
    expect(await openFile(path, { preview: false })).toBe(true)
    expect(activeDocument()).toMatchObject({
      content: newer,
      conflict: { kind: 'external-change', diskStat: null },
    })
    expect(await flushPendingSaveAsync()).toBe(false)
    expect(fs.exists(path)).toBe(false)
    await overwriteConflict(path)
    expect(fs.text(path)).toBe(newer)
  })

  it('does not save invalid canvas data or overwrite a board with an invalid recovered draft', async () => {
    const path = 'Network.opalcanvas'
    const content = boardWithGrid(12)
    const invalid = '{"kind":"opal-canvas","version":1,"elements":[]}'
    const fs = new MemoryFileSystem({ [path]: content })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'canvas-invalid-draft')
    await openVault(adapter)
    expect(await openFile(path, { preview: false })).toBe(true)
    setDocContent(path, invalid)
    expect(await flushPendingSaveAsync()).toBe(false)
    expect(fs.text(path)).toBe(content)
    await flushPendingDrafts()

    await openVault(adapter)
    expect(activeDocument()).toMatchObject({ content, conflict: { kind: 'recovered-draft' } })
    expect(state.session?.drafts[path]?.content).toBe(invalid)
    useRecoveredDraft(path)
    expect(activeDocument()?.conflict?.kind).toBe('recovered-draft')
    expect(fs.text(path)).toBe(content)
    await reloadFromDisk(path)
    expect(state.session?.drafts[path]).toBeUndefined()
    expect(activeDocument()?.conflict).toBeNull()
  })

  it('does not overwrite a board that appeared after recovering its missing-file draft', async () => {
    const path = 'Restored.opalcanvas'
    const old = boardWithGrid(12)
    const draft = boardWithGrid(24)
    const external = boardWithGrid(36)
    const fs = new MemoryFileSystem()
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'canvas-missing-draft')
    const stat = statFor(old, 1)
    const session = restoredSession(adapter.vaultId, path, stat)
    session.drafts[path] = { path, content: draft, revision: 1, updatedAt: 2, baseStat: stat }
    persistence.sessions.set(adapter.vaultId, session)

    await openVault(adapter)
    expect(activeDocument()).toMatchObject({ path, content: draft, baseStat: null })
    fs.putText(path, external)
    expect(await flushPendingSaveAsync()).toBe(false)
    expect(fs.text(path)).toBe(external)
    expect(activeDocument()).toMatchObject({
      content: draft,
      conflict: { kind: 'external-change', diskContent: external },
    })
  })

  it('saves board text with TOC markers verbatim and never processes canvas files as notes', async () => {
    const path = 'Layout.opalcanvas'
    const broken = 'Broken.OPALCANVAS'
    const markdown = '- [ ] leave this exact\n\n%% Waypoint %%\n'
    const fs = new MemoryFileSystem({ [path]: emptyCanvas(), [broken]: markdown })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'canvas-markdown-guards')
    await openVault(adapter)
    retryMetadata()
    await vi.waitFor(() => expect(state.metadataHealth.status).toBe('ready'))
    expect(await openFile(path)).toBe(true)
    const scene = parseCanvas(emptyCanvas())
    scene.elements.push({
      type: 'text',
      id: 'markdown-label',
      x: 0,
      y: 0,
      w: 200,
      h: 64,
      angle: 0,
      groupIds: [],
      version: 1,
      locked: false,
      text: '# Heading\n\n%% toc %%\n[[Network]] #tag',
      autoSize: true,
      style: {
        stroke: '#111111',
        fill: 'transparent',
        fillStyle: 'none',
        strokeWidth: 1,
        strokeStyle: 'solid',
        roughness: 0,
        radius: 0,
        opacity: 1,
        fontFamily: 'sans',
        fontSize: 16,
        textColor: '#111111',
        textAlign: 'left',
        verticalAlign: 'top',
      },
    })
    const content = serializeCanvas(scene)
    expect(setDocContent(path, content)).toBe(true)
    expect(await flushPendingSaveAsync()).toBe(true)
    expect(activeDocument()?.content).toBe(content)
    expect(fs.text(path)).toBe(content)
    expect(parseCanvas(fs.text(path)).elements).toEqual(scene.elements)

    await toggleTaskAt(broken, 0)
    await setTaskStatusAt(broken, 0, 'done')
    expect(await updateWaypoint(broken)).toBe(false)
    expect(await openFile(broken)).toBe(true)
    await setTaskStatusAt(broken, 0, 'done')
    expect(activeDocument()?.content).toBe(markdown)
    expect(fs.text(broken)).toBe(markdown)
    expect(getMetadata()?.update).not.toHaveBeenCalled()
    await expect(readNoteForExport(path)).rejects.toThrow('canvas editor')

    const snippetsPath = state.settings.snippetsPath
    try {
      setSetting('snippetsPath', 'not-snippets.opalcanvas')
      await openSnippetsFile()
      expect(fs.exists('not-snippets.opalcanvas')).toBe(false)
    } finally {
      setSetting('snippetsPath', snippetsPath)
    }
  })

  it('saves a nested Markdown TOC marker unchanged until its module is enabled', async () => {
    const adapter = await emptyVault('toc-module')
    const path = 'Reports/Planning/Overview.md'
    adapter.files.set(path, { content: '', stat: statFor('', 1) })
    await openFile(path, { preview: false })
    const modules = { ...state.settings.modules }
    try {
      const content = '# Overview\n\n%% toc %%\n'
      setSetting('modules', { ...modules, toc: false })
      expect(setDocContent(path, content)).toBe(true)
      expect(await flushPendingSaveAsync()).toBe(true)
      expect(activeDocument()?.content).toBe(content)
      expect(adapter.files.get(path)?.content).toBe(content)

      setSetting('modules', { ...modules, toc: true })
      expect(setDocContent(path, `${content}\n## Detail\n`)).toBe(true)
      expect(await flushPendingSaveAsync()).toBe(true)
      expect(adapter.files.get(path)?.content).toContain(
        '[[Reports/Planning/Overview#Detail|Detail]]',
      )
    } finally {
      setSetting('modules', modules)
    }
  })

  it('freezes and resumes editor and vault mutations', async () => {
    const adapter = await emptyVault('mutation-freeze')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    const revision = activeDocument()?.revision ?? 0

    freezeEditorMutations()
    expect(setDocContent('note.md', 'blocked', revision)).toBe(false)
    expect(activeDocument()?.content).toBe('disk')
    expect(await createNote('', 'blocked')).toBe(false)
    expect(adapter.files.has('blocked.md')).toBe(false)
    await deleteEntry('note.md')
    expect(adapter.files.has('note.md')).toBe(true)
    await renameEntry('note.md', 'moved.md')
    expect(adapter.files.has('note.md')).toBe(true)

    unfreezeEditorMutations()
    expect(setDocContent('note.md', 'allowed', revision)).toBe(true)
    expect(activeDocument()?.content).toBe('allowed')
  })
  it('reconciles a completed move journal before discovery prunes restored tabs', async () => {
    const adapter = new TestVault('startup-move-recovery')
    const stat = statFor('disk', 1)
    adapter.files.set('destination.md', { content: 'disk', stat })
    persistence.sessions.set(adapter.vaultId, restoredSession(adapter.vaultId, 'source.md', stat))
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'source.md', 'destination.md')]

    await openVault(adapter)

    expect(activePath()).toBe('destination.md')
    expect(activeDocument()?.content).toBe('disk')
    expect(persistence.journals).toEqual([])
  })

  it('returns to the start screen with the error when opening fails after the gate flips', async () => {
    const adapter = new TestVault('broken-restore', 'fsa', 'Broken Vault')
    // A stored envelope without a workspace makes activation throw past the gate.
    persistence.sessions.set(adapter.vaultId, { vaultId: adapter.vaultId } as never)

    await openVault(adapter)

    expect(state.status).toBe('gate')
    expect(state.session).toBeNull()
    expect(state.gateError).toMatch(/^Couldn't open Broken Vault: /)
  })

  it('waits for vault ownership before automatic move recovery', async () => {
    const adapter = new TestVault('owned-startup-move-recovery')
    const stat = statFor('disk', 1)
    adapter.files.set('destination.md', { content: 'disk', stat })
    persistence.sessions.set(adapter.vaultId, restoredSession(adapter.vaultId, 'source.md', stat))
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'source.md', 'destination.md')]
    const gate = Promise.withResolvers<void>()
    ownershipTest.gate = gate

    const opening = openVault(adapter)
    await vi.waitFor(() => expect(ownershipTest.current).not.toBeNull())
    expect(state.status).toBe('opening')
    expect(state.active).toBe(false)
    expect(persistence.journals).toHaveLength(1)

    gate.resolve()
    await opening

    expect(state.active).toBe(true)
    expect(activePath()).toBe('destination.md')
    expect(persistence.journals).toEqual([])
  })

  it('opens the snapshot flushed by the outgoing owner while waiting for the lock', async () => {
    const adapter = new TestVault('handover')
    const stat = statFor('disk', 1)
    adapter.files.set('note.md', { content: 'disk', stat })
    ownershipTest.gate = deferred<void>()
    const opening = openVault(adapter)
    await vi.waitFor(() => expect(ownershipTest.current).not.toBeNull())
    const session = restoredSession(adapter.vaultId, 'note.md', stat)
    session.drafts['note.md'] = {
      path: 'note.md',
      content: 'last edit',
      revision: 3,
      updatedAt: 2,
      baseStat: stat,
    }
    persistence.sessions.set(adapter.vaultId, session)
    await flushSessionPersistence()
    ownershipTest.gate.resolve()
    await opening
    expect(activeDocument()).toMatchObject({ content: 'last edit', revision: 3, conflict: null })
  })

  it('does not overwrite another owner’s crash draft from a background session', async () => {
    const adapter = await emptyVault('inactive-flush')
    await ownershipTest.current?.release()
    const baseStat = statFor('disk', 1)
    const session = restoredSession(adapter.vaultId, 'note.md', baseStat)
    session.drafts['note.md'] = {
      path: 'note.md',
      content: 'other tab',
      revision: 1,
      updatedAt: 1,
      baseStat,
    }
    persistence.sessions.set(adapter.vaultId, session)
    await flushSessionPersistence()
    expect(persistence.sessions.get(adapter.vaultId)?.drafts['note.md']?.content).toBe('other tab')
    vi.mocked(loadVaultSession).mockRejectedValueOnce(new Error('Storage unavailable'))
    await ownershipTest.current?.acquire()
    expect(state.active).toBe(true)
    await flushSessionPersistence()
    expect(persistence.sessions.get(adapter.vaultId)?.drafts['note.md']?.content).toBe('other tab')
  })

  it('imports the outgoing owner’s draft on reacquire before saving this window’s layout', async () => {
    const adapter = await emptyVault('reacquire-drafts')
    const stat = statFor('disk', 1)
    adapter.files.set('note.md', { content: 'disk', stat })
    await openFile('note.md')
    await ownershipTest.current?.release()
    const session = restoredSession(adapter.vaultId, 'note.md', stat)
    const draft = {
      path: 'note.md',
      content: 'other tab',
      revision: 3,
      updatedAt: 2,
      baseStat: stat,
    }
    session.drafts['note.md'] = draft
    persistence.sessions.set(adapter.vaultId, session)
    await ownershipTest.current?.acquire()
    await flushSessionPersistence()
    expect(persistence.sessions.get(adapter.vaultId)?.drafts['note.md']).toEqual(draft)
    expect(activeDocument()).toMatchObject({ content: 'other tab', conflict: null })
  })

  it('refreshes same-size, same-time disk edits without reverting newer unsaved text', async () => {
    const fs = new MemoryFileSystem({ 'note.md': 'αβγ' })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'same-stat-refresh'))
    await openFile('note.md')
    fs.putText('note.md', 'δεζ', true)
    await openFile('note.md')
    expect(activeDocument()?.content).toBe('δεζ')
    setDocContent('note.md', 'live')
    await openFile('note.md')
    expect(activeDocument()).toMatchObject({ content: 'live', conflict: null })
    fs.putText('note.md', 'ηθι', true)
    await openFile('note.md')
    expect(activeDocument()).toMatchObject({ content: 'live', conflict: { diskContent: 'ηθι' } })
  })

  it('republishes the vault task index for a draft only when that note’s tasks change', async () => {
    const client = await startHeldMetadata('planner-draft-tasks')
    const indexed = parseTasks('Other.md', '- [ ] Elsewhere')
    client.tasks.mockResolvedValue(indexed)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const set = vi.spyOn(window, 'setTimeout').mockImplementation(globalThis.setTimeout)
    const clear = vi.spyOn(window, 'clearTimeout').mockImplementation(globalThis.clearTimeout)
    try {
      client.initAttempts[0].resolve({ count: 2 })
      await vi.advanceTimersByTimeAsync(80)
      const planner = getTaskPlanner()!
      expect(planner.state.tasks).toEqual(indexed)
      let published = -1
      const unsubscribe = planner.subscribe(() => published++)
      const edit = async (content: string): Promise<void> => {
        setDocContent('note.md', content)
        await vi.advanceTimersByTimeAsync(80)
      }

      await edit('prose')
      expect(published).toBe(1)
      const rows = planner.state.tasks
      await edit('more prose')
      await edit('even more prose')
      expect(published).toBe(1)
      expect(planner.state.tasks).toBe(rows)

      await edit('- [ ] Typed')
      expect(published).toBe(2)
      expect(planner.state.tasks?.map((task) => task.text)).toEqual(['Elsewhere', 'Typed'])
      await edit('- [ ] Typed')
      expect(published).toBe(2)
      await edit('intro\n- [ ] Typed')
      expect(published).toBe(3)
      expect(planner.state.tasks?.map((task) => `${task.text}@${task.line}`)).toEqual([
        'Elsewhere@0',
        'Typed@1',
      ])
      await edit('- [x] Typed')
      expect(published).toBe(4)
      expect(planner.state.tasks?.at(-1)?.status).toBe('done')
      unsubscribe()
    } finally {
      set.mockRestore()
      clear.mockRestore()
      vi.useRealTimers()
      await showVaultSelector()
    }
  })

  it('rescans a finished index after another owner may have changed closed files', async () => {
    const client = await startHeldMetadata('metadata-reacquire')
    client.initAttempts[0].resolve({ count: 1 })
    await vi.waitFor(() => expect(state.metadataHealth.status).toBe('ready'))
    await ownershipTest.current?.release()
    await ownershipTest.current?.acquire()
    expect(client.initAttempts).toHaveLength(2)
    client.initAttempts[1].resolve({ count: 2 })
    await expect(client.search('note')).resolves.toEqual([{ path: 'note.md' }])
  })

  it('restarts cancelled metadata initialization on every ownership reacquire', async () => {
    const client = await startHeldMetadata('metadata-pause-resume')
    const controls = ownershipTest.current
    expect(controls).not.toBeNull()

    await controls?.release()
    await controls?.acquire()
    await vi.waitFor(() => expect(client.init).toHaveBeenCalledTimes(2))

    await controls?.release()
    await controls?.acquire()
    await vi.waitFor(() => expect(client.init).toHaveBeenCalledTimes(3))

    client.initAttempts[2]?.resolve({ count: 1 })
    await vi.waitFor(() => expect(state.metadataHealth.status).toBe('ready'))

    expect(metadataTest.instances).toEqual([client])
    expect(client.pause).toHaveBeenCalledTimes(2)
    expect(client.resume).toHaveBeenCalledTimes(2)
    await expect(client.search('note')).resolves.toEqual([{ path: 'note.md' }])
  })

  it('does not suppress a genuine failure after cancelled metadata initialization', async () => {
    const client = await startHeldMetadata('metadata-cancel-then-fail')
    const controls = ownershipTest.current
    expect(controls).not.toBeNull()

    await controls?.release()
    await controls?.acquire()
    await vi.waitFor(() => expect(client.init).toHaveBeenCalledTimes(2))

    client.initAttempts[1]?.reject(new Error('Metadata database did not open.'))
    await vi.waitFor(() => expect(state.metadataHealth.status).toBe('failed'))

    expect(state.metadataHealth.error).toMatchObject({
      code: 'worker-init-failed',
      message: 'Metadata database did not open.',
    })
    expect(getMetadata()).toBeNull()
    expect(client.dispose).toHaveBeenCalledTimes(1)
    expect(metadataTest.instances).toEqual([client])
  })

  it.each([
    { path: 'Bad.md', content: 42 },
    { path: 'Bad.md', content: 'no revision', updatedAt: 1 },
    { path: 'Other.md', content: 'wrong key', revision: 1, updatedAt: 1 },
  ])(
    'salvages valid drafts through open and flush despite a malformed sibling: %j',
    async (bad) => {
      const adapter = new TestVault('mixed-drafts')
      const stat = statFor('disk', 1)
      adapter.files.set('Good.md', { content: 'disk', stat })
      const session = restoredSession(adapter.vaultId, 'Good.md', stat)
      const good = {
        path: 'Good.md',
        content: 'unsaved text',
        revision: 3,
        updatedAt: 4,
        baseStat: stat,
      }
      const reader = new VaultSessionPersistence({
        get: async () => ({ ...session, drafts: { 'Good.md': good, 'Bad.md': bad } }),
        set: async () => {
          throw new Error('unexpected write on read')
        },
        del: async () => {
          throw new Error('unexpected delete on read')
        },
      })
      vi.mocked(loadVaultSession).mockImplementationOnce((id) => reader.load(id))
      await openVault(adapter)
      expect(activeDocument()).toMatchObject({ content: good.content, conflict: null })
      await flushSessionPersistence()
      expect(persistence.sessions.get(adapter.vaultId)?.drafts).toEqual({ 'Good.md': good })
      expect(adapter.writes).toEqual([])
    },
  )

  it('does not publish an empty session over unreadable recovery storage', async () => {
    const adapter = new TestVault('unreadable')
    const stat = statFor('disk', 1)
    adapter.files.set('Good.md', { content: 'disk', stat })
    const session = restoredSession(adapter.vaultId, 'Good.md', stat)
    session.drafts['Good.md'] = {
      path: 'Good.md',
      content: 'saved draft',
      revision: 3,
      updatedAt: 4,
      baseStat: stat,
    }
    persistence.sessions.set(adapter.vaultId, session)
    vi.mocked(loadVaultSession).mockRejectedValueOnce(new Error('Read failed'))
    await openVault(adapter)
    expect(state.status).toBe('ready')
    expect(state.notice).toContain('Crash recovery is off')
    await flushSessionPersistence()
    expect(persistence.sessions.get(adapter.vaultId)).toEqual(session)
    await openVault(adapter)
    expect(activeDocument()?.content).toBe('saved draft')
    await save()
    expect(persistence.sessions.get(adapter.vaultId)?.drafts).toEqual({})
  })

  it('recovers a matching-base draft as dirty canonical content', async () => {
    const adapter = new TestVault('matching')
    const diskStat = statFor('disk', 10)
    adapter.files.set('note.md', { content: 'disk', stat: diskStat })
    const session = restoredSession(adapter.vaultId, 'note.md', diskStat)
    session.drafts['note.md'] = {
      path: 'note.md',
      content: 'local draft',
      revision: 4,
      updatedAt: 20,
      baseStat: diskStat,
    }
    persistence.sessions.set(adapter.vaultId, session)

    await openVault(adapter)

    expect(activeDocument()?.content).toBe('local draft')
    expect(activeDocument()?.revision).toBe(4)
    expect(activeDocument()?.savedRevision).toBeLessThan(4)
    expect(activeDocument()?.conflict).toBeNull()
    expect(state.notice).toContain('Recovered a local draft')
  })

  it('keeps both disk and draft when the recovery base changed', async () => {
    const adapter = new TestVault('changed')
    const oldStat = statFor('old disk', 10)
    const diskStat = statFor('new disk', 11)
    adapter.files.set('note.md', { content: 'new disk', stat: diskStat })
    const session = restoredSession(adapter.vaultId, 'note.md', oldStat)
    session.drafts['note.md'] = {
      path: 'note.md',
      content: 'local draft',
      revision: 3,
      updatedAt: 20,
      baseStat: oldStat,
    }
    persistence.sessions.set(adapter.vaultId, session)

    await openVault(adapter)

    expect(activeDocument()?.content).toBe('new disk')
    expect(activeDocument()?.conflict?.kind).toBe('recovered-draft')
    expect(state.session?.drafts['note.md']?.content).toBe('local draft')
    expect(adapter.writes).toEqual([])
  })

  it('does not let an older save completion remove a newer draft revision', async () => {
    const adapter = await emptyVault('save-order')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    const firstRevision = activeDocument()?.revision ?? 0
    expect(setDocContent('note.md', 'first keystroke', firstRevision)).toBe(true)
    expect(setDocContent('note.md', 'stale edit', firstRevision)).toBe(false)
    expect(setDocContent('note.md', 'first edit', activeDocument()?.revision)).toBe(true)
    expect(state.session?.workspace.documents['note.md']?.content).toBe('first edit')
    await flushPendingDrafts()

    adapter.deferNextWrite()
    const saving = save('note.md')
    await adapter.writeStarted
    const secondRevision = activeDocument()?.revision ?? 0
    expect(setDocContent('note.md', 'newer edit', secondRevision)).toBe(true)
    await flushPendingDrafts()
    expect(state.session?.drafts['note.md']?.content).toBe('newer edit')

    adapter.resolveWrite(statFor('first edit', 2))
    await saving

    expect(state.session?.drafts['note.md']?.content).toBe('newer edit')
    expect(activeDocument()?.content).toBe('newer edit')
    expect(activeDocument()?.revision).toBeGreaterThan(activeDocument()?.savedRevision ?? 0)
  })

  it('reports a write as saving only while it runs, and a rejected write as failed', async () => {
    const adapter = await emptyVault('save-status')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    setDocContent('note.md', 'edit')
    flush()
    expect(state.saveStatus['note.md']).toBeUndefined()

    adapter.writeError = new Error('disk full')
    expect(await save('note.md')).toBe(false)
    flush()
    expect(state.saveStatus['note.md']).toBe('failed')

    adapter.writeError = null
    adapter.deferNextWrite()
    const saving = save('note.md')
    await adapter.writeStarted
    flush()
    expect(state.saveStatus['note.md']).toBe('saving')
    adapter.resolveWrite(statFor('edit', 2))
    expect(await saving).toBe(true)
    flush()
    expect(state.saveStatus['note.md']).toBeUndefined()
  })

  it('leaves a save conflict to the conflict state and drops status with its vault', async () => {
    const adapter = await emptyVault('save-status-conflict')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    adapter.files.set('other.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    setDocContent('note.md', 'edit')

    adapter.writeError = new ConflictError('note.md', statFor('disk', 1))
    expect(await save('note.md')).toBe(false)
    flush()
    expect(state.saveStatus['note.md']).toBeUndefined()
    expect(activeDocument()?.conflict?.kind).toBe('external-change')

    await openFile('other.md', { preview: false })
    setDocContent('other.md', 'edit')
    adapter.writeError = new Error('disk full')
    expect(await save('other.md')).toBe(false)
    await emptyVault('save-status-next')
    flush()
    expect(state.saveStatus).toEqual({})
  })

  it('recovers the next edit without a false conflict after a crash mid-save', async () => {
    const adapter = await emptyVault('save-crash')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    setDocContent('note.md', 'first')
    adapter.deferNextWrite()
    const saving = save('note.md')
    await adapter.writeStarted
    setDocContent('note.md', 'second')
    await flushPendingDrafts()
    adapter.resolveWrite(statFor('first', 2))
    expect(await saving).toBe(true)
    await openVault(adapter)
    expect(activeDocument()).toMatchObject({ content: 'second', conflict: null })
    expect(adapter.files.get('note.md')?.content).toBe('first')
  })

  it('ignores a tab refresh that read the old disk text before a save completed', async () => {
    const adapter = await emptyVault('refresh-save')
    const path = 'note.md'
    const old = { content: 'disk', stat: { ...statFor('disk', 1), textDigest: 'original' } }
    adapter.files.set(path, old)
    adapter.files.set('other.md', { content: 'other', stat: statFor('other', 1) })
    await openFile(path)
    setDocContent(path, 'saved edit')
    await openFile('other.md')
    adapter.deferredReadPaths.add(path)
    const switching = openFile(path)
    await vi.waitFor(() => expect(adapter.pendingReads.get(path)).toHaveLength(1))
    expect(await save(path)).toBe(true)
    adapter.pendingReads.get(path)?.shift()?.resolve(old)
    expect(await switching).toBe(true)
    expect(activeDocument()).toMatchObject({
      content: 'saved edit',
      baseStat: adapter.files.get(path)?.stat,
      conflict: null,
    })
  })

  it('recovers edits made during Keep mine against the newly written disk version', async () => {
    const adapter = await emptyVault('overwrite-crash')
    const path = 'note.md'
    adapter.files.set(path, { content: 'disk', stat: statFor('disk', 1) })
    await openFile(path)
    setDocContent(path, 'mine')
    adapter.files.set(path, { content: 'external', stat: statFor('external', 2) })
    await openFile(path)
    expect(activeDocument()?.conflict?.kind).toBe('external-change')
    adapter.deferNextWrite()
    const saving = overwriteConflict(path)
    await adapter.writeStarted
    setDocContent(path, 'newer edit')
    await flushPendingDrafts()
    adapter.resolveWrite(statFor('mine', 3))
    await saving
    await openVault(adapter)
    expect(activeDocument()).toMatchObject({ content: 'newer edit', conflict: null })
    expect(adapter.files.get(path)?.content).toBe('mine')
  })

  it('resumes autosave for edits typed while Keep mine was still writing', async () => {
    const adapter = await emptyVault('overwrite-autosave')
    const path = 'note.md'
    adapter.files.set(path, { content: 'disk', stat: statFor('disk', 1) })
    await openFile(path)
    setDocContent(path, 'mine')
    adapter.files.set(path, { content: 'external', stat: statFor('external', 2) })
    await openFile(path)
    adapter.deferNextWrite()
    const saving = overwriteConflict(path)
    await adapter.writeStarted
    setDocContent(path, 'newer edit')
    // The autosave timer fires while the conflict is still unresolved.
    flushPendingSave()
    adapter.resolveWrite(statFor('mine', 3))
    await saving
    await vi.waitFor(() => expect(adapter.files.get(path)?.content).toBe('newer edit'), {
      timeout: 3000,
    })
  })

  it('asks before leaving only while a note has not reached disk', async () => {
    const adapter = await emptyVault('unload-guard')
    const path = 'note.md'
    adapter.files.set(path, { content: 'disk', stat: statFor('disk', 1) })
    await openFile(path)
    const remove = installUnsavedChangesGuard()
    // `window` is a stub here, so drive the registered listener directly.
    const [, guard] = vi
      .mocked(window.addEventListener)
      .mock.calls.findLast(([type]) => type === 'beforeunload')!
    const leaveIsBlocked = (): boolean => {
      const preventDefault = vi.fn()
      ;(guard as (event: unknown) => void)({ preventDefault })
      return preventDefault.mock.calls.length > 0
    }

    expect(leaveIsBlocked()).toBe(false)
    setDocContent(path, 'edit')
    expect(leaveIsBlocked()).toBe(true)

    adapter.deferNextWrite()
    const failing = save(path)
    await adapter.writeStarted
    expect(leaveIsBlocked()).toBe(true)
    adapter.pendingWrite?.reject(new DOMException('Disconnected', 'NotReadableError'))
    adapter.pendingWrite = null
    expect(await failing).toBe(false)
    expect(leaveIsBlocked()).toBe(true)

    expect(await save(path)).toBe(true)
    expect(leaveIsBlocked()).toBe(false)

    remove()
    expect(window.removeEventListener).toHaveBeenCalledWith('beforeunload', guard)
  })

  it('can retry a failed write after closing and reopening the edited tab', async () => {
    const adapter = await emptyVault('closed-retry')
    const path = 'note.md'
    adapter.files.set(path, { content: 'disk', stat: statFor('disk', 1) })
    await openFile(path)
    setDocContent(path, 'unsaved')
    await closeTab(activeTab()!.id)
    adapter.writeError = new DOMException('Disconnected', 'NotReadableError')
    expect(await flushPendingSaveAsync()).toBe(false)
    expect(adapter.files.get(path)?.content).toBe('disk')
    expect(await reopenClosedTab()).toBe(true)
    expect(activeDocument()?.content).toBe('unsaved')
    adapter.writeError = null
    expect(await save(path)).toBe(true)
    expect(adapter.files.get(path)?.content).toBe('unsaved')
  })

  it('does not retry a rejected write just because two flushes overlapped', async () => {
    const adapter = await emptyVault('save-failed')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    setDocContent('note.md', 'unsaved')
    await flushPendingDrafts()
    adapter.deferNextWrite()
    const first = save('note.md')
    await adapter.writeStarted
    const second = save('note.md')
    adapter.pendingWrite?.reject(new DOMException('Disconnected', 'NotReadableError'))
    expect(await Promise.all([first, second])).toEqual([false, false])
    expect(adapter.writes).toHaveLength(1)
    expect(persistence.sessions.get(adapter.vaultId)?.drafts['note.md']?.content).toBe('unsaved')
  })

  it.each(['disk', 'manual text'])(
    'does not revive a rejected draft after merging to %s',
    async (merge) => {
      const adapter = new TestVault('merge-draft')
      const baseStat = statFor('old', 1)
      const session = restoredSession(adapter.vaultId, 'note.md', baseStat)
      session.drafts['note.md'] = {
        path: 'note.md',
        content: 'old draft',
        revision: 20,
        updatedAt: 3,
        baseStat,
      }
      persistence.sessions.set(adapter.vaultId, session)
      adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 2) })
      await openVault(adapter)
      expect(activeDocument()?.conflict?.kind).toBe('recovered-draft')
      applyManualMerge('note.md', merge)
      await flushPendingDrafts()
      await flushSessionPersistence()
      await openVault(adapter)
      expect(activeDocument()).toMatchObject({ content: merge, conflict: null })
      expect(await save('note.md')).toBe(true)
      expect(adapter.files.get('note.md')?.content).toBe(merge)
      expect(state.session?.drafts['note.md']).toBeUndefined()
    },
  )

  it('ignores a late reload if editing continued while reading disk', async () => {
    const adapter = await emptyVault('reload-race')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    adapter.deferredReadPaths.add('note.md')
    const pending = reloadFromDisk()
    setDocContent('note.md', 'new edit')
    await flushPendingDrafts()
    adapter.resolveRead('note.md')
    await pending
    expect(activeDocument()?.content).toBe('new edit')
    expect(state.session?.drafts['note.md']?.content).toBe('new edit')
  })

  it('keeps unsaved text through deletion and a second external change during conflict resolution', async () => {
    const path = 'Draft.md'
    const fs = new MemoryFileSystem({ [path]: 'initial' })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'note-deleted'))
    await openFile(path)
    setDocContent(path, 'old edit')
    await flushPendingDrafts()
    setDocContent(path, 'latest edit')
    fs.remove(path)
    expect(await openFile(path)).toBe(true)
    expect(activeDocument()).toMatchObject({ content: 'latest edit', conflict: { diskStat: null } })
    fs.putText(path, 'reappeared')
    await overwriteConflict(path)
    expect(fs.text(path)).toBe('reappeared')
    expect(activeDocument()?.conflict?.diskContent).toBe('reappeared')
    fs.putText(path, 'another update')
    await overwriteConflict(path)
    expect(fs.text(path)).toBe('another update')
    expect(activeDocument()?.conflict?.diskContent).toBe('another update')
    await overwriteConflict(path)
    expect(fs.text(path)).toBe('latest edit')
    expect(activeDocument()?.conflict).toBeNull()
  })

  it('does not replace a reappearing note on autosave of its recovered draft', async () => {
    const path = 'Missing.md'
    const fs = new MemoryFileSystem()
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'draft-recreate')
    const baseStat = statFor('old', 1)
    const session = restoredSession(adapter.vaultId, path, baseStat)
    session.drafts[path] = { path, baseStat, revision: 2, updatedAt: 1, content: 'my draft' }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)
    fs.putText(path, 'their version')
    expect(await save(path)).toBe(false)
    expect(fs.text(path)).toBe('their version')
    expect(activeDocument()).toMatchObject({
      content: 'my draft',
      conflict: { diskContent: 'their version' },
    })
  })

  it('warns truthfully when a dirty draft exceeds the durable cap', async () => {
    const adapter = await emptyVault('draft-cap')
    adapter.files.set('large.md', { content: '', stat: statFor('', 1) })
    await openFile('large.md', { preview: false })
    const revision = activeDocument()?.revision ?? 0
    expect(setDocContent('large.md', 'x'.repeat(MAX_DRAFT_BYTES + 1), revision)).toBe(true)

    await flushPendingDrafts()

    expect(state.session?.drafts['large.md']).toBeUndefined()
    expect(activeDocument()?.revision).toBeGreaterThan(activeDocument()?.savedRevision ?? 0)
    expect(state.notice).toContain('too large for crash recovery')
  })

  it('shares one dirty document when the same path is visible in two groups', async () => {
    const adapter = new TestVault('shared')
    const diskStat = statFor('disk', 1)
    adapter.files.set('note.md', { content: 'disk', stat: diskStat })
    const session = restoredSession(adapter.vaultId, 'note.md', diskStat)
    session.workspace.groups.push({
      id: 'secondary',
      activeTabId: 'tab-secondary',
      tabs: [
        {
          ...session.workspace.groups[0].tabs[0],
          id: 'tab-secondary',
          view: { scrollTop: 42, selection: { anchor: 2, head: 2 } },
        },
      ],
    })
    session.workspace.layout = {
      kind: 'split',
      id: 'split-1',
      orientation: 'horizontal',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'main' },
      second: { kind: 'pane', groupId: 'secondary' },
    }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)

    const revision = activeDocument()?.revision ?? 0
    expect(setDocContent('note.md', 'shared edit', revision)).toBe(true)

    expect(state.session?.workspace.documents['note.md']?.content).toBe('shared edit')
    expect(state.session?.workspace.groups.flatMap((group) => group.tabs)).toHaveLength(2)
    expect(state.session?.workspace.groups.every((group) => group.tabs[0].pinned)).toBe(true)
  })

  it('notifies only readers of the edited document while typing', async () => {
    const adapter = await emptyVault('fine-grained-typing')
    adapter.files.set('left.md', { content: 'left', stat: statFor('left', 1) })
    adapter.files.set('right.md', { content: 'right', stat: statFor('right', 1) })
    await openFile('right.md', { groupId: 'main', preview: false })
    await openFile('left.md', { groupId: 'main', preview: false })
    const runs = { tabs: 0, other: 0, edited: 0 }
    const dispose = createRoot((dispose) => {
      createEffect(
        () => paneTabs('main').map((tab) => tab.path),
        () => {
          runs.tabs += 1
        },
      )
      createEffect(
        () => documentForPath('right.md')?.content,
        () => {
          runs.other += 1
        },
      )
      createEffect(
        () => documentForPath('left.md')?.content,
        (content) => {
          expect(activeDocument()?.content).toBe(content)
          runs.edited += 1
        },
      )
      return dispose
    })

    try {
      flush()
      for (const text of ['l', 'le', 'lef']) {
        expect(setDocContent('left.md', text, activeDocument()?.revision)).toBe(true)
        flush()
      }
      expect(runs).toEqual({ tabs: 1, other: 1, edited: 4 })
    } finally {
      dispose()
    }
  })

  it('updates the owning inactive pane task without activating or mutating the other pane', async () => {
    const adapter = await emptyVault('inactive-pane-task')
    const left = '- [ ] left first\n- [ ] left target'
    const right = '- [ ] right first\n- [ ] right second'
    adapter.files.set('left.md', { content: left, stat: statFor(left, 1) })
    adapter.files.set('right.md', { content: right, stat: statFor(right, 1) })
    await openFile('left.md', { groupId: 'main', preview: false })
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    if (!secondaryId) throw new Error('missing secondary pane')
    await openFile('right.md', { groupId: secondaryId, preview: false })
    expect(activePath()).toBe('right.md')

    const target = taskStatusMenuTarget('left.md', 1, 'todo')
    await setTaskStatusAt(target.path, target.line, 'done')

    const leftLines = state.session?.workspace.documents['left.md']?.content.split('\n')
    expect(leftLines?.[0]).toBe('- [ ] left first')
    expect(leftLines?.[1]).toMatch(/^- \[x\] left target/)
    expect(state.session?.workspace.documents['right.md']?.content).toBe(right)
    expect(activePath()).toBe('right.md')
  })

  it('does not edit a replacement task or carry a pending Web write into another vault', async () => {
    const original = await emptyVault('planner-write-source')
    const path = 'task.md'
    const content = '# Plan\r\n- [ ] Original'
    original.files.set(path, { content, stat: statFor(content, 1) })
    await openFile(path, { preview: false })
    const changed = content.replace('Original', 'Replacement')
    expect(setDocContent(path, changed)).toBe(true)
    await toggleTaskAt(path, 1, '- [ ] Original')
    expect(activeDocument()?.content).toBe(changed)
    expect(await flushPendingSaveAsync()).toBe(true)

    const background = 'background.md'
    original.files.set(background, { content, stat: statFor(content, 1) })
    original.deferredReadPaths.add(background)
    const pending = setTaskStatusAt(background, 1, 'done', '- [ ] Original')
    await vi.waitFor(() => expect(original.pendingReads.get(background)).toHaveLength(1))
    await showVaultSelector()
    const other = await emptyVault('planner-write-target')
    other.files.set(background, { content, stat: statFor(content, 1) })
    original.resolveRead(background)
    await pending
    expect(original.files.get(background)?.content).toBe(content)
    expect(other.files.get(background)?.content).toBe(content)
    expect(original.writes.filter((write) => write.path === background)).toEqual([])
    expect(other.writes).toEqual([])
  })

  it('restores isolated status transitions and saves preferences across ordinary tab changes', async () => {
    const a = createEmptyVaultSession('planner-a')
    const settings = readPlannerSettings(undefined)
    settings.statuses.push({ marker: '?', name: 'Waiting', status: 'on-hold', next: '/' })
    settings.filters.push({
      name: 'Release tasks',
      view: 'calendar',
      query: 'tag includes #release',
    })
    a.preferences.planner = settings
    persistence.sessions.set(a.vaultId, a)

    const adapter = await emptyVault(a.vaultId)
    const planner = getTaskPlanner()
    expect(planner?.settings).toEqual(settings)
    const content = '- [?] Wait'
    adapter.files.set('work.md', { content, stat: statFor(content, 1) })
    await openFile('work.md', { preview: false })
    await toggleTaskAt('work.md', 0, content)
    expect(activeDocument()?.content).toBe('- [/] Wait')
    await closeTab(activeTab()!.id)
    await showVaultSelector()
    expect(persistence.sessions.get(a.vaultId)?.preferences.planner).toEqual(settings)

    await emptyVault('planner-b')
    expect(getTaskPlanner()).not.toBe(planner)
    expect(getTaskPlanner()?.settings).toEqual(readPlannerSettings(undefined))
    await showVaultSelector()
    await openVault(adapter)
    expect(getTaskPlanner()?.settings).toEqual(settings)
    await showVaultSelector()
  })

  it('drops deleted folder tasks without hiding siblings while the next index is pending', async () => {
    metadataTest.holdInit = true
    const fs = new MemoryFileSystem({
      Area: { 'A.md': '- [ ] Lost' },
      Area2: { 'B.md': '- [ ] Kept' },
    })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'planner-delete'))
    expect(await openFile('Area2/B.md')).toBe(true)
    retryMetadata()
    await vi.waitFor(() => expect(metadataTest.instances.at(-1)?.initAttempts.length).toBe(1))
    const client = metadataTest.instances.at(-1)!
    client.tasks.mockResolvedValue([
      ...parseTasks('Area/A.md', '- [ ] Lost'),
      ...parseTasks('Area2/B.md', '- [ ] Kept'),
    ])
    client.initAttempts[0].resolve({ count: 2 })
    await vi.waitFor(() => expect(getTaskPlanner()?.state.tasks).toHaveLength(2))
    await deleteEntry('Area')
    expect(fs.exists('Area/A.md')).toBe(false)
    expect(client.initAttempts, state.notice ?? 'Expected folder reindex').toHaveLength(2)
    expect(getTaskPlanner()?.state.tasks?.map((task) => task.path)).toEqual(['Area2/B.md'])
    client.tasks.mockResolvedValue(parseTasks('Area2/B.md', '- [ ] Kept'))
    client.initAttempts[1].resolve({ count: 1 })
    await vi.waitFor(() => expect(client.tasks).toHaveBeenCalledTimes(2))
  })

  it('notifies from this vault’s index and ignores a task snapshot after disabling the module', async () => {
    const modules = { ...state.settings.modules }
    try {
      const client = await startHeldMetadata('planner-index')
      const pending = deferred<TaskItem[]>()
      client.tasks.mockImplementationOnce(() => pending.promise)
      client.initAttempts[0].resolve({ count: 1 })
      await vi.waitFor(() => expect(client.tasks).toHaveBeenCalledTimes(1))
      const [task] = parseTasks('planner.md', '- [ ] Review ⏰ 2001-01-01 09:00')
      setSetting('modules', { ...modules, tasks: false })
      expect(getTaskPlanner()).toBeNull()
      pending.resolve([task])
      await pending.promise
      expect(state.notice ?? '').not.toContain('Reminder:')

      client.tasks.mockResolvedValue([task])
      setSetting('modules', modules)
      await vi.waitFor(() => expect(state.notice).toContain('Reminder: Review · planner.md'))
      expect(getTaskPlanner()?.state.tasks?.[0]?.reminder).toBe('2001-01-01T09:00')
      await showVaultSelector()
    } finally {
      setSetting('modules', modules)
    }
  })

  it('reschedules recurring Dataview tasks but preserves marker-only writes with Tasks off', async () => {
    const adapter = await emptyVault('dataview-recurring')
    const path = 'recurring.md'
    const content = '# Routine\r\n- [ ] Water plants 🔁 every day 📅 2026-03-08\r\n'
    const [task] = parseTasks(path, content)
    adapter.files.set(path, { content, stat: statFor(content, 1) })
    const modules = { ...state.settings.modules }
    try {
      expect(await toggleDataviewTask(task, true, () => true)).toBe('edited')
      const rescheduled = adapter.files.get(path)!.content
      expect(rescheduled).toMatch(/^- \[ \] Water plants 🔁 every day 📅 2026-03-09\r?$/m)
      expect(rescheduled).toMatch(
        /^- \[x\] Water plants 🔁 every day 📅 2026-03-08 ✅ \d{4}-\d{2}-\d{2}\r?$/m,
      )
      expect(rescheduled.replaceAll('\r\n', '')).not.toContain('\n')

      adapter.files.set(path, { content, stat: statFor(content, 3) })
      setSetting('modules', { ...modules, tasks: false })
      expect(await toggleDataviewTask(task, true, () => true)).toBe('marker')
      expect(adapter.files.get(path)?.content).toBe(content.replace('[ ]', '[x]'))
    } finally {
      setSetting('modules', modules)
    }
  })

  it('follows configured Tasks cycles, dates and deletion, but leaves non-tasks as plain checkboxes', async () => {
    const id = 'dataview-task-cycles'
    const session = createEmptyVaultSession(id)
    const settings = readPlannerSettings(undefined)
    settings.statuses.push(
      { marker: '?', name: 'Waiting', status: 'on-hold', next: '/' },
      { marker: 'w', name: 'Parked', status: 'on-hold', next: '-' },
      { marker: 'i', name: 'Information', status: 'non-task', next: 'i' },
    )
    session.preferences.planner = settings
    persistence.sessions.set(session.vaultId, session)
    const adapter = await emptyVault(id)
    const path = 'cycles.md'
    const content = [
      '- [?] Waiting',
      '- [w] Parked',
      '- [i] Information 📅 2026-03-08',
      '- [ ] Remove 🏁 delete',
      '- [ ] Keep',
    ].join('\n')
    adapter.files.set(path, { content, stat: statFor(content, 1) })
    const toggle = async (line: number, checked: boolean) => {
      const [task] = parseTasks(path, adapter.files.get(path)!.content).filter(
        (candidate) => candidate.line === line,
      )
      return toggleDataviewTask(task, checked, () => true)
    }
    const lines = () => adapter.files.get(path)!.content.split('\n')

    // The configured next marker wins over the clicked checkbox state.
    expect(await toggle(0, true)).toBe('edited')
    expect(lines()[0]).toBe('- [/] Waiting')
    expect(await toggle(0, false)).toBe('edited')
    expect(lines()[0]).toBe('- [x] Waiting ✅ ' + localDay())

    expect(await toggle(1, true)).toBe('edited')
    expect(lines()[1]).toBe('- [-] Parked ❌ ' + localDay())

    // Non-task symbols keep plain Dataview marker replacement, with no stamp.
    expect(await toggle(2, true)).toBe('marker')
    expect(lines()[2]).toBe('- [x] Information 📅 2026-03-08')

    expect(await toggle(3, true)).toBe('edited')
    expect(lines()).toEqual([
      '- [x] Waiting ✅ ' + localDay(),
      '- [-] Parked ❌ ' + localDay(),
      '- [x] Information 📅 2026-03-08',
      '- [ ] Keep',
    ])
  })

  it('rejects a Dataview toggle when the status cycle changes before the write', async () => {
    const adapter = await emptyVault('dataview-task-cycle-change')
    const path = 'change.md'
    const content = '- [ ] Review'
    adapter.files.set(path, { content, stat: statFor(content, 1) })
    const [task] = parseTasks(path, content)
    adapter.deferredReadPaths.add(path)
    const pending = toggleDataviewTask(task, true, () => true)
    await vi.waitFor(() => expect(adapter.pendingReads.get(path)).toHaveLength(1))
    const { statuses, filters } = getTaskPlanner()!.settings
    getTaskPlanner()!.replaceSettings({
      filters,
      statuses: statuses.map((row) => (row.marker === ' ' ? { ...row, next: '-' } : row)),
    })
    adapter.resolveRead(path)
    expect(await pending).toBe(false)
    expect(adapter.files.get(path)?.content).toBe(content)
    expect(adapter.writes.some((write) => write.path === path)).toBe(false)
    adapter.deferredReadPaths.delete(path)
    expect(await toggleDataviewTask(task, true, () => true)).toBe('edited')
    expect(adapter.files.get(path)?.content).toBe(`- [-] Review ❌ ${localDay()}`)
  })

  it('writes Dataview tasks to the source draft and rejects stale or detached results', async () => {
    const adapter = await emptyVault('dataview-task-write')
    const path = 'source.md'
    const content = '# Work\r\n- [/] Review draft  📅 2027-01-05\r\n- [ ] Keep this'
    const dashboard = '```dataview\nTASK\n```'
    adapter.files.set(path, { content, stat: statFor(content, 1) })
    adapter.files.set('dashboard.md', { content: dashboard, stat: statFor(dashboard, 1) })
    await openFile(path, { groupId: 'main', preview: false })
    const secondary = splitPane('main', 'horizontal', 0.5)
    if (!secondary) throw new Error('missing secondary pane')
    await openFile('dashboard.md', { groupId: secondary, preview: false })
    const [task] = parseTasks(path, content)

    expect(await toggleDataviewTask(task, true, () => true)).toBe('edited')
    const expected = editTask(
      content,
      task,
      { marker: 'x' },
      localDay(),
      readPlannerSettings(undefined).statuses,
    )
    expect(expected).toContain(`[x] Review draft  📅 2027-01-05 ✅ ${localDay()}`)
    expect(state.session?.workspace.documents[path]?.content).toBe(expected)
    expect(activeDocument(secondary)?.content).toBe(dashboard)
    expect(await toggleDataviewTask(task, false, () => true)).toBe(false)
    expect(state.session?.workspace.documents[path]?.content).toBe(expected)
    const [beforeReplacement] = parseTasks(path, expected)
    const replacement = expected.replace('Review draft', 'Different task')
    expect(setDocContent(path, replacement)).toBe(true)
    expect(await toggleDataviewTask(beforeReplacement, false, () => true)).toBe(false)
    expect(state.session?.workspace.documents[path]?.content).toBe(replacement)

    const background = 'background.md'
    adapter.files.set(background, { content, stat: statFor(content, 1) })
    const [snapshot] = parseTasks(background, content)
    adapter.deferredReadPaths.add(background)
    let current = true
    const taskUpdate = toggleDataviewTask(snapshot, true, () => current)
    await vi.waitFor(() => expect(adapter.pendingReads.get(background)).toHaveLength(1))
    current = false
    adapter.resolveRead(background)
    expect(await taskUpdate).toBe(false)
    expect(adapter.files.get(background)?.content).toBe(content)
    expect(adapter.writes.some((write) => write.path === background)).toBe(false)
    adapter.deferredReadPaths.delete(background)
    expect(await toggleDataviewTask(snapshot, true, () => true)).toBe('edited')
    expect(adapter.files.get(background)?.content).toBe(expected)
    expect(adapter.writes.filter((write) => write.path === background)).toEqual([
      { path: background, content: expected },
    ])

    freezeEditorMutations()
    try {
      const [fresh] = parseTasks(path, replacement)
      expect(await toggleDataviewTask(fresh, false, () => true)).toBe(false)
      expect(state.session?.workspace.documents[path]?.content).toBe(replacement)
    } finally {
      unfreezeEditorMutations()
    }
  })

  it('rejects Dataview draft and disk writes when vault permission is lost', async () => {
    const adapter = new TestVault('dataview-task-no-permission', 'fsa')
    adapter.root.queryPermission = vi.fn(async (): Promise<PermissionState> => 'granted')
    const path = 'source.md'
    const background = 'background.md'
    const content = '- [ ] Keep this'
    adapter.files.set(path, { content, stat: statFor(content, 1) })
    await openVault(adapter)
    await openFile(path, { preview: false })
    adapter.files.set(background, { content, stat: statFor(content, 1) })

    const [snapshot] = parseTasks(background, content)
    adapter.deferredReadPaths.add(background)
    const pending = toggleDataviewTask(snapshot, true, () => true)
    await vi.waitFor(() => expect(adapter.pendingReads.get(background)).toHaveLength(1))
    adapter.root.queryPermission = vi.fn(async (): Promise<PermissionState> => 'denied')
    adapter.resolveRead(background)
    expect(await pending).toBe(false)

    const [task] = parseTasks(path, content)
    expect(await toggleDataviewTask(task, true, () => true)).toBe(false)
    expect(activeDocument()?.content).toBe(content)
    expect(adapter.files.get(background)?.content).toBe(content)
    expect(adapter.writes).toEqual([])
  })

  it('wraps same-group reorder and cross-pane tab movement without copying documents', async () => {
    const adapter = await emptyVault('move-tabs')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('b.md', { content: 'b', stat: statFor('b', 1) })
    await openFile('a.md', { preview: false })
    await openFile('b.md', { preview: false })
    const main = state.session?.workspace.groups[0]
    expect(main).toBeDefined()
    expect(moveWorkspaceTab('main', main?.tabs[0].id ?? '', 'main', 1)).toBe(true)

    const secondaryId = splitPane('main', 'horizontal', 0.5)
    expect(secondaryId).toBeTruthy()
    const source = state.session?.workspace.groups.find((group) => group.id === 'main')
    const secondary = state.session?.workspace.groups.find((group) => group.id === secondaryId)
    const sourceTab = source?.tabs.find((tab) => tab.path === 'a.md')
    const duplicate = secondary?.tabs.find((tab) => tab.path === 'a.md')
    await closeTab(duplicate?.id ?? '', secondaryId ?? '')

    expect(moveWorkspaceTab('main', sourceTab?.id ?? '', secondaryId ?? '', 0)).toBe(true)
    expect(state.session?.workspace.activeGroupId).toBe(secondaryId)
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === secondaryId)
        ?.tabs.some((tab) => tab.id === sourceTab?.id),
    ).toBe(true)
    expect(Object.keys(state.session?.workspace.documents ?? {}).sort()).toEqual(['a.md', 'b.md'])
  })

  it('forces a reread and conflict instead of reusing dirty content after a stat change', async () => {
    const adapter = await emptyVault('stat-guard')
    adapter.files.set('a.md', { content: 'disk a', stat: statFor('disk a', 1) })
    adapter.files.set('b.md', { content: 'disk b', stat: statFor('disk b', 1) })
    await openFile('a.md', { preview: false })
    const revision = activeDocument()?.revision ?? 0
    setDocContent('a.md', 'local a', revision)
    await openFile('b.md', { preview: false })
    adapter.files.set('a.md', { content: 'external a', stat: statFor('external a', 2) })
    const aTab = state.session?.workspace.groups[0].tabs.find((tab) => tab.path === 'a.md')
    expect(aTab).toBeDefined()

    await activateWorkspaceTab(aTab?.id ?? '')

    expect(activePath()).toBe('a.md')
    expect(activeDocument()?.content).toBe('local a')
    expect(activeDocument()?.conflict?.kind).toBe('external-change')
    expect(activeDocument()?.conflict?.diskContent).toBe('external a')
    expect(adapter.readCounts.get('a.md')).toBeGreaterThan(1)
  })

  it('keeps the newest open request active and supports close, reopen, and cycle', async () => {
    const adapter = await emptyVault('tab-race')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('b.md', { content: 'b', stat: statFor('b', 1) })
    adapter.deferredReadPaths.add('a.md')
    adapter.deferredReadPaths.add('b.md')

    const openingA = openFile('a.md', { preview: false })
    await Promise.resolve()
    const openingB = openFile('b.md', { preview: false })
    await Promise.resolve()
    adapter.resolveRead('b.md')
    await openingB
    adapter.resolveRead('a.md')
    expect(await openingA).toBe(false)
    expect(activePath()).toBe('b.md')

    adapter.deferredReadPaths.clear()
    expect(await openFile('a.md', { preview: false })).toBe(true)
    expect(activePath()).toBe('a.md')
    const closed = activeTab()
    await closeTab(closed?.id ?? '')
    expect(activePath()).toBe('b.md')
    expect(await reopenClosedTab()).toBe(true)
    expect(activePath()).toBe('a.md')
    await cycleWorkspaceTab('previous')
    expect(activePath()).toBe('b.md')
  })

  it('deletes every group reference and the exact draft after disk deletion', async () => {
    const adapter = new TestVault('delete-all')
    const diskStat = statFor('disk', 1)
    adapter.files.set('note.md', { content: 'disk', stat: diskStat })
    const session = restoredSession(adapter.vaultId, 'note.md', diskStat)
    session.workspace.groups.push({
      id: 'secondary',
      activeTabId: 'tab-secondary',
      tabs: [{ ...session.workspace.groups[0].tabs[0], id: 'tab-secondary' }],
    })
    session.workspace.layout = {
      kind: 'split',
      id: 'split-1',
      orientation: 'vertical',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'main' },
      second: { kind: 'pane', groupId: 'secondary' },
    }
    session.drafts['note.md'] = {
      path: 'note.md',
      content: 'draft',
      revision: 1,
      updatedAt: 1,
      baseStat: diskStat,
    }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)

    await deleteEntry('note.md')

    expect(state.session?.workspace.groups.every((group) => group.tabs.length === 0)).toBe(true)
    expect(state.session?.workspace.documents['note.md']).toBeUndefined()
    expect(state.session?.drafts['note.md']).toBeUndefined()
  })

  it('hydrates the successor selected when discovery prunes a missing active tab', async () => {
    const adapter = new TestVault('prune-successor')
    const missingStat = statFor('gone', 1)
    const successorStat = statFor('successor disk', 2)
    adapter.files.set('successor.md', { content: 'successor disk', stat: successorStat })
    const session = restoredSession(adapter.vaultId, 'missing.md', missingStat)
    session.workspace.groups[0].tabs.push({
      id: 'tab-successor',
      path: 'successor.md',
      pinned: true,
      preview: false,
      lastActiveAt: 0,
      view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
    })
    session.workspace.documents['successor.md'] = {
      path: 'successor.md',
      content: '',
      revision: 0,
      savedRevision: 0,
      baseStat: successorStat,
      conflict: null,
    }
    persistence.sessions.set(adapter.vaultId, session)

    await openVault(adapter)

    expect(activePath()).toBe('successor.md')
    expect(activeDocument()?.content).toBe('successor disk')
    expect(adapter.readCounts.get('successor.md')).toBe(1)
  })

  it('retries prune hydration when a concurrent reorder changes the successor', async () => {
    const adapter = new TestVault('prune-reorder')
    const missingStat = statFor('gone', 1)
    const bStat = statFor('disk b', 2)
    const cStat = statFor('disk c', 3)
    adapter.files.set('b.md', { content: 'disk b', stat: bStat })
    adapter.files.set('c.md', { content: 'disk c', stat: cStat })
    adapter.deferredReadPaths.add('b.md')
    const session = restoredSession(adapter.vaultId, 'missing.md', missingStat)
    for (const [id, path, stat] of [
      ['tab-b', 'b.md', bStat],
      ['tab-c', 'c.md', cStat],
    ] as const) {
      session.workspace.groups[0].tabs.push({
        id,
        path,
        pinned: true,
        preview: false,
        lastActiveAt: 0,
        view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
      })
      session.workspace.documents[path] = {
        path,
        content: '',
        revision: 0,
        savedRevision: 0,
        baseStat: stat,
        conflict: null,
      }
    }
    persistence.sessions.set(adapter.vaultId, session)

    const opening = openVault(adapter)
    await vi.waitFor(() => {
      expect(adapter.pendingReads.get('b.md')).toHaveLength(1)
    })
    expect(moveWorkspaceTab('main', 'tab-c', 'main', 1)).toBe(true)
    adapter.resolveRead('b.md')
    await opening

    expect(activePath()).toBe('c.md')
    expect(activeDocument()?.content).toBe('disk c')
    expect(adapter.readCounts.get('c.md')).toBe(1)
  })

  it('failed prehydration preserves concurrent edits and cross-pane moves', async () => {
    const adapter = await emptyVault('open-rollback-concurrent')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('b.md', { content: 'b', stat: statFor('b', 2) })
    adapter.files.set('bad.md', { content: 'bad', stat: statFor('bad', 3) })
    await openFile('a.md', { preview: false })
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    expect(secondaryId).toBeTruthy()
    await openFile('b.md', { groupId: secondaryId ?? '', preview: false })
    const secondaryA = state.session?.workspace.groups
      .find((group) => group.id === secondaryId)
      ?.tabs.find((tab) => tab.path === 'a.md')
    await closeTab(secondaryA?.id ?? '', secondaryId ?? '')
    const mainA = state.session?.workspace.groups
      .find((group) => group.id === 'main')
      ?.tabs.find((tab) => tab.path === 'a.md')
    adapter.deferredReadPaths.add('bad.md')

    const opening = openFile('bad.md', { groupId: 'main', preview: false })
    await vi.waitFor(() => {
      expect(adapter.pendingReads.get('bad.md')).toHaveLength(1)
    })
    const bDocument = state.session?.workspace.documents['b.md']
    expect(bDocument).toBeDefined()
    expect(setDocContent('b.md', 'concurrent edit', bDocument?.revision)).toBe(true)
    expect(moveWorkspaceTab('main', mainA?.id ?? '', secondaryId ?? '', 0)).toBe(true)
    adapter.rejectRead('bad.md', new Error('read failed'))

    expect(await opening).toBe(false)
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === 'main')
        ?.tabs.some((tab) => tab.path === 'bad.md'),
    ).toBe(false)
    expect(state.session?.workspace.documents['b.md']?.content).toBe('concurrent edit')
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === secondaryId)
        ?.tabs.some((tab) => tab.path === 'b.md'),
    ).toBe(true)
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === secondaryId)
        ?.tabs.some((tab) => tab.id === mainA?.id),
    ).toBe(true)
    expect(
      state.session?.workspace.groups.flatMap((group) =>
        group.tabs.filter((tab) => tab.id === mainA?.id),
      ),
    ).toHaveLength(1)
  })

  it('recovers a draft when its backing file is missing', async () => {
    const adapter = new TestVault('missing-draft')
    const session = restoredSession(adapter.vaultId, 'missing.md', statFor('old', 1))
    session.drafts['missing.md'] = {
      path: 'missing.md',
      content: 'surviving draft',
      revision: 3,
      updatedAt: 2,
      baseStat: statFor('old', 1),
    }
    persistence.sessions.set(adapter.vaultId, session)

    await openVault(adapter)

    expect(activeDocument()?.content).toBe('surviving draft')
    expect(activeDocument()?.baseStat).toBeNull()
    expect(activeDocument()?.revision).toBeGreaterThan(activeDocument()?.savedRevision ?? 0)
    expect(state.session?.drafts['missing.md']?.content).toBe('surviving draft')
  })

  it('allows independent pane opens to complete in parallel', async () => {
    const adapter = await emptyVault('parallel-pane-open')
    adapter.files.set('left.md', { content: 'left', stat: statFor('left', 1) })
    adapter.files.set('right.md', { content: 'right', stat: statFor('right', 1) })
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    if (!secondaryId) throw new Error('missing secondary pane')
    adapter.deferredReadPaths.add('left.md')
    adapter.deferredReadPaths.add('right.md')
    const left = openFile('left.md', { groupId: 'main', preview: false })
    const right = openFile('right.md', { groupId: secondaryId, preview: false })
    await vi.waitFor(() => {
      expect(adapter.pendingReads.get('left.md')).toHaveLength(1)
      expect(adapter.pendingReads.get('right.md')).toHaveLength(1)
    })
    adapter.resolveRead('right.md')
    adapter.resolveRead('left.md')

    await expect(Promise.all([left, right])).resolves.toEqual([true, true])
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === 'main')
        ?.tabs.find((tab) => tab.id === state.session?.workspace.groups[0].activeTabId)?.path,
    ).toBe('left.md')
    const secondary = state.session?.workspace.groups.find((group) => group.id === secondaryId)
    expect(secondary?.tabs.find((tab) => tab.id === secondary.activeTabId)?.path).toBe('right.md')
  })

  it('abandons activation when its pane closes during hydration', async () => {
    const adapter = await emptyVault('activate-close-pane-race')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('b.md', { content: 'b', stat: statFor('b', 1) })
    await openFile('a.md', { preview: false })
    await openFile('b.md', { preview: false })
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    const secondary = state.session?.workspace.groups.find((group) => group.id === secondaryId)
    const target = secondary?.tabs.find((tab) => tab.path === 'a.md')
    if (!secondaryId || !target) throw new Error('missing secondary target')
    adapter.files.set('a.md', { content: 'external a', stat: statFor('external a', 2) })
    adapter.deferredReadPaths.add('a.md')
    const activation = activateWorkspaceTab(target.id, secondaryId)
    await vi.waitFor(() => expect(adapter.pendingReads.get('a.md')).toHaveLength(1))
    expect(closePane(secondaryId)).toBe(true)
    adapter.resolveRead('a.md')

    await expect(activation).resolves.toBeUndefined()
    expect(state.session?.workspace.groups.some((group) => group.id === secondaryId)).toBe(false)
  })
  it('abandons activation when its tab moves to another pane during hydration', async () => {
    const adapter = await emptyVault('activate-move-pane-race')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('b.md', { content: 'b', stat: statFor('b', 1) })
    await openFile('a.md', { preview: false })
    await openFile('b.md', { preview: false })
    const target = state.session?.workspace.groups[0].tabs.find((tab) => tab.path === 'a.md')
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    if (!target || !secondaryId) throw new Error('missing activation target')
    const copies =
      state.session?.workspace.groups.find((group) => group.id === secondaryId)?.tabs ?? []
    for (const copy of [...copies]) await closeTab(copy.id, secondaryId)

    adapter.files.set('a.md', { content: 'external a', stat: statFor('external a', 2) })
    adapter.deferredReadPaths.add('a.md')
    const activation = activateWorkspaceTab(target.id, 'main')
    await vi.waitFor(() => expect(adapter.pendingReads.get('a.md')).toHaveLength(1))
    expect(moveWorkspaceTab('main', target.id, secondaryId, 0)).toBe(true)
    adapter.resolveRead('a.md')

    await expect(activation).resolves.toBeUndefined()
    expect(
      state.session?.workspace.groups
        .find((group) => group.id === secondaryId)
        ?.tabs.some((tab) => tab.id === target.id),
    ).toBe(true)
  })

  it('abandons a prepared open when its target pane closes during hydration', async () => {
    const adapter = await emptyVault('open-close-pane-race')
    adapter.files.set('slow.md', { content: 'slow', stat: statFor('slow', 1) })
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    if (!secondaryId) throw new Error('missing secondary pane')
    adapter.deferredReadPaths.add('slow.md')
    const opening = openFile('slow.md', { groupId: secondaryId, preview: false })
    await vi.waitFor(() => expect(adapter.pendingReads.get('slow.md')).toHaveLength(1))

    expect(closePane(secondaryId)).toBe(true)
    adapter.resolveRead('slow.md')

    await expect(opening).resolves.toBe(false)
    expect(state.session?.workspace.groups.some((group) => group.id === secondaryId)).toBe(false)
    expect(state.session?.workspace.documents['slow.md']).toBeUndefined()
  })

  it('uses a fresh tab id when an existing tab moves during hydration', async () => {
    const adapter = await emptyVault('open-moved-tab-race')
    adapter.files.set('note.md', { content: 'initial', stat: statFor('initial', 1) })
    await openFile('note.md', { preview: false })
    const original = state.session?.workspace.groups[0].tabs.find((tab) => tab.path === 'note.md')
    const secondaryId = splitPane('main', 'horizontal', 0.5)
    if (!original || !secondaryId) throw new Error('missing tab or secondary pane')
    const secondaryCopy = state.session?.workspace.groups
      .find((group) => group.id === secondaryId)
      ?.tabs.find((tab) => tab.path === 'note.md')
    if (!secondaryCopy) throw new Error('missing cloned tab')
    await closeTab(secondaryCopy.id, secondaryId)

    adapter.files.set('note.md', { content: 'external', stat: statFor('external', 2) })
    adapter.deferredReadPaths.add('note.md')
    const opening = openFile('note.md', { groupId: 'main', preview: false })
    await vi.waitFor(() => expect(adapter.pendingReads.get('note.md')).toHaveLength(1))
    expect(moveWorkspaceTab('main', original.id, secondaryId, 0)).toBe(true)
    adapter.resolveRead('note.md')

    await expect(opening).resolves.toBe(true)
    const noteTabs = state.session?.workspace.groups.flatMap((group) =>
      group.tabs.filter((tab) => tab.path === 'note.md'),
    )
    expect(noteTabs).toHaveLength(2)
    expect(new Set(noteTabs?.map((tab) => tab.id)).size).toBe(2)
  })

  it('rolls back the full workspace when a newly opened path cannot hydrate', async () => {
    const adapter = await emptyVault('open-rollback')
    adapter.files.set('kept.md', { content: 'kept', stat: statFor('kept', 1) })
    await openFile('kept.md', { preview: false })
    const beforeTabs = state.session?.workspace.groups[0].tabs.map((tab) => tab.id)

    expect(await openFile('missing.md')).toBe(false)

    expect(activePath()).toBe('kept.md')
    expect(activeDocument()?.content).toBe('kept')
    expect(state.session?.workspace.groups[0].tabs.map((tab) => tab.id)).toEqual(beforeTabs)
    expect(state.session?.workspace.documents['missing.md']).toBeUndefined()
  })

  it('hydrates an unrestored successor before close makes it editable', async () => {
    const adapter = new TestVault('close-hydrate')
    const aStat = statFor('disk a', 1)
    const bStat = statFor('disk b', 2)
    adapter.files.set('a.md', { content: 'disk a', stat: aStat })
    adapter.files.set('b.md', { content: 'disk b', stat: bStat })
    const session = restoredSession(adapter.vaultId, 'a.md', aStat)
    session.workspace.groups[0].tabs.push({
      id: 'tab-b',
      path: 'b.md',
      pinned: true,
      preview: false,
      lastActiveAt: 0,
      view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
    })
    session.workspace.documents['b.md'] = {
      path: 'b.md',
      content: '',
      revision: 0,
      savedRevision: 0,
      baseStat: bStat,
      conflict: null,
    }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)

    await closeTab('tab-main')

    expect(activePath()).toBe('b.md')
    expect(activeDocument()?.content).toBe('disk b')
    expect(adapter.readCounts.get('b.md')).toBe(1)
  })

  it('hydrates an unrestored successor before delete makes it editable', async () => {
    const adapter = new TestVault('delete-hydrate')
    const aStat = statFor('disk a', 1)
    const bStat = statFor('disk b', 2)
    adapter.files.set('a.md', { content: 'disk a', stat: aStat })
    adapter.files.set('b.md', { content: 'disk b', stat: bStat })
    const session = restoredSession(adapter.vaultId, 'a.md', aStat)
    session.workspace.groups[0].tabs.push({
      id: 'tab-b',
      path: 'b.md',
      pinned: true,
      preview: false,
      lastActiveAt: 0,
      view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
    })
    session.workspace.documents['b.md'] = {
      path: 'b.md',
      content: '',
      revision: 0,
      savedRevision: 0,
      baseStat: bStat,
      conflict: null,
    }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)

    await deleteEntry('a.md')

    expect(activePath()).toBe('b.md')
    expect(activeDocument()?.content).toBe('disk b')
    expect(adapter.readCounts.get('b.md')).toBe(1)
  })

  it('preserves edits and restarts draft/save scheduling after delete fails', async () => {
    const adapter = await emptyVault('delete-failure')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    adapter.deferRemove()
    const deleting = deleteEntry('note.md')
    await adapter.removeStarted
    const revision = activeDocument()?.revision ?? 0
    expect(setDocContent('note.md', 'typed during delete', revision)).toBe(true)
    adapter.rejectRemove(new Error('remove failed'))
    await deleting

    await flushPendingDrafts()
    expect(activeDocument()?.content).toBe('typed during delete')
    expect(state.session?.drafts['note.md']?.content).toBe('typed during delete')
    expect(await save('note.md')).toBe(true)
    expect(adapter.files.get('note.md')?.content).toBe('typed during delete')
  })

  it('restarts draft/save scheduling after a pending move fails', async () => {
    const adapter = await emptyVault('move-failure')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('old.md', { preview: false })
    adapter.deferMove()
    const moving = renameEntry('old.md', 'new.md')
    await adapter.moveStarted
    const revision = activeDocument()?.revision ?? 0
    expect(setDocContent('old.md', 'typed during move', revision)).toBe(true)
    adapter.rejectMove(new Error('move failed'))
    await moving

    await flushPendingDrafts()
    expect(state.session?.drafts['old.md']?.content).toBe('typed during move')
    expect(await save('old.md')).toBe(true)
    expect(adapter.files.get('old.md')?.content).toBe('typed during move')
  })
  it('surfaces journal evidence immediately after a move failure', async () => {
    const adapter = await emptyVault('journaled-move-failure')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('old.md', { preview: false })
    persistence.journals = [
      {
        ...completedMoveJournal(adapter.vaultId, 'old.md', 'new.md'),
        phase: 'committing',
      },
    ]
    adapter.recoveryEvidence = {
      source: 'matches',
      destination: 'changed',
      stage: 'matches',
    }
    adapter.deferMove()
    const moving = renameEntry('old.md', 'new.md')
    await adapter.moveStarted
    adapter.files.set('new.md', { content: 'partial', stat: statFor('partial', 1) })
    adapter.rejectMove(new Error('copy failed'))
    await moving

    expect(state.move.phase).toBe('needs-recovery')
    expect(state.move.recoveries).toHaveLength(1)
    expect(state.move.recoveries[0]?.evidence.destination).toBe('changed')
    adapter.recoveryEvidence = {
      source: 'matches',
      destination: 'unknown',
      stage: 'matches',
    }
    await resolveMoveRecovery('completed-move', 'discard-destination')
    expect(adapter.files.has('new.md')).toBe(true)
    expect(persistence.journals).toHaveLength(1)
    adapter.files.set('.opal-moves/completed-move/payload/staged.md', {
      content: 'staged',
      stat: statFor('staged', 1),
    })
    adapter.recoveryEvidence = {
      source: 'matches',
      destination: 'changed',
      stage: 'matches',
    }
    await resolveMoveRecovery('completed-move', 'preserve-both')
    expect(adapter.files.has('old.md')).toBe(true)
    expect(adapter.files.has('new.md')).toBe(true)
    expect(persistence.journals).toEqual([])
    expect(
      [...adapter.files.keys()].some((path) => path.startsWith('.opal-moves/completed-move')),
    ).toBe(false)
  })

  it('reports a denied preflight probe instead of moving or deleting', async () => {
    const adapter = await emptyVault('denied-preflight')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('old.md', { preview: false })
    adapter.probeError = new DOMException('Permission revoked', 'NotAllowedError')

    await renameEntry('old.md', 'new.md')
    expect(state.notice).toContain('Permission revoked')
    expect(adapter.files.has('old.md')).toBe(true)
    expect(activePath()).toBe('old.md')
    expect(state.move.phase).toBe('idle')

    state.notice = null
    await deleteEntry('absent.md')
    expect(state.notice).toContain('Permission revoked')
    expect(adapter.files.has('old.md')).toBe(true)

    adapter.probeError = null
    await renameEntry('old.md', 'new.md')
    expect(activePath()).toBe('new.md')
  })

  it('offers recovery after the user cancels a move that left staged files', async () => {
    const adapter = await emptyVault('cancelled-move')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'old.md', 'new.md')]
    adapter.recoveryEvidence = { source: 'matches', destination: 'missing', stage: 'matches' }
    adapter.deferMove()
    const moving = renameEntry('old.md', 'new.md')
    await adapter.moveStarted
    cancelMove()
    adapter.rejectMove(new DOMException('Move cancelled', 'AbortError'))
    await moving

    expect(state.move.phase).toBe('needs-recovery')
    expect(state.move.recoveries).toHaveLength(1)
  })

  it('opens the vault and leaves a move for the user when startup cannot verify it', async () => {
    const adapter = new TestVault('startup-unverifiable-move')
    adapter.inspectionError = new MoveManifestLimitError('Move manifest exceeds the file limit.')
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'source.md', 'destination.md')]

    await openVault(adapter)

    expect(state.move.phase).toBe('needs-recovery')
    expect(state.move.recoveries[0]?.evidence.source).toBe('unknown')
    expect(persistence.journals).toHaveLength(1)
  })

  it('keeps the workspace and journal when startup recovery finds changed evidence', async () => {
    const adapter = new TestVault('startup-changed-evidence')
    const stat = statFor('disk', 1)
    adapter.files.set('source.md', { content: 'disk', stat })
    adapter.files.set('destination.md', { content: 'disk', stat })
    adapter.recoverResult = 'needs-recovery'
    persistence.sessions.set(adapter.vaultId, restoredSession(adapter.vaultId, 'source.md', stat))
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'source.md', 'destination.md')]

    await openVault(adapter)

    expect(activePath()).toBe('source.md')
    expect(persistence.journals).toHaveLength(1)
    expect(state.move.phase).toBe('needs-recovery')
    expect(state.move.recoveries).toHaveLength(1)
  })

  it('does not remap tabs when a manual resume finds the evidence changed', async () => {
    const adapter = await emptyVault('resume-changed-evidence')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('old.md', { preview: false })
    persistence.journals = [
      { ...completedMoveJournal(adapter.vaultId, 'old.md', 'new.md'), phase: 'committing' },
    ]
    adapter.recoveryEvidence = { source: 'matches', destination: 'changed', stage: 'matches' }
    adapter.deferMove()
    const moving = renameEntry('old.md', 'new.md')
    await adapter.moveStarted
    adapter.rejectMove(new Error('copy failed'))
    await moving
    expect(state.move.phase).toBe('needs-recovery')

    adapter.recoveryEvidence = { source: 'matches', destination: 'missing', stage: 'matches' }
    adapter.recoverResult = 'needs-recovery'
    await resolveMoveRecovery('completed-move', 'resume')

    expect(activePath()).toBe('old.md')
    expect(persistence.journals).toHaveLength(1)
    expect(state.move.phase).toBe('needs-recovery')
    expect(state.move.error).toContain('evidence changed')
  })

  it('keeps typing into a note renamed to a prototype-shaped path', async () => {
    const adapter = await emptyVault('prototype-path-typing')
    adapter.files.set('plain.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('plain.md', { preview: false })
    await renameEntry('plain.md', '__proto__')
    expect(activePath()).toBe('__proto__')

    for (const text of ['a', 'ab', 'abc']) {
      expect(setDocContent('__proto__', text, activeDocument()?.revision)).toBe(true)
      expect(documentForPath('__proto__')?.content).toBe(text)
    }
    expect(Object.getPrototypeOf(state.session?.workspace.documents)).toBe(Object.prototype)
  })

  it('finishes committed move and delete reconciliation when session persistence fails', async () => {
    const adapter = await emptyVault('committed-persistence-failure')
    adapter.files.set('old.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('old.md', { preview: false })
    persistence.saveError = new Error('IndexedDB unavailable')

    await renameEntry('old.md', 'new.md')
    expect(activePath()).toBe('new.md')
    expect(adapter.files.has('old.md')).toBe(false)
    expect(adapter.files.has('new.md')).toBe(true)
    expect(vaultTree()?.children.some((entry) => entry.path === 'new.md')).toBe(true)
    expect(state.move.phase).toBe('idle')
    expect(state.notice).toContain('Move completed')

    await deleteEntry('new.md')
    expect(adapter.files.has('new.md')).toBe(false)
    expect(activePath()).toBeNull()
    expect(vaultTree()?.children.some((entry) => entry.path === 'new.md')).toBe(false)
    expect(state.notice).toContain('Delete completed')
    persistence.saveError = null
  })

  it('keeps edits made during the final session write instead of closing the vault', async () => {
    const adapter = await emptyVault('switch-late-edit')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    persistence.saveGate = { started: deferred<void>(), finish: deferred<void>() }
    const closing = showVaultSelector()
    await persistence.saveGate.started.promise
    expect(setDocContent('note.md', 'typed while closing')).toBe(true)
    persistence.saveGate.finish.resolve()
    await expect(closing).rejects.toThrow('workspace changed')
    expect(activeDocument()?.content).toBe('typed while closing')
    await showVaultSelector()
    expect(adapter.files.get('note.md')?.content).toBe('typed while closing')
    expect(state.status).toBe('gate')
  })

  it('retains the document and accepts a later refresh after access returns', async () => {
    const adapter = await emptyVault('reconnect')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    await ownershipTest.current?.release()
    adapter.probeError = new DOMException('Permission revoked', 'NotAllowedError')
    await ownershipTest.current?.acquire()
    expect(state.active).toBe(true)
    expect(state.notice).toContain('Permission revoked')
    expect(activeDocument()?.content).toBe('disk')
    adapter.probeError = null
    adapter.files.set('note.md', { content: 'updated', stat: statFor('updated', 2) })
    await openFile('note.md')
    expect(activeDocument()?.content).toBe('updated')
  })

  it('saves to disk and hands over ownership even when crash storage is full', async () => {
    const adapter = await emptyVault('full-recovery-storage')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md')
    setDocContent('note.md', 'last edit')
    persistence.saveError = new DOMException('Storage full', 'QuotaExceededError')
    try {
      await ownershipTest.current?.release()
      expect(adapter.files.get('note.md')?.content).toBe('last edit')
      expect(state.active).toBe(false)
      expect(state.notice).toContain('Workspace recovery state could not be saved')
    } finally {
      persistence.saveError = null
    }
  })

  it('surfaces background persistence failures while explicit flush still rejects', async () => {
    const adapter = await emptyVault('persistence-failure')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    persistence.saveError = new Error('IndexedDB unavailable')
    const revision = activeDocument()?.revision ?? 0
    setDocContent('note.md', 'dirty', revision)

    await vi.waitFor(() => {
      expect(state.notice).toContain('Workspace recovery state could not be saved')
    })
    await expect(flushSessionPersistence()).rejects.toThrow('IndexedDB unavailable')
    persistence.saveError = null
  })

  it('collapses the old always-open default once, then remembers intentional opens', async () => {
    const vaultId = 'legacy-sidebar'
    const legacy = createEmptyVaultSession(vaultId)
    legacy.preferences.sidebar.rightOpen = true
    persistence.sessions.set(vaultId, legacy)
    await emptyVault(vaultId)
    expect(state.ui.right).toBe(false)
    toggleRight()
    expect(state.ui).toMatchObject({ right: true, rightTab: 'focus' })
    await flushSessionPersistence()
    await emptyVault('other-sidebar')
    await emptyVault(vaultId)
    expect(state.ui).toMatchObject({ right: true, rightTab: 'focus' })
  })

  it('limits either separator before it would collapse a docked panel', async () => {
    const initial = window.innerWidth
    try {
      window.innerWidth = 900
      await emptyVault('resize-docked')
      setLeftWidth(520)
      expect(state.leftWidth).toBe(415)
      expect(state.ui.left).toBe(true)
      setLeftWidth(280)
      window.innerWidth = 1224
      syncSidebarVisibilityForViewport()
      toggleRight()
      setRightWidth(560)
      expect(state.rightWidth).toBe(454)
      expect(state.ui).toMatchObject({ left: true, right: true, drawer: null })
      setRightWidth(320)
      expect(state.rightWidth).toBe(320)
    } finally {
      window.innerWidth = initial
      syncSidebarVisibilityForViewport()
    }
  })

  it('opens Today by default and keeps transient drawers out of the saved layout', async () => {
    await emptyVault('today-panel')
    expect(state.ui).toMatchObject({ left: true, right: false, drawer: null })
    toggleRight()
    expect(state.ui).toMatchObject({ right: true, rightTab: 'focus' })
    setRightTab('tags')
    expect(state.ui.rightTab).toBe('tags')
    toggleRight()
    toggleRight()
    expect(state.ui).toMatchObject({ right: true, rightTab: 'focus' })

    const width = window.innerWidth
    try {
      window.innerWidth = 900
      syncSidebarVisibilityForViewport()
      expect(state.ui).toMatchObject({ left: true, right: false, drawer: null })
      toggleRight()
      expect(state.ui).toMatchObject({ left: true, drawer: 'right', rightTab: 'focus' })
      toggleRight()
      expect(state.ui.drawer).toBeNull()
      window.innerWidth = 641
      syncSidebarVisibilityForViewport()
      expect(state.ui).toMatchObject({ left: false, right: false, drawer: null })
      toggleLeft()
      expect(state.ui.drawer).toBe('left')
      toggleRight()
      expect(state.ui.drawer).toBe('right')
      expect(state.session?.preferences.sidebar).toMatchObject({ leftOpen: true, rightOpen: true })
    } finally {
      window.innerWidth = width
      syncSidebarVisibilityForViewport()
    }
    expect(state.ui).toMatchObject({ left: true, right: true, drawer: null })
  })

  it('restores distinct canonical explorer, sidebar, and view preferences per vault', async () => {
    const vaultA = await emptyVault('preferences-a')
    toggleFolder('Area/Child')
    toggleFolder('Area')
    toggleLeft()
    toggleRight()
    setLeftWidth(220)
    setRightWidth(500)
    setMode('source')
    await flushSessionPersistence()

    const vaultB = await emptyVault('preferences-b')
    toggleFolder('Projects')
    setLeftWidth(480)
    setRightWidth(240)
    setMode('read')
    await flushSessionPersistence()

    await openVault(new TestVault(vaultA.vaultId))
    expect(state.expanded).toEqual({ Area: true, 'Area/Child': true })
    expect(state.ui).toMatchObject({ left: false, right: true })
    expect(state.leftWidth).toBe(220)
    expect(state.rightWidth).toBe(500)
    expect(state.mode).toBe('source')
    expect(state.session?.preferences.expandedFolders).toEqual(['Area', 'Area/Child'])

    await openVault(new TestVault(vaultB.vaultId))
    expect(state.expanded).toEqual({ Projects: true })
    expect(state.ui).toMatchObject({ left: true, right: false })
    expect(state.leftWidth).toBe(480)
    expect(state.rightWidth).toBe(240)
    expect(state.mode).toBe('read')
    expect(state.session?.preferences.expandedFolders).toEqual(['Projects'])
  })

  it('aborts Forget without clearing state when a dirty document cannot save', async () => {
    const adapter = await emptyVault('forget-failure')
    adapter.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openFile('note.md', { preview: false })
    const revision = activeDocument()?.revision ?? 0
    setDocContent('note.md', 'unsaved', revision)
    adapter.writeError = new Error('write failed')

    await expect(forgetVaultOnThisDevice()).rejects.toThrow('resolve every note conflict')

    expect(persistence.clear).not.toHaveBeenCalled()
    expect(state.session?.vaultId).toBe(adapter.vaultId)
    expect(activeDocument()?.content).toBe('unsaved')
    expect(state.session?.drafts['note.md']?.content).toBe('unsaved')
  })

  it('clears move journals before resetting the selected vault session', async () => {
    const adapter = await emptyVault('forget')
    persistence.sessions.set(
      adapter.vaultId,
      restoredSession(adapter.vaultId, 'note.md', statFor('', 1)),
    )
    persistence.journals = [completedMoveJournal(adapter.vaultId, 'old.md', 'new.md')]
    const journalClearGate = Promise.withResolvers<void>()
    persistence.journalClearGate = journalClearGate

    const forgetting = forgetVaultOnThisDevice()
    await vi.waitFor(() => {
      expect(persistence.clearMoveJournals).toHaveBeenCalledWith(adapter.vaultId)
    })
    expect(state.session?.vaultId).toBe(adapter.vaultId)
    expect(persistence.clear).not.toHaveBeenCalled()

    journalClearGate.resolve()
    await forgetting

    expect(persistence.clear).toHaveBeenCalledWith(adapter.vaultId)
    expect(persistence.sessions.has(adapter.vaultId)).toBe(false)
    expect(persistence.journals).toEqual([])
    expect(state.session).toBeNull()
    expect(state.status).toBe('gate')
  })
  it('publishes a ready root before a deferred discovery scan completes', async () => {
    const adapter = new TestVault('deferred-root')
    adapter.files.set('note.md', { content: 'note', stat: statFor('note', 1) })
    adapter.deferDiscoveryAfterRoot = true

    const opening = openVault(adapter)
    await vi.waitFor(() => expect(state.discovery.phase).toBe('scanning'))

    expect(state.status).toBe('ready')
    expect(vaultTree()).toMatchObject({ path: '', children: [] })
    adapter.discoveryGates[0]?.resolve(undefined)
    await opening
    expect(state.discovery.phase).toBe('complete')
    expect(vaultTree()?.children.map((entry) => entry.path)).toEqual(['note.md'])
  })

  it('resolves links against notes discovered after a partial tree was used', async () => {
    const adapter = new TestVault('late-link-target')
    adapter.files.set('note.md', { content: 'note', stat: statFor('note', 1) })
    adapter.deferDiscoveryAfterRoot = true

    const opening = openVault(adapter)
    await vi.waitFor(() => expect(state.discovery.phase).toBe('scanning'))
    expect(resolveLink('note', resolveIndexForTree(vaultTree()))).toBeNull()

    adapter.discoveryGates[0]?.resolve(undefined)
    await opening
    expect(resolveLink('note', resolveIndexForTree(vaultTree()))).toBe('note.md')
  })

  it('aborts a stale generation and suppresses its later batches', async () => {
    const stale = new TestVault('stale')
    stale.files.set('stale.md', { content: 'stale', stat: statFor('stale', 1) })
    stale.deferDiscoveryAfterRoot = true
    const staleOpening = openVault(stale)
    await vi.waitFor(() => expect(stale.discoveryGates).toHaveLength(1))

    const current = new TestVault('current')
    current.files.set('current.md', { content: 'current', stat: statFor('current', 1) })
    await openVault(current)
    expect(stale.discoverySignals[0]?.aborted).toBe(true)

    stale.discoveryGates[0]?.resolve(undefined)
    await staleOpening
    expect(vaultTree()?.children.map((entry) => entry.path)).toEqual(['current.md'])
  })

  it('cancels stale discovery and patches an ordinary committed mutation incrementally', async () => {
    const adapter = await emptyVault('rediscovery')
    adapter.deferDiscoveryAfterRoot = true
    const staleScan = restartVaultDiscovery()
    await vi.waitFor(() => expect(adapter.discoveryGates).toHaveLength(1))
    adapter.files.set('external.md', { content: 'external', stat: statFor('external', 1) })
    const currentScan = restartVaultDiscovery()
    await vi.waitFor(() => expect(adapter.discoveryGates).toHaveLength(2))
    expect(adapter.discoverySignals.at(-2)?.aborted).toBe(true)
    adapter.discoveryGates[0]?.resolve(undefined)
    adapter.discoveryGates[1]?.resolve(undefined)
    await Promise.all([staleScan, currentScan])
    expect(vaultTree()?.children.map((entry) => entry.path)).toEqual(['external.md'])

    adapter.deferDiscoveryAfterRoot = false
    const scansBeforeCreate = adapter.discoverySignals.length
    expect(await createNote('', 'created')).toBe(true)
    expect(adapter.discoverySignals.length).toBe(scansBeforeCreate)
    expect(vaultTree()?.children.some((entry) => entry.path === 'created.md')).toBe(true)
  })

  it('prunes a clean restored tab only after matching discovery completes', async () => {
    const adapter = new TestVault('prune-after-complete')
    const missingStat = statFor('gone', 1)
    persistence.sessions.set(
      adapter.vaultId,
      restoredSession(adapter.vaultId, 'gone.md', missingStat),
    )
    adapter.deferDiscoveryAfterRoot = true
    const opening = openVault(adapter)
    await vi.waitFor(() => expect(adapter.discoveryGates).toHaveLength(1))

    expect(activePath()).toBe('gone.md')
    adapter.discoveryGates[0]?.resolve(undefined)
    await opening
    expect(activePath()).toBeNull()
  })

  it('does not let a later first discovered note override a user selection', async () => {
    const adapter = new TestVault('first-note-selection')
    adapter.files.set('a.md', { content: 'a', stat: statFor('a', 1) })
    adapter.files.set('selected.md', { content: 'selected', stat: statFor('selected', 1) })
    adapter.deferDiscoveryAfterRoot = true
    const opening = openVault(adapter)
    await vi.waitFor(() => expect(adapter.discoveryGates).toHaveLength(1))

    expect(await openFile('selected.md', { preview: false })).toBe(true)
    adapter.discoveryGates[0]?.resolve(undefined)
    await opening
    expect(activePath()).toBe('selected.md')
  })

  it('persists inherited template rules per vault and follows renamed rules and templates', async () => {
    const fs = new MemoryFileSystem({
      Library: { 'Default.md': 'Root {{title}}', 'Work.md': 'Work {{folder}}' },
      Area: { Nested: {} },
      Areas: {},
    })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'template-preferences')
    const session = createEmptyVaultSession(adapter.vaultId)
    session.preferences.planner = { ...readPlannerSettings(undefined), globalQuery: 'not done' }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)
    templateUI.configureTemplates.mockResolvedValue({
      folder: 'Library',
      rules: [
        { folder: '', template: 'Library/Default.md' },
        { folder: 'Area', template: 'Library/Work.md' },
      ],
    })
    await configureFolderTemplates()
    expect(await createNote('Area/Nested', 'Planning')).toBe(true)
    expect(await createNote('Areas', 'Nearby')).toBe(true)
    expect(await createNote('Library', 'New template')).toBe(true)
    expect(fs.text('Area/Nested/Planning.md')).toBe('Work Area/Nested')
    expect(fs.text('Areas/Nearby.md')).toBe('Root Nearby')
    expect(fs.text('Library/New template.md')).toBe('')

    await renameEntry('Library', 'Blueprints')
    await renameEntry('Blueprints/Work.md', 'Blueprints/Scoped.md')
    await renameEntry('Area', 'Company')
    await flushSessionPersistence()
    const restored = parseVaultSession(persistence.sessions.get(adapter.vaultId), adapter.vaultId)
    expect(restored.preferences).toMatchObject({
      templates: {
        folder: 'Blueprints',
        rules: expect.arrayContaining([
          { folder: '', template: 'Blueprints/Default.md' },
          { folder: 'Company', template: 'Blueprints/Scoped.md' },
        ]),
      },
      planner: { globalQuery: 'not done' },
    })
    const other = await emptyVault('template-other-vault')
    expect(await createNote('', 'Plain')).toBe(true)
    expect(other.files.get('Plain.md')?.content).toBe('')
    await openVault(adapter)
    expect(await createNote('Company/Nested', 'After moving')).toBe(true)
    expect(fs.text('Company/Nested/After moving.md')).toBe('Work Company/Nested')
    await deleteEntry('Blueprints/Scoped.md')
    expect(await createNote('Company/Nested', 'Missing template')).toBe(true)
    expect(fs.text('Company/Nested/Missing template.md')).toBe('')
    expect(state.notice).toContain('no longer exists')
  })

  it('creates explicitly templated notes only after all prompts are accepted', async () => {
    const fs = new MemoryFileSystem({
      Templates: { 'Plan.md': '{{title}}: {{prompt:Owner|Someone}}' },
      Work: {},
    })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'template-notes'))
    templateUI.promptTemplate.mockResolvedValueOnce('Plan').mockResolvedValueOnce('Ada')
    templateUI.chooseTemplate.mockResolvedValueOnce('Templates/Plan.md')
    await requestTemplatedNote('Work')
    expect(fs.text('Work/Plan.md')).toBe('Plan: Ada')
    expect(templateUI.chooseTemplate).toHaveBeenCalledWith(document.body, ['Templates/Plan.md'])

    templateUI.chooseTemplate.mockResolvedValueOnce(null)
    expect(await createNote('Work', 'No selection', true)).toBe(false)
    templateUI.chooseTemplate.mockResolvedValueOnce('Templates/Plan.md')
    templateUI.promptTemplate.mockResolvedValueOnce(null)
    expect(await createNote('Work', 'No answer', true)).toBe(false)
    expect(fs.exists('Work/No selection.md')).toBe(false)
    expect(fs.exists('Work/No answer.md')).toBe(false)
  })

  it('cancels a scoped template after a module cycle, vault switch or destination collision', async () => {
    const fs = new MemoryFileSystem({ Templates: { 'Brief.md': '{{prompt:Title|Brief}}' } })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'template-stale'))
    templateUI.configureTemplates.mockResolvedValue({
      folder: 'Templates',
      rules: [{ folder: '', template: 'Templates/Brief.md' }],
    })
    await configureFolderTemplates()

    const pending = deferred<string>()
    templateUI.promptTemplate.mockReturnValueOnce(pending.promise)
    const creating = createNote('', 'Disabled mid-prompt')
    await vi.waitFor(() => expect(templateUI.promptTemplate).toHaveBeenCalledTimes(1))
    const modules = { ...state.settings.modules }
    setSetting('modules', { ...modules, folders: false })
    setSetting('modules', modules)
    pending.resolve('Do not write')
    expect(await creating).toBe(false)
    expect(fs.exists('Disabled mid-prompt.md')).toBe(false)

    const collision = deferred<string>()
    templateUI.promptTemplate.mockReturnValueOnce(collision.promise)
    const colliding = createNote('', 'Collision')
    await vi.waitFor(() => expect(templateUI.promptTemplate).toHaveBeenCalledTimes(2))
    fs.putText('Collision.md', 'Existing external note')
    collision.resolve('Do not overwrite')
    expect(await colliding).toBe(false)
    expect(fs.text('Collision.md')).toBe('Existing external note')

    const switchVault = deferred<string>()
    templateUI.promptTemplate.mockReturnValueOnce(switchVault.promise)
    const stale = createNote('', 'Switched')
    await vi.waitFor(() => expect(templateUI.promptTemplate).toHaveBeenCalledTimes(3))
    const next = await emptyVault('template-stale-next')
    switchVault.resolve('Do not write to either vault')
    expect(await stale).toBe(false)
    expect(fs.exists('Switched.md')).toBe(false)
    expect(next.files.has('Switched.md')).toBe(false)
  })

  it('inserts against the active selection without applying a result over newer editor content', async () => {
    const fs = new MemoryFileSystem({
      'Page.md': 'Keep THIS here',
      Templates: { 'Quote.md': '{{selection}}\r\nis in {{title}} {{prompt:Suffix|!}}' },
    })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'template-insert'))
    await openFile('Page.md', { preview: false })
    setMode('source')
    const view = {
      state: EditorState.create({ doc: fs.text('Page.md'), selection: { anchor: 5, head: 9 } }),
      focus: vi.fn(),
      dispatch: vi.fn((transaction: TransactionSpec) => {
        view.state = view.state.update(transaction).state
        setDocContent('Page.md', view.state.doc.toString())
      }),
    }
    activeEditor.mockReturnValue(view)
    templateUI.chooseTemplate.mockResolvedValue('Templates/Quote.md')
    templateUI.promptTemplate.mockResolvedValueOnce('!')
    await insertTemplate()
    expect(activeDocument()?.content).toBe('Keep THIS\nis in Page ! here')
    expect(view.state.selection.main.anchor).toBe('Keep THIS\nis in Page !'.length)

    const prompt = deferred<string>()
    templateUI.promptTemplate.mockReturnValueOnce(prompt.promise)
    const inserting = insertTemplate()
    await vi.waitFor(() => expect(templateUI.promptTemplate).toHaveBeenCalledTimes(2))
    view.dispatch({ changes: { from: 0, insert: 'New draft: ' } })
    prompt.resolve('Ignored')
    await inserting
    expect(activeDocument()?.content).toBe('New draft: Keep THIS\nis in Page ! here')
    expect(view.dispatch).toHaveBeenCalledTimes(2)
  })

  it('creates only explicit project dashboards, respects existing folder notes and disables writes', async () => {
    const mark = '%% Waypoint %%'
    const fs = new MemoryFileSystem({
      Existing: { 'index.md': 'Unchanged legacy folder note' },
      'index.md': mark,
      Templates: { 'Base.md': 'From template' },
    })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'project-creation')
    const modules = { ...state.settings.modules }
    try {
      setSetting('modules', { ...modules, folders: false })
      await openVault(adapter)
      expect(fs.text('index.md')).toBe(mark)
      expect(await updateWaypoint('index.md')).toBe(false)
      expect(fs.text('index.md')).toBe(mark)
      expect(await createFolder('', 'Disabled', true)).toBe(false)
      expect(await createNote('', 'Disabled note', true)).toBe(false)
      await createFolderNote('Existing')
      expect(activePath()).toBe('Existing/index.md')
      setMode('read')
      expect(
        await createNote('Daily', '2026-03-15', false, {
          fallbackContent: '# 2026-03-15',
          createParent: true,
          preserveView: true,
        }),
      ).toBe(true)
      expect(fs.text('Daily/2026-03-15.md')).toBe('# 2026-03-15')
      expect(state.mode).toBe('read')

      setSetting('modules', modules)
      expect(await createFolder('', 'Plain')).toBe(true)
      expect(fs.exists('Plain/Plain.md')).toBe(false)
      templateUI.promptTemplate.mockResolvedValueOnce('Project')
      await requestProjectFolder()
      expect(activePath()).toBe('Project/Project.md')
      expect(activeDocument()?.content).toContain('## Open tasks & deadlines')
      expect(activeDocument()?.content).toContain('## Recent changes')
      await createFolderNote('Existing', true)
      expect(fs.exists('Existing/Existing.md')).toBe(false)
      expect(fs.text('Existing/index.md')).toBe('Unchanged legacy folder note')
      await createFolderNote('Plain', true)
      expect(activePath()).toBe('Plain/Plain.md')
      await refreshWaypointsFor('')
      await flushPendingSaveAsync()
      expect(fs.text('index.md')).toContain('[[Project/Project|Project]]')
    } finally {
      setSetting('modules', modules)
    }
  })

  it('refreshes both branches and nested indexes after moves and preserves dirty waypoint text', async () => {
    const marker = '%% Waypoint %%'
    const fs = new MemoryFileSystem({
      Area: {
        'index.md': `# Area\n\n${marker}`,
        Mid: {
          'Mid.md': `# Dashboard\n\n${marker}`,
          Sub: { 'Sub.md': marker, 'report.md': 'status' },
        },
      },
      Other: { 'index.md': marker },
    })
    await openVault(new HandleAdapter(fs.root, 'opfs', 'test', 'waypoint-subtree'))
    await renameEntry('Area/Mid', 'Other/Moved')
    await flushPendingSaveAsync()
    expect(fs.text('Area/index.md')).not.toContain('Mid')
    expect(fs.text('Other/index.md')).toContain('[[Other/Moved/Moved|Moved]]')
    expect(fs.text('Other/Moved/Moved.md')).toContain('[[Other/Moved/Sub/Sub|Sub]]')
    expect(fs.text('Other/Moved/Sub/Sub.md')).toContain('[[Other/Moved/Sub/report|report]]')
    expect(fs.text('Other/Moved/Sub/Sub.md')).not.toContain('Area/Mid')

    const home = 'Other/Moved/Moved.md'
    await openFile(home, { preview: false })
    expect(setDocContent(home, `Unsaved before\n\n${marker}\n\nUnsaved after`)).toBe(true)
    expect(await createNote('Other/Moved', 'New')).toBe(true)
    await refreshWaypointsFor('Other/Moved')
    expect(documentForPath(home)?.content).toContain('Unsaved before')
    expect(documentForPath(home)?.content).toContain('[[Other/Moved/New|New]]')
    expect(documentForPath(home)?.content).toContain('Unsaved after')

    expect(setDocContent(home, 'Removed the index marker')).toBe(true)
    expect(await save(home)).toBe(true)
    await refreshWaypointsFor('Other/Moved')
    await flushPendingSaveAsync()
    expect(fs.text('Other/index.md')).toContain('[[Other/Moved/New|New]]')
  })

  it('refreshes discoveries without rewriting a closed waypoint that has a crash draft', async () => {
    const path = 'Area/index.md'
    const marker = '%% Waypoint %%'
    const fs = new MemoryFileSystem({ '0.md': 'General', Area: { 'index.md': marker } })
    const adapter = new HandleAdapter(fs.root, 'opfs', 'test', 'waypoint-draft-discovery')
    const session = createEmptyVaultSession(adapter.vaultId)
    session.drafts[path] = {
      path,
      content: `Draft lead\n\n${marker}\n\nDraft tail`,
      revision: 1,
      updatedAt: 1,
      baseStat: await adapter.stat(path),
    }
    persistence.sessions.set(adapter.vaultId, session)
    await openVault(adapter)
    fs.putText('Area/External.md', 'added outside the app')
    await restartVaultDiscovery()
    expect(fs.text(path)).toBe(marker)
    expect(await openFile(path, { preview: false })).toBe(true)
    await refreshWaypointsFor('Area')
    expect(activeDocument()?.content).toContain('Draft lead')
    expect(activeDocument()?.content).toContain('[[Area/External|External]]')
    expect(activeDocument()?.content).toContain('Draft tail')
  })

  it('finalizes waypoint membership, coalesces ancestors, and rebuilds from discovery', async () => {
    const adapter = new WaypointVault('waypoint-runtime')
    adapter.files.set('Area/Area.md', {
      content: '# Area\n\n%% Waypoint %%\n',
      stat: statFor('# Area\n\n%% Waypoint %%\n', 1),
    })
    adapter.files.set('Area/Child/Child.md', {
      content: '# Child\n\n%% Waypoint %%\n',
      stat: statFor('# Child\n\n%% Waypoint %%\n', 1),
    })
    const selectedStat = statFor('selected', 1)
    adapter.files.set('selected.md', { content: 'selected', stat: selectedStat })
    persistence.sessions.set(
      adapter.vaultId,
      restoredSession(adapter.vaultId, 'selected.md', selectedStat),
    )
    await openVault(adapter)

    expect(state.waypoints.complete).toBe(true)
    expect(state.waypoints.folders).toEqual(['Area', 'Area/Child'])
    const generation = state.waypoints.generation
    const scansBeforeCreate = adapter.discoverySignals.length
    const areaReads = adapter.readCounts.get('Area/Area.md')
    const childReads = adapter.readCounts.get('Area/Child/Child.md')
    expect(await createNote('', 'new')).toBe(true)
    expect(adapter.discoverySignals.length).toBe(scansBeforeCreate)
    expect(adapter.readCounts.get('Area/Area.md')).toBe(areaReads)
    expect(adapter.readCounts.get('Area/Child/Child.md')).toBe(childReads)

    const childRefresh = refreshWaypointsFor('Area/Child')
    const duplicateChildRefresh = refreshWaypointsFor('Area/Child')
    const parentRefresh = refreshWaypointsFor('Area')
    expect(duplicateChildRefresh).toBe(childRefresh)
    expect(parentRefresh).toBe(childRefresh)
    await childRefresh

    await rebuildWaypointMembership()
    expect(state.waypoints.complete).toBe(true)
    expect(state.waypoints.generation).toBeGreaterThan(generation)
    expect(state.waypoints.folders).toEqual(['Area', 'Area/Child'])
  })

  it('publishes root before deferred custom waypoint config and classifies with its flag', async () => {
    const adapter = new TestVault('waypoint-custom-flag')
    const configPath = '.obsidian/plugins/waypoint/data.json'
    adapter.files.set(configPath, {
      content: JSON.stringify({ waypointFlag: '%% Custom Map %%' }),
      stat: statFor('config', 1),
    })
    adapter.files.set('index.md', {
      content: '# Root\n\n%% Custom Map %%\n',
      stat: statFor('custom', 1),
    })
    adapter.deferredReadPaths.add(configPath)
    const opening = openVault(adapter)
    await vi.waitFor(() => expect(adapter.pendingReads.get(configPath)).toHaveLength(1))
    expect(state.status).toBe('ready')
    expect(state.discovery.phase).toBe('scanning')
    expect(vaultTree()?.children).toEqual([])
    adapter.resolveRead(configPath)
    await opening
    expect(state.waypoints.complete).toBe(true)
    expect(state.waypoints.folders).toEqual([''])
  })

  it('keeps waypoint membership incomplete when a winning candidate read fails', async () => {
    const adapter = new WaypointVault('waypoint-read-failure')
    const area = '# Area\n\n%% Waypoint %%\n'
    const child = '# Child\n\n%% Waypoint %%\n'
    adapter.files.set('Area/Area.md', { content: area, stat: statFor(area, 1) })
    adapter.files.set('Area/Child/Child.md', { content: child, stat: statFor(child, 1) })
    const selectedStat = statFor('selected', 1)
    adapter.files.set('selected.md', { content: 'selected', stat: selectedStat })
    persistence.sessions.set(
      adapter.vaultId,
      restoredSession(adapter.vaultId, 'selected.md', selectedStat),
    )
    adapter.deferredReadPaths.add('Area/Area.md')
    const opening = openVault(adapter)
    await vi.waitFor(() => expect(adapter.pendingReads.get('Area/Area.md')).toHaveLength(1))
    adapter.rejectRead('Area/Area.md', new DOMException('Unreadable', 'NotReadableError'))
    await opening
    expect(state.discovery.phase).toBe('complete')
    expect(state.waypoints.complete).toBe(false)
    expect(state.waypoints.error).toContain('1 folder note')
    expect(state.waypoints.folders).toEqual(['Area/Child'])
    await deleteEntry('Area/Area.md')
    expect(state.waypoints.complete).toBe(true)
    expect(state.waypoints.error).toBeNull()
  })
  it('keeps incremental tree order and file extension identical to discovery', async () => {
    const adapter = new WaypointVault('incremental-tree-identity')
    const area = '# Area\n\n%% Waypoint %%\n'
    const child = '# Child\n\n%% Waypoint %%\n'
    adapter.files.set('Area/Area.md', { content: area, stat: statFor(area, 1) })
    adapter.files.set('Area/Child/Child.md', { content: child, stat: statFor(child, 1) })
    await openVault(adapter)
    adapter.files.set('z10.md', { content: '', stat: statFor('', 1) })
    adapter.files.set('z2.md', { content: '', stat: statFor('', 1) })
    commitCreatedFiles(['z10.md', 'z2.md'])
    expect(vaultTree()?.children.map((entry) => entry.path)).toEqual(['Area', 'z2.md', 'z10.md'])

    const extensionAdapter = new TestVault('incremental-extension-identity')
    extensionAdapter.files.set('asset.png', { content: 'bytes', stat: statFor('bytes', 1) })
    await openVault(extensionAdapter)
    await renameEntry('asset.png', 'asset.md')
    expect(vaultTree()?.children.find((entry) => entry.path === 'asset.md')).toMatchObject({
      kind: 'file',
      ext: 'md',
      basename: 'asset',
    })
  })

  it('rediscovers after an external entry-kind change', async () => {
    class KindChangingVault extends TestVault {
      sourceIsFolder = false

      override async stat(path: string): Promise<FileStat | null> {
        if (this.sourceIsFolder && path === 'asset.png') return null
        return super.stat(path)
      }

      override async exists(path: string): Promise<boolean> {
        if (this.sourceIsFolder && path === 'asset.png') return true
        return super.exists(path)
      }
    }

    const adapter = new KindChangingVault('incremental-kind-change')
    adapter.files.set('asset.png', { content: 'bytes', stat: statFor('bytes', 1) })
    await openVault(adapter)
    const discoveryCount = adapter.discoverySignals.length

    adapter.sourceIsFolder = true
    await renameEntry('asset.png', 'renamed')

    expect(adapter.discoverySignals.length).toBeGreaterThan(discoveryCount)
  })

  it('isolates queued waypoint refreshes from a newly opened vault', async () => {
    const oldVault = new WaypointVault('stale-waypoint-old')
    const oldArea = '# Area\n\n%% Waypoint %%\n'
    const oldChild = '# Child\n\n%% Waypoint %%\n'
    oldVault.files.set('Area/Area.md', { content: oldArea, stat: statFor(oldArea, 1) })
    oldVault.files.set('Area/Child/Child.md', { content: oldChild, stat: statFor(oldChild, 1) })
    await openVault(oldVault)
    oldVault.deferNextWrite()
    const staleRefresh = refreshWaypointsFor('Area')
    await oldVault.writeStarted
    const oldWritesBeforeSwitch = oldVault.writes.length

    const newVault = new WaypointVault('stale-waypoint-new')
    const newArea = '# Area\n\n%% Waypoint %%\n'
    const child = '# Child\n\n%% Waypoint %%\n'
    newVault.files.set('Area/Area.md', { content: newArea, stat: statFor(newArea, 1) })
    newVault.files.set('Area/Child/Child.md', { content: child, stat: statFor(child, 1) })
    await openVault(newVault)
    const currentRefresh = refreshWaypointsFor('Area')
    oldVault.resolveWrite(statFor('old updated', 2))
    await Promise.all([staleRefresh, currentRefresh])

    // The already-started old-vault write may land, but no additional stale write may begin.
    expect(oldVault.writes).toHaveLength(oldWritesBeforeSwitch)
    expect(state.session?.vaultId).toBe(newVault.vaultId)
  })

  it('does not create a folder note after the owning vault changes', async () => {
    const oldVault = new TestVault('stale-folder-note-old')
    oldVault.files.set('note.md', { content: 'disk', stat: statFor('disk', 1) })
    await openVault(oldVault)
    await openFile('note.md', { preview: false })
    setDocContent('note.md', 'dirty', activeDocument()?.revision ?? 0)
    oldVault.deferNextWrite()
    const creating = createFolderNote('Folder')
    await oldVault.writeStarted

    const newVault = new TestVault('stale-folder-note-new')
    await openVault(newVault)
    oldVault.resolveWrite(statFor('dirty', 2))
    await creating

    expect(oldVault.files.has('Folder/Folder.md')).toBe(false)
    expect(newVault.files.has('Folder/Folder.md')).toBe(false)
    expect(state.session?.vaultId).toBe(newVault.vaultId)
  })

  it('does not let a stale delete touch or reconcile a newly opened vault', async () => {
    const oldVault = new TestVault('stale-delete-old')
    oldVault.files.set('same.md', { content: 'old', stat: statFor('old', 1) })
    await openVault(oldVault)
    oldVault.deferRemove()
    const deleting = deleteEntry('same.md')
    await oldVault.removeStarted

    const newVault = new TestVault('stale-delete-new')
    newVault.files.set('same.md', { content: 'new', stat: statFor('new', 2) })
    await openVault(newVault)
    oldVault.resolveRemove()
    await deleting

    expect(newVault.files.get('same.md')?.content).toBe('new')
    expect(activePath()).toBe('same.md')
    expect(vaultTree()?.children.some((entry) => entry.path === 'same.md')).toBe(true)
  })
  it('safely switches from a real vault and resets only the demo workspace', async () => {
    const opfs = new MemoryFileSystem(
      {
        [DEMO_VAULT_DIR]: { 'Welcome.md': '# stale demo', 'Extra.md': '# stale' },
        'unrelated-cache': { 'keep.txt': 'keep me' },
      },
      'opfs',
    )
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { storage: { getDirectory: async () => opfs.root } },
    })
    const realVault = new TestVault('real-vault-id', 'fsa', 'My real vault')
    realVault.files.set('Private.md', { content: 'disk', stat: statFor('disk', 1) })
    await openVault(realVault)
    await openFile('Private.md', { preview: false })
    setDocContent('Private.md', 'saved before switching', activeDocument()?.revision ?? 0)
    persistence.sessions.set(
      DEMO_VAULT_ID,
      restoredSession(DEMO_VAULT_ID, 'Extra.md', statFor('# stale', 1)),
    )

    await switchToDemoVault({ reset: true })

    expect(realVault.files.get('Private.md')?.content).toBe('saved before switching')
    expect(realVault.writes).toContainEqual({
      path: 'Private.md',
      content: 'saved before switching',
    })
    expect(persistence.sessions.has('real-vault-id')).toBe(true)
    expect(persistence.clear).toHaveBeenCalledWith(DEMO_VAULT_ID)
    expect(persistence.clear).not.toHaveBeenCalledWith('real-vault-id')
    expect(persistence.clearPersistedVault).not.toHaveBeenCalled()
    expect(state).toMatchObject({
      status: 'ready',
      vaultName: 'Demo Vault',
      vaultKind: 'opfs',
      session: { vaultId: DEMO_VAULT_ID },
    })
    expect(activePath()).toBe('Welcome.md')
    expect(opfs.text('unrelated-cache/keep.txt')).toBe('keep me')
    expect(opfs.exists(`${DEMO_VAULT_DIR}/Extra.md`)).toBe(false)
    expect(opfs.text(`${DEMO_VAULT_DIR}/Welcome.md`)).toBe(
      DEMO_NOTES.find((note) => note.path === 'Welcome.md')?.content,
    )
  })

  it('keeps the real vault active when its pending edit cannot be saved for a switch', async () => {
    const opfs = new MemoryFileSystem(
      { [DEMO_VAULT_DIR]: { 'Welcome.md': '# existing demo' } },
      'opfs',
    )
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { storage: { getDirectory: async () => opfs.root } },
    })
    const realVault = new TestVault('blocked-real-vault', 'fsa', 'Private')
    realVault.files.set('Private.md', { content: 'disk', stat: statFor('disk', 1) })
    await openVault(realVault)
    await openFile('Private.md', { preview: false })
    setDocContent('Private.md', 'unsaved', activeDocument()?.revision ?? 0)
    realVault.writeError = new Error('disk unavailable')

    await expect(switchToDemoVault({ reset: true })).rejects.toThrow('resolve every note conflict')

    expect(state.session?.vaultId).toBe('blocked-real-vault')
    expect(activeDocument()?.content).toBe('unsaved')
    expect(opfs.text(`${DEMO_VAULT_DIR}/Welcome.md`)).toBe('# existing demo')
    expect(persistence.clear).not.toHaveBeenCalledWith(DEMO_VAULT_ID)
    expect(persistence.clearPersistedVault).not.toHaveBeenCalled()
  })
})
