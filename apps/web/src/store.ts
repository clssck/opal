import { emptyCanvas, parseCanvas } from '@opal/canvas-ui/file'
import type { DvTaskResult } from '@opal/core/dataview'
import { setDataviewTask } from '@opal/core/dataview/task-edit'
import { canFormat } from '@opal/core/format'
import { isCanvasPath } from '@opal/core/modules'
import {
  localDay,
  type PlannerSettings,
  type PlannerState,
  readPlannerSettings,
  statusFor,
  TaskPlanner,
  taskTogglePatch,
} from '@opal/core/planner'
import {
  describePreferences,
  parsePreferences,
  PREFERENCES_PATH,
  type PortablePreferences,
  serializePreferences,
} from '@opal/core/preferences'
import { folderHome, projectHome } from '@opal/core/project'
import {
  DEFAULT_SNIPPETS_TEMPLATE,
  parseSnippets,
  type Snippet,
  snippetsProblem,
  validSnippetPath,
} from '@opal/core/snippets'
import {
  cycleTaskLine,
  editTask,
  parseTasks,
  setTaskStatusLine,
  statusToChar,
  type TaskItem,
  type TaskStatus,
} from '@opal/core/tasks'
import { chooseTemplate, configureTemplates, promptTemplate } from '@opal/core/template-ui'
import {
  movedTemplates,
  readTemplateSettings,
  renderTemplate,
  templateFiles,
  templateFor,
  type TemplateContext,
  type TemplateSettings,
} from '@opal/core/templates'
import {
  findHeadingLine,
  generateTocList,
  hasToc,
  parseHeadings,
  updateTocInContent,
} from '@opal/core/toc'
import {
  generateWaypointList,
  hasWaypoint,
  setWaypointFlag,
  updateWaypointInContent,
} from '@opal/core/waypoint'
import {
  createWaypointMembershipState,
  type PendingWaypointRead,
  pendingWaypointReads,
  reduceWaypointMembership,
  waypointCandidateForPath,
  type WaypointMembershipState,
  winningWaypointCandidate,
} from '@opal/core/waypoint-membership'
import { createProjection, createSignal, createStore, getObserver } from 'solid-js'
import { isImagePath } from './markdown/util'
import { MetadataClient, MetadataClientError } from './metadata'
import { resolveLink } from './metadata/resolve'
import type { IndexProgress } from './metadata/types'
import { activeEditor } from './plugins/editor'
import type { InstalledServiceWorkerUpdate } from './pwa/runtime'
import { clampWidth, LEFT_BOUNDS, RIGHT_BOUNDS } from './resize'
import { dockedSidebars, sidebarBounds } from './responsive'
import {
  DEFAULT_SETTINGS,
  type OpalSettings,
  parseStoredSettings,
  SETTINGS_STORAGE_KEY,
  type SettingsWindowBounds,
} from './settings'
import { DEFAULT_FLAVOR, FLAVOR_STORAGE_KEY, type Flavor, isFlavor } from './theme/catppuccin'
import {
  type CreatorKind,
  type DiscoveryTreeState,
  EMPTY_DISCOVERY_TREE,
  entryName,
  entryNameError,
  findEntry,
  findFolder,
  folderNotePath,
  foldersForTree,
  markdownFilesForTree,
  reduceDiscoveryTree,
  resolveIndexForTree,
} from './tree'
import type { FileStat, TAbstractFile, TFolder } from './types'
import {
  ConflictError,
  classifyMoveRecovery,
  type DiscoveryEvent,
  ExistsError,
  type MoveJournalV1,
  type MoveProgress,
  MoveManifestLimitError,
  type MoveRecoveryAction,
  type MoveRecoveryEvidence,
  type ReadResult,
  type VaultAdapter,
  type VaultKind,
} from './vault/adapter'
import { DEMO_VAULT_ID } from './vault/demo'
import { openDemoVault } from './vault/open'
import { createVaultOwnership, type VaultOwnership } from './vault/ownership'
import {
  clearMoveJournal,
  clearMoveJournals,
  clearPersistedVault,
  loadMoveJournals,
} from './vault/persist'
import { compareNaturalNames, extOf, joinPath, nameOf, parentPath } from './vault/walk'
import { clearVaultSession, loadVaultSession, saveVaultSession } from './workspace/persist'
import {
  activateTab as activateTabTransition,
  closePane as closePaneTransition,
  closeTab as closeTabTransition,
  cycleTab as cycleTabTransition,
  deletePath as deleteSessionPath,
  limitTabs as limitSessionTabs,
  moveTab as moveTabTransition,
  openTab as openSessionTab,
  pinTab as pinSessionTab,
  removeDraft,
  renamePath,
  resizeSplit as resizeSplitTransition,
  setActiveGroup as setActiveGroupTransition,
  splitPane as splitPaneTransition,
  updateTabView as updateSessionTabView,
  upsertDraft,
} from './workspace/transitions'
import {
  cloneSessionPreferences,
  type CrashDraft,
  createEmptyVaultSession,
  DEFAULT_VAULT_SESSION_PREFERENCES,
  type DocumentSession,
  MAIN_PANE_GROUP_ID,
  type PaneGroup,
  type PaneLayoutNode,
  type TabViewState,
  type VaultSessionEnvelope,
  type VaultSessionPreferences,
  type WorkspaceTab,
} from './workspace/types'

export type ViewMode = 'source' | 'live' | 'read'
export type RightTab = 'backlinks' | 'outline' | 'tags' | 'properties' | 'focus'
const MODE_STORAGE_KEY = 'opal-mode'
const LEFT_WIDTH_KEY = 'opal-left-w'
const RIGHT_WIDTH_KEY = 'opal-right-w'

export type MetadataHealthStatus = 'idle' | 'starting' | 'ready' | 'failed'

export interface MetadataHealthError {
  code: 'cache-locked' | 'worker-init-failed' | 'worker-terminal' | 'operation-failed'
  message: string
}

export interface MetadataHealth {
  status: MetadataHealthStatus
  error: MetadataHealthError | null
}

export interface UiState {
  left: boolean
  right: boolean
  drawer: 'left' | 'right' | null
  rightTab: RightTab
  palette: boolean | 'tables'
  switcher: boolean
  search: boolean
  graph: boolean
  planner: boolean
  settings: boolean
}

export interface CreatorState {
  kind: CreatorKind
  /** Folder the new entry lands in; '' = vault root. */
  folder: string
}

export interface DiscoveryStatus {
  generation: number
  phase: 'idle' | 'scanning' | 'complete' | 'failed'
  scanned: number
  error: string | null
}

export interface MoveRecoveryItem {
  journal: MoveJournalV1
  evidence: MoveRecoveryEvidence
  recommended: MoveRecoveryAction
}

export interface MoveStatus {
  phase: 'idle' | 'moving' | 'cancelling' | 'needs-recovery' | 'failed'
  progress: MoveProgress | null
  error: string | null
  recoveries: readonly MoveRecoveryItem[]
}

export interface WaypointStatus {
  generation: number
  folders: readonly string[]
  complete: boolean
  error: string | null
}

export interface OpalState {
  status: 'gate' | 'opening' | 'ready'
  vaultName: string | null
  vaultKind: VaultKind | null
  active: boolean
  editorMutationFrozen: boolean
  discovery: DiscoveryStatus
  move: MoveStatus
  waypoints: WaypointStatus
  session: VaultSessionEnvelope | null
  activePaneId: string
  mode: ViewMode
  flavor: Flavor
  leftWidth: number
  rightWidth: number
  /** Documents whose latest disk write is in flight or failed, by path. */
  saveStatus: Record<string, 'saving' | 'failed'>
  notice: string | null
  /** Why the last vault open failed; shown on the start screen after it returns. */
  gateError: string | null
  installedServiceWorkerUpdate: InstalledServiceWorkerUpdate | null
  metadataHealth: MetadataHealth
  index: IndexProgress
  /** Bumped whenever the worker index changes, so resources refetch. */
  indexVersion: number
  ui: UiState
  creator: CreatorState | null
  expanded: Record<string, boolean>
  settings: OpalSettings
  snippets: Snippet[]
}

function readLocalStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function initialFlavor(): Flavor {
  const attr = document.documentElement.getAttribute('data-flavor')
  if (isFlavor(attr)) return attr
  const stored = readLocalStorage(FLAVOR_STORAGE_KEY)
  return isFlavor(stored) ? stored : DEFAULT_FLAVOR
}

// Commands can run back-to-back before Solid commits a frame. Keep their inputs
// in one immutable workspace; project it for per-property subscriptions in JSX
// and effects. Even latest() cannot read a write before the next flush.
type Workspace = Pick<
  OpalState,
  | 'status'
  | 'discovery'
  | 'move'
  | 'waypoints'
  | 'session'
  | 'editorMutationFrozen'
  | 'mode'
  | 'flavor'
  | 'leftWidth'
  | 'rightWidth'
  | 'ui'
  | 'creator'
  | 'expanded'
  | 'settings'
>

const closedOverlays = {
  palette: false,
  switcher: false,
  search: false,
  graph: false,
  planner: false,
}

let workspace: Workspace = {
  status: 'gate',
  discovery: { generation: 0, phase: 'idle', scanned: 0, error: null },
  move: { phase: 'idle', progress: null, error: null, recoveries: [] },
  waypoints: { generation: 0, folders: [], complete: false, error: null },
  session: null,
  editorMutationFrozen: false,
  mode: loadMode(),
  flavor: initialFlavor(),
  leftWidth: loadLeftWidth(),
  rightWidth: loadRightWidth(),
  ui: {
    ...dockedSidebars(window.innerWidth, DEFAULT_VAULT_SESSION_PREFERENCES.sidebar),
    drawer: null,
    rightTab: 'focus',
    ...closedOverlays,
    settings: false,
  },
  creator: null,
  expanded: {},
  settings: loadSettings(),
}
const [workspaceSource, publishWorkspace] = createSignal(workspace)
const workspaceView = createProjection(workspaceSource, undefined, {
  key: (item: { vaultId?: unknown; id?: unknown }) => {
    if (typeof item.vaultId === 'string') return item.vaultId
    return typeof item.id === 'string' ? item.id : undefined
  },
})
let imperativeView: Workspace | undefined

function updateWorkspace(changes: Partial<Workspace>): void {
  workspace = publishWorkspace({ ...workspace, ...changes })
  imperativeView = undefined
}

function readWorkspace(): Workspace {
  // Both views are read-only Solid proxies; never expose the command model's raw data.
  return getObserver() ? workspaceView : (imperativeView ??= createStore(workspace)[0])
}
const [state, setState] = createStore<OpalState>({
  get status() {
    return readWorkspace().status
  },
  vaultName: null,
  vaultKind: null,
  active: true,
  get discovery() {
    return readWorkspace().discovery
  },
  get move() {
    return readWorkspace().move
  },
  get waypoints() {
    return readWorkspace().waypoints
  },
  get session() {
    return readWorkspace().session
  },
  get activePaneId() {
    return readWorkspace().session?.workspace.activeGroupId ?? MAIN_PANE_GROUP_ID
  },
  get editorMutationFrozen() {
    return readWorkspace().editorMutationFrozen
  },
  get mode() {
    return readWorkspace().mode
  },
  get flavor() {
    return readWorkspace().flavor
  },
  get leftWidth() {
    return readWorkspace().leftWidth
  },
  get rightWidth() {
    return readWorkspace().rightWidth
  },
  get ui() {
    return readWorkspace().ui
  },
  get creator() {
    return readWorkspace().creator
  },
  get expanded() {
    return readWorkspace().expanded
  },
  get settings() {
    return readWorkspace().settings
  },
  saveStatus: {},
  notice: null,
  gateError: null,
  installedServiceWorkerUpdate: null,
  metadataHealth: { status: 'idle', error: null },
  index: { indexed: 0, total: 0, oversized: 0, done: true },
  indexVersion: 0,
  snippets: [],
})

// The discovered vault tree lives outside the store as immutable snapshots.
// `reduceDiscoveryTree` path-copies each changed branch, so publishing snapshots
// directly keeps identity meaningful (the resolve index caches by it) and avoids
// store wrapping/reconciling the whole tree on every discovery batch.
let currentTree: TFolder | null = null
const [treeView, publishTree] = createSignal<TFolder | null>(null)

export function vaultTree(): TFolder | null {
  return getObserver() ? treeView() : currentTree
}

function setVaultTree(tree: TFolder | null): void {
  currentTree = publishTree(tree)
}

export function freezeEditorMutations(): void {
  updateWorkspace({ editorMutationFrozen: true })
}

export function unfreezeEditorMutations(): void {
  updateWorkspace({ editorMutationFrozen: false })
}

export { state }

export function setInstalledServiceWorkerUpdate(update: InstalledServiceWorkerUpdate | null): void {
  setState((s) => {
    s.installedServiceWorkerUpdate = update
  })
}

export function clearInstalledServiceWorkerUpdate(): void {
  setInstalledServiceWorkerUpdate(null)
}

// Non-reactive singletons. Components reach these via the getters.
let adapter: VaultAdapter | null = null
let metadata: MetadataClient | null = null
let ownership: VaultOwnership | null = null
let sessionGeneration = 0
let ownershipReleasing = false

// Workspace mounts follow vault changes, not each new set of indexed results.
const [planner, setPlanner] = createSignal<TaskPlanner | null>(null)
let taskModuleSequence = 0
let unsubscribePlanner: (() => void) | undefined
const [plannerSnapshot, setPlannerSnapshot] = createSignal<PlannerState>()
const emptyPlannerSettings = readPlannerSettings(undefined)
let plannerTaskTimer: number | undefined
let plannerTaskRequest: Promise<TaskItem[]> | undefined
let indexedPlannerTasks: TaskItem[] | undefined
let plannerIndexRevision = 0
let loadedPlannerIndexRevision = -1
const plannerDraftTasks = new Map<string, { content: string; tasks: TaskItem[] }>()
let tabActivitySeq = 0
let tabIdSeq = 0
let navigationEpoch = 0
let selectionRequestSeq = 0
const paneNavigationRequests = new Map<string, number>()
let sessionPersistTimer: number | undefined
let backgroundPersistenceWarningShown = false
let workspaceStorageReadable = false
const saveTimers = new Map<string, number>()
const draftTimers = new Map<string, number>()
const inFlightSaves = new Map<string, Promise<boolean>>()
const hydratedPaths = new Set<string>()
const durableDraftWarnings = new Set<string>()
const pendingRenameSources = new Set<string>()
const pendingDeletePaths = new Set<string>()
let discoveryController: AbortController | null = null
let discoveryGeneration = 0
let discoveryTreeState: DiscoveryTreeState = EMPTY_DISCOVERY_TREE
let waypointMembership: WaypointMembershipState = createWaypointMembershipState()
let moveController: AbortController | null = null
let folderModuleEpoch = 0
let templateSettingsEpoch = 0
let waypointRefreshEpoch = 0
let waypointRefreshPending = new Set<string>()
let waypointRefreshOperation: Promise<void> | null = null
const folderNoteIO = new Map<string, Promise<void>>()
const recentlyClosed: Array<{ vaultId: string; groupId: string; path: string }> = []

let metadataStartScheduled = false
let metadataInitFinished = false
let metadataSessionId = 0
let metadataInitGeneration = 0
const pendingMetadataUpdates = new Map<string, { content: string; stat?: FileStat }>()

function resetWaypointRefreshQueue(): void {
  waypointRefreshEpoch += 1
  waypointRefreshPending = new Set<string>()
  waypointRefreshOperation = null
}

function invalidateNavigation(): void {
  navigationEpoch += 1
  selectionRequestSeq += 1
  paneNavigationRequests.clear()
}

function nextPaneNavigationRequest(groupId: string): number {
  const request = (paneNavigationRequests.get(groupId) ?? 0) + 1
  paneNavigationRequests.set(groupId, request)
  selectionRequestSeq += 1
  return request
}

function isCurrentPaneNavigation(groupId: string, request: number, epoch: number): boolean {
  return navigationEpoch === epoch && paneNavigationRequests.get(groupId) === request
}

function isMarkdownPath(path: string): boolean {
  return extOf(nameOf(path)) === 'md'
}

function disposeMetadataClient(): void {
  invalidatePlannerIndex()
  metadataInitGeneration++
  metadataSessionId++
  metadata?.dispose()
  metadata = null
  metadataStartScheduled = false
  metadataInitFinished = false
  pendingMetadataUpdates.clear()
  setState((s) => {
    s.metadataHealth.status = 'idle'
    s.metadataHealth.error = null
  })
}

function afterPaint(cb: () => void): void {
  if (document.visibilityState === 'visible') {
    requestAnimationFrame(() => window.setTimeout(cb, 0))
  } else {
    window.setTimeout(cb, 0)
  }
}

function markMarkdownOpenedForMetadata(path: string, content: string, stat?: FileStat): void {
  if (!isMarkdownPath(path)) return
  if (!metadataInitFinished) pendingMetadataUpdates.set(path, { content, stat })
  scheduleMetadataStartup()
}

function scheduleMetadataStartup(): void {
  const next = adapter
  if (!next || metadata || metadataStartScheduled || state.status !== 'ready') return
  metadataStartScheduled = true
  const vaultId = next.vaultId
  const sessionId = metadataSessionId
  afterPaint(() => {
    if (sessionId !== metadataSessionId) return
    metadataStartScheduled = false
    if (!adapter || adapter.vaultId !== vaultId || metadata || state.status !== 'ready') return
    startMetadataClient(adapter)
  })
}

function startMetadataClient(next: VaultAdapter): void {
  if (metadata) return
  const client = new MetadataClient()
  metadata = client
  metadataInitFinished = false
  setState((s) => {
    s.metadataHealth.status = 'starting'
    s.metadataHealth.error = null
  })
  client.onProgress((progress) => {
    if (metadata !== client) return
    setState((s) => {
      Object.assign(s.index, progress)
    })
  })
  client.onChange(() => {
    if (metadata !== client) return
    setState((s) => {
      s.indexVersion += 1
    })
    plannerIndexRevision++
    schedulePlannerTasks()
  })
  const vaultId = next.vaultId
  client.onTerminalError((error) => {
    if (error.code === 'disposed') return
    failMetadataClient(client, error, vaultId, 'worker-terminal')
  })
  initMetadataClient(client, next)
}

function initMetadataClient(client: MetadataClient, next: VaultAdapter): void {
  metadataInitFinished = false
  // Invalidate planner responses from before this scan, including folder deletes.
  plannerIndexRevision++
  const vaultId = next.vaultId
  const generation = ++metadataInitGeneration
  void client
    .init(next.root, vaultId)
    .then(() => {
      if (
        generation !== metadataInitGeneration ||
        metadata !== client ||
        adapter?.vaultId !== vaultId
      ) {
        return
      }
      metadataInitFinished = true
      setState((s) => {
        s.metadataHealth.status = 'ready'
        s.metadataHealth.error = null
      })
      flushPendingMetadataUpdates(client)
      plannerIndexRevision++
      schedulePlannerTasks()
      // Build the vault word model off the typing path. A failure here resurfaces
      // on the first completion request, which reports it.
      if (state.settings.wordCompletion === 'vault') void client.warmWordModel().catch(() => {})
    })
    .catch((error) => {
      if (
        generation !== metadataInitGeneration ||
        metadata !== client ||
        adapter?.vaultId !== vaultId ||
        isExpectedMetadataCancellation(error)
      ) {
        return
      }
      failMetadataClient(client, error, vaultId, 'worker-init-failed')
    })
}

function isExpectedMetadataCancellation(error: unknown): boolean {
  return (
    error instanceof MetadataClientError &&
    (error.code === 'disposed' || error.code === 'cancelled')
  )
}

function failMetadataClient(
  client: MetadataClient,
  error: unknown,
  vaultId: string,
  code: MetadataHealthError['code'],
): void {
  if (
    metadata !== client ||
    adapter?.vaultId !== vaultId ||
    isExpectedMetadataCancellation(error)
  ) {
    return
  }
  metadataInitGeneration++
  metadata = null
  metadataInitFinished = false
  pendingMetadataUpdates.clear()
  client.dispose()
  const detail = errMsg(error)
  setState((s) => {
    Object.assign(s.index, { indexed: 0, total: 0, oversized: 0, done: true })
    s.metadataHealth.status = 'failed'
    s.metadataHealth.error = {
      code: detail.includes('OPFS lock') ? 'cache-locked' : code,
      message: detail,
    }
  })
  invalidatePlannerIndex(detail)
  notify(metadataInitFailureNotice(error))
}

function sinkMetadataOperation(client: MetadataClient, operation: Promise<unknown>): void {
  const vaultId = adapter?.vaultId
  if (!vaultId) return
  void operation.catch((error) => {
    if (isExpectedMetadataCancellation(error)) return
    failMetadataClient(client, error, vaultId, 'operation-failed')
  })
}

export function retryMetadata(): void {
  const next = adapter
  if (!next || state.status !== 'ready') return
  disposeMetadataClient()
  startMetadataClient(next)
}

function metadataInitFailureNotice(err: unknown): string {
  const detail = errMsg(err)
  if (detail.includes('OPFS lock')) {
    return `Local search cache is locked by another Opal tab. Editing still works; close other Opal tabs or use Forget access/cache to retry. ${detail}`
  }
  return `Local search cache could not start. Editing still works; use Forget access/cache to rebuild it. ${detail}`
}

function flushPendingMetadataUpdates(client = metadata): void {
  if (!client || !metadataInitFinished || pendingMetadataUpdates.size === 0) return
  const updates = [...pendingMetadataUpdates]
  pendingMetadataUpdates.clear()
  for (const [path, { content, stat }] of updates) {
    sinkMetadataOperation(client, client.update(path, content, stat))
  }
}

function updateMetadata(path: string, content: string, stat: FileStat): void {
  if (!isMarkdownPath(path)) return
  if (!metadataInitFinished) pendingMetadataUpdates.set(path, { content, stat })
  const client = metadata
  if (client) sinkMetadataOperation(client, client.update(path, content, stat))
}

function forgetPendingMetadataPath(path: string): void {
  pendingMetadataUpdates.delete(path)
  const prefix = `${path}/`
  for (const pending of pendingMetadataUpdates.keys()) {
    if (pending.startsWith(prefix)) pendingMetadataUpdates.delete(pending)
  }
}

function removeMetadata(path: string): void {
  forgetPendingMetadataPath(path)
  const client = metadata
  if (client) sinkMetadataOperation(client, client.remove(path))
}

function renamePendingMetadataPath(from: string, to: string): void {
  const prefix = `${from}/`
  for (const [path, update] of [...pendingMetadataUpdates]) {
    if (path === from || path.startsWith(prefix)) {
      pendingMetadataUpdates.delete(path)
      pendingMetadataUpdates.set(path === from ? to : to + path.slice(from.length), update)
    }
  }
}

function renameMetadata(from: string, to: string): void {
  renamePendingMetadataPath(from, to)
  const client = metadata
  if (client) sinkMetadataOperation(client, client.rename(from, to))
}

function reindexMetadata(): void {
  const client = metadata
  if (!client || !adapter) return
  initMetadataClient(client, adapter)
}

export function getAdapter(): VaultAdapter | null {
  return adapter
}

export function getMetadata(): MetadataClient | null {
  return metadata
}

function nextTabActivity(): number {
  tabActivitySeq += 1
  return tabActivitySeq
}

function nextTabId(): string {
  tabIdSeq += 1
  const random = window.crypto?.randomUUID?.()
  return random ? `tab-${random}` : `tab-${sessionGeneration}-${tabIdSeq}`
}

function tabLimitOptions() {
  return { enabled: state.settings.tabOpenLimitEnabled, limit: state.settings.tabOpenLimit }
}

export function paneById(groupId: string): PaneGroup | null {
  return state.session?.workspace.groups.find((group) => group.id === groupId) ?? null
}

export function activePane(): PaneGroup | null {
  return paneById(state.activePaneId)
}

export function paneTabs(groupId: string = state.activePaneId): readonly WorkspaceTab[] {
  return paneById(groupId)?.tabs ?? []
}

export function activeTab(groupId: string = state.activePaneId): WorkspaceTab | null {
  const group = paneById(groupId)
  return group?.tabs.find((tab) => tab.id === group.activeTabId) ?? null
}

export function activePath(groupId: string = state.activePaneId): string | null {
  return activeTab(groupId)?.path ?? null
}

export function documentForPath(path: string | null): DocumentSession | null {
  if (!path || !state.session || !Object.hasOwn(state.session.workspace.documents, path))
    return null
  return state.session.workspace.documents[path]
}

export function activeDocument(groupId: string = state.activePaneId): DocumentSession | null {
  return documentForPath(activePath(groupId))
}

function pathWithin(path: string | null, target: string): boolean {
  return path === target || path?.startsWith(`${target}/`) === true
}

function sameStat(left: DocumentSession['baseStat'], right: DocumentSession['baseStat']): boolean {
  return (
    left === right ||
    (left !== null &&
      right !== null &&
      left.size === right.size &&
      left.mtimeMs === right.mtimeMs &&
      (!left.textDigest || !right.textDigest || left.textDigest === right.textDigest))
  )
}

function defineRecordValue<T>(record: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function clonePaneLayout(layout: PaneLayoutNode): PaneLayoutNode {
  if (layout.kind === 'pane') return { ...layout }
  return {
    ...layout,
    first: clonePaneLayout(layout.first),
    second: clonePaneLayout(layout.second),
  }
}

function cloneSession(envelope: VaultSessionEnvelope): VaultSessionEnvelope {
  const documents: Record<string, DocumentSession> = {}
  for (const [path, document] of Object.entries(envelope.workspace.documents)) {
    defineRecordValue(documents, path, {
      ...document,
      baseStat: document.baseStat ? { ...document.baseStat } : null,
      conflict: document.conflict
        ? {
            ...document.conflict,
            diskStat: document.conflict.diskStat ? { ...document.conflict.diskStat } : null,
          }
        : null,
    })
  }
  const drafts: VaultSessionEnvelope['drafts'] = {}
  for (const [path, draft] of Object.entries(envelope.drafts)) {
    defineRecordValue(drafts, path, {
      ...draft,
      baseStat: draft.baseStat ? { ...draft.baseStat } : null,
    })
  }
  return {
    version: envelope.version,
    vaultId: envelope.vaultId,
    preferences: cloneSessionPreferences(envelope.preferences),
    workspace: {
      groups: envelope.workspace.groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({
          ...tab,
          view: { scrollTop: tab.view.scrollTop, selection: { ...tab.view.selection } },
        })),
      })),
      documents,
      activeGroupId: envelope.workspace.activeGroupId,
      layout: clonePaneLayout(envelope.workspace.layout),
    },
    drafts,
  }
}

function persistableSession(envelope: VaultSessionEnvelope): VaultSessionEnvelope {
  const copy = cloneSession(envelope)
  for (const document of Object.values(copy.workspace.documents)) {
    document.content = ''
    document.revision = document.savedRevision
    document.conflict = null
  }
  return copy
}

function replaceSession(next: VaultSessionEnvelope, persist = true): void {
  const documentsChanged = next.workspace.documents !== workspace.session?.workspace.documents
  updateWorkspace({ session: next })
  if (persist) scheduleSessionPersistence()
  if (documentsChanged && plannerDraftTasks.size) schedulePlannerTasks()
}

function updateSessionPreferences(
  update: (preferences: VaultSessionPreferences) => VaultSessionPreferences,
): void {
  const session = workspace.session
  if (!session) return
  replaceSession({ ...session, preferences: update(session.preferences) })
}

function renameSessionPath(
  session: VaultSessionEnvelope,
  from: string,
  to: string,
): VaultSessionEnvelope {
  const next = renamePath(session, from, to)
  const settings = next.preferences.templates
  if (!settings) return next
  const templates = movedTemplates(settings, from, to)
  if (templates === settings) return next
  templateSettingsEpoch += 1
  return { ...next, preferences: { ...next.preferences, templates } }
}

function expandedFolderRecord(paths: readonly string[]): Record<string, boolean> {
  const expanded: Record<string, boolean> = {}
  for (const path of paths) defineRecordValue(expanded, path, true)
  return expanded
}

function setFolderExpanded(path: string, expanded: boolean): void {
  const folders = new Set(
    Object.entries(workspace.expanded)
      .filter(([, isExpanded]) => isExpanded)
      .map(([folder]) => folder),
  )
  if (expanded) folders.add(path)
  else folders.delete(path)
  const expandedFolders = [...folders].sort()
  updateWorkspace({ expanded: expandedFolderRecord(expandedFolders) })
  updateSessionPreferences((preferences) => ({ ...preferences, expandedFolders }))
}

function scheduleSessionPersistence(): void {
  window.clearTimeout(sessionPersistTimer)
  sessionPersistTimer = window.setTimeout(() => {
    void persistSessionNow().catch(reportBackgroundPersistenceFailure)
  }, 250)
}

export async function flushSessionPersistence(): Promise<void> {
  window.clearTimeout(sessionPersistTimer)
  sessionPersistTimer = undefined
  await persistSessionNow()
}

async function persistSessionNow(): Promise<void> {
  const session = workspace.session
  const currentAdapter = adapter
  if (!session || !currentAdapter || session.vaultId !== currentAdapter.vaultId) return
  if (!workspaceStorageReadable || !ownership?.holdsLock()) return
  await saveVaultSession(currentAdapter.vaultId, persistableSession(session))
}

function reportBackgroundPersistenceFailure(error: unknown): void {
  if (backgroundPersistenceWarningShown) return
  backgroundPersistenceWarningShown = true
  notify(`Workspace recovery state could not be saved on this device: ${errMsg(error)}`)
}

function cancelAllSessionTimers(): void {
  window.clearTimeout(sessionPersistTimer)
  sessionPersistTimer = undefined
  for (const timer of saveTimers.values()) window.clearTimeout(timer)
  for (const timer of draftTimers.values()) window.clearTimeout(timer)
  saveTimers.clear()
  draftTimers.clear()
}

export async function readNoteForExport(path: string): Promise<{ path: string; content: string }> {
  if (isCanvasPath(path)) throw new Error('Export canvases from the canvas editor.')
  const document = documentForPath(path)
  if (document && document.revision !== document.savedRevision) {
    return { path, content: document.content }
  }
  if (!adapter) throw new Error('No vault is open.')
  const { content } = await adapter.read(path)
  return { path, content }
}

export async function forgetVaultOnThisDevice(): Promise<void> {
  const vaultId = adapter?.vaultId ?? state.session?.vaultId
  await flushPendingDrafts()
  if (!(await flushPendingSaveAsync())) {
    throw new Error('Save or resolve every note conflict before forgetting this vault.')
  }
  await flushSessionPersistence()
  cancelAllSessionTimers()
  const client = metadata ?? new MetadataClient()
  const disposeTemporaryClient = client !== metadata
  let purged = false
  try {
    await client.purgeLocalIndexes()
    purged = true
    client.dispose()
    if (!disposeTemporaryClient && metadata === client) metadata = null
    if (vaultId) await clearMoveJournals(vaultId)
    await clearPersistedVault()
    if (vaultId) await clearVaultSession(vaultId)
  } catch (err) {
    if (!purged && disposeTemporaryClient) client.dispose()
    throw err
  }
  resetVaultSession()
}

export interface SwitchToDemoVaultOptions {
  /** Recreate the sandboxed demo contents and discard only its saved workspace. */
  reset?: boolean
}

/**
 * Flush and close the active vault before entering the sandboxed OPFS demo.
 * Closing here deliberately does not call clearPersistedVault(), so switching
 * away from a real File System Access vault preserves its saved handle, files,
 */
export async function switchToDemoVault(options: SwitchToDemoVaultOptions = {}): Promise<void> {
  await showVaultSelector()
  if (options.reset) await clearVaultSession(DEMO_VAULT_ID)
  const demo = await openDemoVault({ reset: options.reset })
  await openVault(demo)
  if (options.reset) await openFile('Welcome.md', { preview: false })
}

/** Close the current session without forgetting its folder handle or local data. */
export async function showVaultSelector(): Promise<void> {
  if (!adapter) return
  const generation = sessionGeneration
  await flushPendingDrafts()
  if (generation !== sessionGeneration || !(await flushPendingSaveAsync())) {
    throw new Error('Save or resolve every note conflict before switching vaults.')
  }
  await flushSessionPersistence()
  if (
    generation !== sessionGeneration ||
    Object.values(state.session?.workspace.documents ?? {}).some(
      (document) => document.revision !== document.savedRevision,
    )
  )
    throw new Error('The workspace changed while closing. Save your edits and try again.')
  resetVaultSession()
}

function resetVaultSession(): void {
  sessionGeneration += 1
  disposePlanner()
  ownershipReleasing = false
  invalidateNavigation()
  clearSaveStatus()
  discoveryController?.abort(new DOMException('Vault closed', 'AbortError'))
  discoveryController = null
  moveController?.abort(new DOMException('Vault closed', 'AbortError'))
  moveController = null
  cancelAllSessionTimers()
  hydratedPaths.clear()
  folderNoteIO.clear()
  durableDraftWarnings.clear()
  backgroundPersistenceWarningShown = false
  recentlyClosed.length = 0
  pendingRenameSources.clear()
  pendingDeletePaths.clear()
  ownership?.dispose()
  ownership = null
  disposeMetadataClient()
  adapter = null
  discoveryTreeState = EMPTY_DISCOVERY_TREE
  waypointMembership = createWaypointMembershipState(++discoveryGeneration)
  resetWaypointRefreshQueue()
  setWaypointFlag('%% Waypoint %%')
  setVaultTree(null)
  updateWorkspace({
    status: 'gate',
    discovery: { generation: discoveryGeneration, phase: 'idle', scanned: 0, error: null },
    waypoints: { generation: discoveryGeneration, folders: [], complete: false, error: null },
    session: null,
    expanded: {},
    creator: null,
    ui: { ...workspace.ui, ...closedOverlays, settings: false },
  })
  setState((s) => {
    s.vaultName = null
    s.vaultKind = null
    s.active = true
    s.notice = null
    Object.assign(s.index, { indexed: 0, total: 0, oversized: 0, done: true })
    s.indexVersion += 1
    s.snippets = []
  })
}
function entryAtPath(entry: TAbstractFile, from: string, to: string): TAbstractFile {
  const path = entry.path === from ? to : `${to}${entry.path.slice(from.length)}`
  const name = nameOf(path)
  if (entry.kind === 'file') {
    return {
      ...entry,
      path,
      name,
      basename: name.replace(/\.[^.]+$/u, ''),
      ext: extOf(name),
    }
  }
  return {
    ...entry,
    path,
    name,
    children: entry.children.map((child) => entryAtPath(child, from, to)),
  }
}

function insertTreeEntry(folder: TFolder, parent: string, entry: TAbstractFile): TFolder | null {
  if (folder.path === parent) {
    if (folder.children.some((child) => child.path === entry.path)) return folder
    return {
      ...folder,
      children: [...folder.children, entry].sort((left, right) => {
        if (left.kind !== right.kind) return left.kind === 'folder' ? -1 : 1
        return compareNaturalNames(left.name, right.name)
      }),
    }
  }
  for (let index = 0; index < folder.children.length; index++) {
    const child = folder.children[index]
    if (child?.kind !== 'folder') continue
    const updated = insertTreeEntry(child, parent, entry)
    if (!updated) continue
    const children = folder.children.slice()
    children[index] = updated
    return { ...folder, children }
  }
  return null
}

function removeTreeEntry(
  folder: TFolder,
  path: string,
): { tree: TFolder; entry: TAbstractFile } | null {
  const direct = folder.children.findIndex((child) => child.path === path)
  if (direct >= 0) {
    const entry = folder.children[direct]
    if (!entry) return null
    return { tree: { ...folder, children: folder.children.toSpliced(direct, 1) }, entry }
  }
  for (let index = 0; index < folder.children.length; index++) {
    const child = folder.children[index]
    if (child?.kind !== 'folder') continue
    const removed = removeTreeEntry(child, path)
    if (!removed) continue
    const children = folder.children.slice()
    children[index] = removed.tree
    return { tree: { ...folder, children }, entry: removed.entry }
  }
  return null
}

function patchCreatedEntry(path: string, kind: 'file' | 'folder', content?: string): boolean {
  const root = vaultTree()
  if (!root || state.discovery.phase !== 'complete') return false
  const name = nameOf(path)
  const entry: TAbstractFile =
    kind === 'folder'
      ? { kind: 'folder', path, name, children: [] }
      : {
          kind: 'file',
          path,
          name,
          basename: name.replace(/\.[^.]+$/u, ''),
          ext: extOf(name),
          stat: { size: 0, mtimeMs: 0 },
        }
  const tree = insertTreeEntry(root, parentPath(path), entry)
  if (!tree) return false
  setVaultTree(tree)
  if (content !== undefined) recordWaypointContent(path, content)
  else {
    applyWaypointTransition(
      { type: 'candidate-upsert', path, generation: waypointMembership.generation },
      false,
    )
    publishWaypointMembership(pendingWaypointReads(waypointMembership).length === 0)
    if (adapter) inspectPendingWaypointCandidates(adapter)
  }
  return true
}

function patchDeletedEntry(path: string): boolean {
  const root = vaultTree()
  if (!root || state.discovery.phase !== 'complete') return false
  const removed = removeTreeEntry(root, path)
  if (!removed) return false
  setVaultTree(removed.tree)
  applyWaypointTransition(
    { type: 'delete', path, generation: waypointMembership.generation },
    false,
  )
  syncWaypointReadErrors()
  publishWaypointMembership(pendingWaypointReads(waypointMembership).length === 0)
  if (adapter) inspectPendingWaypointCandidates(adapter)
  return true
}

function patchMovedEntry(from: string, to: string, actualKind: TAbstractFile['kind']): boolean {
  const root = vaultTree()
  if (!root || state.discovery.phase !== 'complete') return false
  const removed = removeTreeEntry(root, from)
  if (!removed || removed.entry.kind !== actualKind) return false
  const tree = insertTreeEntry(removed.tree, parentPath(to), entryAtPath(removed.entry, from, to))
  if (!tree) return false
  setVaultTree(tree)
  applyWaypointTransition(
    {
      type: 'rename',
      from,
      to,
      generation: waypointMembership.generation,
    },
    false,
  )
  syncWaypointReadErrors()
  publishWaypointMembership(
    pendingWaypointReads(waypointMembership).length === 0 && waypointReadErrors.size === 0,
  )
  if (adapter) inspectPendingWaypointCandidates(adapter)
  return true
}

export function commitCreatedFiles(paths: readonly string[]): void {
  let unsafe = false
  for (const path of paths) unsafe = !patchCreatedEntry(path, 'file') || unsafe
  if (unsafe) void restartVaultDiscovery()
  else
    for (const path of paths) if (isMarkdownPath(path)) void refreshWaypointsFor(parentPath(path))
}

function filePathsInTree(tree: TFolder): Set<string> {
  const paths = new Set<string>()
  const stack = [...tree.children]
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) continue
    if (entry.kind === 'folder') stack.push(...entry.children)
    else paths.add(entry.path)
  }
  return paths
}

function pruneConfirmedMissing(
  envelope: VaultSessionEnvelope,
  tree: TFolder,
): VaultSessionEnvelope {
  const paths = filePathsInTree(tree)
  let next = envelope
  for (const group of envelope.workspace.groups) {
    for (const tab of group.tabs) {
      const document = envelope.workspace.documents[tab.path]
      const dirty = document && document.revision !== document.savedRevision
      if (!paths.has(tab.path) && !dirty && !Object.hasOwn(envelope.drafts, tab.path)) {
        next = closeTabTransition(next, group.id, tab.id, state.settings.tabCloseBehavior)
      }
    }
  }
  const referenced = new Set(
    next.workspace.groups.flatMap((group) => group.tabs.map((tab) => tab.path)),
  )
  const copy = cloneSession(next)
  for (const [path, document] of Object.entries(copy.workspace.documents)) {
    if (
      !referenced.has(path) &&
      document.revision === document.savedRevision &&
      !Object.hasOwn(copy.drafts, path)
    ) {
      delete copy.workspace.documents[path]
    }
  }
  return copy
}

async function hydrateNewlySelectedDocuments(
  before: VaultSessionEnvelope,
  after: VaultSessionEnvelope,
): Promise<boolean> {
  const paths = new Set<string>()
  for (const nextGroup of after.workspace.groups) {
    const previousGroup = before.workspace.groups.find((group) => group.id === nextGroup.id)
    if (previousGroup?.activeTabId === nextGroup.activeTabId) continue
    const tab = nextGroup.tabs.find((candidate) => candidate.id === nextGroup.activeTabId)
    if (tab) paths.add(tab.path)
  }
  const results = await Promise.allSettled([...paths].map((path) => hydrateDocument(path)))
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )
  if (!failure) return true
  notify(`Couldn't prepare a restored note: ${errMsg(failure.reason)}`)
  return false
}
function activeSelectionSignature(envelope: VaultSessionEnvelope): string {
  return envelope.workspace.groups
    .map((group) => {
      const tab = group.tabs.find((candidate) => candidate.id === group.activeTabId)
      return `${group.id}\u0000${tab?.id ?? ''}\u0000${tab?.path ?? ''}`
    })
    .sort()
    .join('\u0001')
}

async function prepareStablePrune(tree: TFolder): Promise<VaultSessionEnvelope | null> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const before = state.session
    if (!before) return null
    const proposed = pruneConfirmedMissing(before, tree)
    const expectedSelection = activeSelectionSignature(proposed)
    if (!(await hydrateNewlySelectedDocuments(before, proposed))) return null
    const current = state.session
    if (!current) return null
    const recomputed = pruneConfirmedMissing(current, tree)
    if (activeSelectionSignature(recomputed) === expectedSelection) return recomputed
  }
  notify('Restored tabs kept changing while missing notes were reconciled; pruning was deferred.')
  return null
}

function createImageDocumentSession(path: string, baseStat: FileStat): DocumentSession {
  return {
    path,
    content: '',
    revision: 0,
    savedRevision: 0,
    baseStat,
    conflict: null,
  }
}

function hydrateImageDocument(path: string, current: DocumentSession, stat: FileStat | null): void {
  if (stat === null) throw new DOMException(`Missing: ${path}`, 'NotFoundError')
  if (
    hydratedPaths.has(path) &&
    sameStat(current.baseStat, stat) &&
    current.content === '' &&
    current.revision === 0 &&
    current.savedRevision === 0 &&
    current.conflict === null
  ) {
    return
  }
  const latestSession = state.session
  if (!latestSession || !documentForPath(path)) return
  const next = cloneSession(latestSession)
  next.workspace.documents[path] = createImageDocumentSession(path, stat)
  hydratedPaths.add(path)
  replaceSession(next)
}

interface PreparedOpenDocument {
  document: DocumentSession
  notice: string | null
}

async function prepareOpenDocument(path: string): Promise<PreparedOpenDocument> {
  const currentAdapter = adapter
  const session = state.session
  if (!currentAdapter || !session) throw new Error('No vault is open.')
  const stat = await currentAdapter.stat(path)
  if (isImagePath(path)) {
    if (stat === null) throw new DOMException(`Missing: ${path}`, 'NotFoundError')
    return { document: createImageDocumentSession(path, stat), notice: null }
  }
  const draft = Object.hasOwn(session.drafts, path) ? session.drafts[path] : undefined
  if (stat === null) {
    if (!draft) throw new DOMException(`Missing: ${path}`, 'NotFoundError')
    const revision = Math.max(1, draft.revision)
    return {
      document: {
        path,
        content: draft.content,
        revision,
        savedRevision: revision - 1,
        baseStat: null,
        conflict: null,
      },
      notice: `Recovered local draft for missing "${path}". Saving will recreate the file.`,
    }
  }
  const disk = await currentAdapter.read(path)
  if (draft && canRestoreDraft(draft, disk.stat)) {
    const revision = Math.max(1, draft.revision)
    return {
      document: {
        path,
        content: draft.content,
        revision,
        savedRevision: revision - 1,
        baseStat: disk.stat,
        conflict: null,
      },
      notice: `Recovered a local draft for "${path}".`,
    }
  }
  if (draft) {
    return {
      document: {
        path,
        content: disk.content,
        revision: 0,
        savedRevision: 0,
        baseStat: disk.stat,
        conflict: {
          kind: 'recovered-draft',
          diskContent: disk.content,
          diskStat: disk.stat,
        },
      },
      notice: draftConflictNotice(path, draft, disk.stat),
    }
  }
  return {
    document: {
      path,
      content: disk.content,
      revision: 0,
      savedRevision: 0,
      baseStat: disk.stat,
      conflict: null,
    },
    notice: null,
  }
}

const waypointReadsInFlight = new Map<string, Promise<void>>()
const waypointReadErrors = new Set<string>()

function syncWaypointReadErrors(): void {
  waypointReadErrors.clear()
  for (const candidates of waypointMembership.candidates.values()) {
    for (const candidate of [candidates.namedNote, candidates.index]) {
      if (candidate?.status === 'unknown') waypointReadErrors.add(candidate.path)
    }
  }
}

function publishWaypointMembership(complete = state.waypoints.complete): void {
  updateWorkspace({
    waypoints: {
      generation: waypointMembership.generation,
      folders: [...waypointMembership.folders].sort((left, right) =>
        left.localeCompare(right, 'en'),
      ),
      complete: complete && waypointReadErrors.size === 0,
      error:
        waypointReadErrors.size > 0
          ? `${waypointReadErrors.size.toLocaleString()} folder note${waypointReadErrors.size === 1 ? '' : 's'} could not be inspected.`
          : null,
    },
  })
}

function applyWaypointTransition(
  transition: Parameters<typeof reduceWaypointMembership>[1],
  publish = true,
): void {
  waypointMembership = reduceWaypointMembership(waypointMembership, transition)
  if (publish) publishWaypointMembership()
}

function inspectWaypointCandidate(read: PendingWaypointRead, currentAdapter: VaultAdapter): void {
  const key = `${read.generation}:${read.revision}:${read.path}`
  if (waypointReadsInFlight.has(key)) return
  const isPending = () => {
    const winner = winningWaypointCandidate(waypointMembership.candidates.get(read.folderPath))
    return (
      adapter === currentAdapter &&
      read.generation === discoveryGeneration &&
      waypointMembership.generation === read.generation &&
      winner?.status === 'pending' &&
      winner.revision === read.revision
    )
  }
  const operation = currentAdapter
    .read(read.path)
    .then(({ content }) => {
      if (!isPending()) return
      applyWaypointTransition(
        {
          type: 'candidate-result',
          path: read.path,
          hasWaypoint: hasWaypoint(content),
          generation: read.generation,
          revision: read.revision,
        },
        false,
      )
      syncWaypointReadErrors()
      publishWaypointMembership(
        state.discovery.phase === 'complete' &&
          pendingWaypointReads(waypointMembership).length === 0,
      )
      if (state.discovery.phase === 'complete') void refreshWaypointsFor(read.folderPath)
    })
    .catch(() => {
      if (isPending()) {
        applyWaypointTransition(
          {
            type: 'candidate-error',
            path: read.path,
            generation: read.generation,
            revision: read.revision,
          },
          false,
        )
        syncWaypointReadErrors()
        publishWaypointMembership(
          state.discovery.phase === 'complete' &&
            pendingWaypointReads(waypointMembership).length === 0,
        )
      }
    })
    .finally(() => waypointReadsInFlight.delete(key))
  waypointReadsInFlight.set(key, operation)
}

function inspectPendingWaypointCandidates(currentAdapter: VaultAdapter): void {
  for (const read of pendingWaypointReads(waypointMembership)) {
    inspectWaypointCandidate(read, currentAdapter)
  }
}

async function settleWaypointCandidates(
  generation: number,
  currentAdapter: VaultAdapter,
): Promise<void> {
  while (generation === discoveryGeneration && adapter === currentAdapter) {
    inspectPendingWaypointCandidates(currentAdapter)
    const pending = [...waypointReadsInFlight.entries()]
      .filter(([key]) => key.startsWith(`${generation}:`))
      .map(([, operation]) => operation)
    if (pending.length === 0) return
    await Promise.allSettled(pending)
  }
}

async function discoverVault(
  currentAdapter: VaultAdapter,
  allowFirstNote: boolean,
  waypointReady: Promise<void> = Promise.resolve(),
): Promise<void> {
  discoveryController?.abort(new DOMException('Discovery restarted', 'AbortError'))
  const controller = new AbortController()
  discoveryController = controller
  const generation = ++discoveryGeneration
  resetWaypointRefreshQueue()
  const isStale = (): boolean =>
    controller.signal.aborted || adapter !== currentAdapter || generation !== discoveryGeneration
  discoveryTreeState = EMPTY_DISCOVERY_TREE
  waypointMembership = createWaypointMembershipState(generation)
  waypointReadErrors.clear()
  const selectionGuard = selectionRequestSeq
  let firstNoteClaimed = !allowFirstNote
  setVaultTree(null)
  updateWorkspace({
    discovery: { generation, phase: 'scanning', scanned: 0, error: null },
    waypoints: { generation, folders: [], complete: false, error: null },
  })
  try {
    for await (const event of currentAdapter.discover({ signal: controller.signal })) {
      if (isStale()) return
      if (event.type !== 'root') await waypointReady
      if (isStale()) return
      discoveryTreeState = reduceDiscoveryTree(discoveryTreeState, event)
      if (event.type === 'root') {
        setVaultTree(discoveryTreeState.tree)
        updateWorkspace({ status: 'ready' })
        if (getTaskPlanner()) scheduleMetadataStartup()
      } else if (event.type === 'entries') {
        firstNoteClaimed =
          firstNoteClaimed || openFirstDiscoveredNote(event.entries, selectionGuard)
        publishDiscoveredEntries(event.entries, event.scanned, generation, currentAdapter)
      } else {
        await completeDiscovery(event.scanned, generation, currentAdapter)
      }
    }
  } catch (error) {
    if (isStale()) return
    updateWorkspace({
      status: discoveryTreeState.tree ? workspace.status : 'ready',
      discovery: {
        generation,
        phase: 'failed',
        scanned: discoveryTreeState.scanned,
        error: errMsg(error),
      },
    })
    if (getTaskPlanner()) scheduleMetadataStartup()
  }
}

type DiscoveredEntries = Extract<DiscoveryEvent, { type: 'entries' }>['entries']

// Opens the first discovered note when the workspace is empty and the user has
// not navigated since discovery began. Returns whether a note was claimed.
function openFirstDiscoveredNote(entries: DiscoveredEntries, selectionGuard: number): boolean {
  if (selectionRequestSeq !== selectionGuard) return false
  if (!state.session?.workspace.groups.every((group) => group.tabs.length === 0)) return false
  const note = entries.find((entry) => entry.kind === 'file' && extOf(entry.name) === 'md')
  if (!note) return false
  void openFile(note.path)
  return true
}

function publishDiscoveredEntries(
  entries: DiscoveredEntries,
  scanned: number,
  generation: number,
  currentAdapter: VaultAdapter,
): void {
  for (const entry of entries) {
    if (entry.kind !== 'file') continue
    applyWaypointTransition({ type: 'candidate-upsert', path: entry.path, generation }, false)
  }
  publishWaypointMembership(false)
  inspectPendingWaypointCandidates(currentAdapter)
  setVaultTree(discoveryTreeState.tree)
  updateWorkspace({ discovery: { ...workspace.discovery, scanned } })
}

async function completeDiscovery(
  scanned: number,
  generation: number,
  currentAdapter: VaultAdapter,
): Promise<void> {
  const isStale = (): boolean => generation !== discoveryGeneration || adapter !== currentAdapter
  await settleWaypointCandidates(generation, currentAdapter)
  if (isStale()) return
  if (state.session && discoveryTreeState.tree) {
    const stablePrune = await prepareStablePrune(discoveryTreeState.tree)
    if (isStale()) return
    if (stablePrune) replaceSession(stablePrune)
  }
  setVaultTree(discoveryTreeState.tree)
  updateWorkspace({ discovery: { generation, phase: 'complete', scanned, error: null } })
  publishWaypointMembership(true)
  await refreshAllWaypoints()
}

export function restartVaultDiscovery(): Promise<void> {
  const currentAdapter = adapter
  if (!currentAdapter) return Promise.resolve()
  return discoverVault(currentAdapter, false)
}

// Opening a vault waits for this inspection. Past the limit the move is left for
// the user to resolve, where hashing runs without a limit and can be cancelled.
const MOVE_INSPECTION_TIMEOUT_MS = 15_000

async function inspectPersistedMoves(
  currentAdapter: VaultAdapter,
  signal?: AbortSignal,
): Promise<boolean> {
  const generation = sessionGeneration
  const isCurrent = (): boolean => {
    signal?.throwIfAborted()
    return waypointContextIsCurrent(currentAdapter, generation)
  }
  const journals = await loadMoveJournals(currentAdapter.vaultId)
  const recoveries: MoveRecoveryItem[] = []
  let changed = false
  if (!isCurrent()) return changed
  if (journals.length > 0) {
    updateWorkspace({ move: { phase: 'moving', progress: null, error: null, recoveries: [] } })
  }
  for (const journal of journals) {
    if (!isCurrent()) return changed
    const timeout = AbortSignal.timeout(MOVE_INSPECTION_TIMEOUT_MS)
    let evidence: MoveRecoveryEvidence
    try {
      evidence = await currentAdapter.inspectMoveRecovery(
        journal,
        signal ? AbortSignal.any([signal, timeout]) : timeout,
      )
    } catch (error) {
      if (!isCurrent()) return changed
      if (!timeout.aborted && !(error instanceof MoveManifestLimitError)) throw error
      recoveries.push({
        journal,
        evidence: { source: 'unknown', destination: 'unknown', stage: 'unknown' },
        recommended: 'needs-recovery',
      })
      continue
    }
    if (!isCurrent()) return changed
    const recommended = classifyMoveRecovery(journal, evidence)
    if (
      recommended === 'clear' ||
      recommended === 'cleanup-stage' ||
      recommended === 'finish-source-removal' ||
      recommended === 'resume-commit'
    ) {
      const recovered = await currentAdapter.recoverMove(journal, {
        signal,
        preserveJournalOnSuccess: true,
        onProgress: (progress) => {
          if (isCurrent()) setMoveProgress(progress)
        },
      })
      if (!isCurrent()) return changed
      if (recovered === 'needs-recovery') {
        // The disk changed since inspection: nothing was moved, so the workspace
        // and journal must stay as they are for the user to decide.
        recoveries.push({
          journal,
          evidence: await currentAdapter.inspectMoveRecovery(journal, signal),
          recommended: recovered,
        })
        continue
      }
      let reconciled = false
      if (state.session) {
        try {
          replaceSession(renameSessionPath(state.session, journal.from, journal.to), false)
          reconciled = true
        } catch {
          // The recovered move may not intersect the restored workspace.
        }
      }
      if (reconciled) await flushSessionPersistence()
      if (!isCurrent()) return changed
      renameMetadata(journal.from, journal.to)
      await clearMoveJournal(currentAdapter.vaultId, journal.id)
      changed = true
      continue
    }
    recoveries.push({ journal, evidence, recommended })
  }
  if (!isCurrent()) return changed
  updateWorkspace({
    move: {
      phase: recoveries.length > 0 ? 'needs-recovery' : 'idle',
      progress: null,
      error: null,
      recoveries,
    },
  })
  return changed
}

export async function openVault(next: VaultAdapter): Promise<void> {
  ownership?.dispose()
  ownership = null
  disposePlanner()
  ownershipReleasing = false
  discoveryController?.abort(new DOMException('Vault changed', 'AbortError'))
  moveController?.abort(new DOMException('Vault changed', 'AbortError'))
  sessionGeneration += 1
  invalidateNavigation()
  resetWaypointRefreshQueue()
  cancelAllSessionTimers()
  inFlightSaves.clear()
  clearSaveStatus()
  hydratedPaths.clear()
  folderNoteIO.clear()
  durableDraftWarnings.clear()
  backgroundPersistenceWarningShown = false
  recentlyClosed.length = 0
  pendingRenameSources.clear()
  pendingDeletePaths.clear()
  moveController = null
  const generation = sessionGeneration
  setVaultTree(null)
  updateWorkspace({
    status: 'opening',
    session: null,
    expanded: {},
    ui: { ...workspace.ui, ...closedOverlays },
    move: { phase: 'idle', progress: null, error: null, recoveries: [] },
  })
  setState((s) => {
    s.gateError = null
    s.vaultName = next.name
    s.vaultKind = next.kind
    s.active = false
    s.snippets = []
  })
  adapter = next
  disposeMetadataClient()
  try {
    await activateVault(next, generation)
  } catch (error) {
    // The gate already flipped, so the caller's start screen is gone. Return to
    // it and report there instead of leaving an empty workspace behind. A
    // superseded open has nothing left to report.
    if (generation !== sessionGeneration || adapter !== next) return
    resetVaultSession()
    setGateError(`Couldn't open ${next.name}: ${errMsg(error)}`)
  }
}

async function restoreWorkspace(next: VaultAdapter, generation: number): Promise<void> {
  // Keep the vault usable when storage is unavailable, but never publish an
  // empty session over unreadable recovery data. Recheck on the next open.
  workspaceStorageReadable = false
  let restored: VaultSessionEnvelope | null = null
  try {
    restored = await loadVaultSession(next.vaultId)
    if (generation !== sessionGeneration || adapter !== next) return
    workspaceStorageReadable = true
  } catch (error) {
    if (generation !== sessionGeneration || adapter !== next) return
    notify(
      `Couldn't read the workspace. Crash recovery is off until you reopen this vault: ${errMsg(error)}`,
    )
  }
  const current = workspace.session
  if (current) {
    // Reacquiring a lock must preserve this window's layout and live buffers,
    // but the outgoing owner may have left newer crash drafts.
    if (!workspaceStorageReadable) return
    const drafts = restored?.drafts ?? {}
    for (const { path, revision, savedRevision } of Object.values(current.workspace.documents)) {
      if (
        revision !== savedRevision &&
        Object.hasOwn(current.drafts, path) &&
        !Object.hasOwn(drafts, path)
      )
        defineRecordValue(drafts, path, current.drafts[path])
    }
    replaceSession({ ...current, drafts }, false)
    hydratedPaths.clear()
    return
  }
  const session = restored ?? createEmptyVaultSession(next.vaultId)
  const preferences = session.preferences
  if (!preferences.sidebar.rightOpenExplicit) preferences.sidebar.rightOpen = false
  createPlanner(next, generation, preferences.planner)
  updateWorkspace({
    session,
    expanded: expandedFolderRecord(preferences.expandedFolders),
    ui: {
      ...workspace.ui,
      ...dockedSidebars(window.innerWidth, preferences.sidebar),
      drawer: null,
      rightTab: 'focus',
    },
    leftWidth: preferences.sidebar.leftWidth,
    rightWidth: preferences.sidebar.rightWidth,
    mode: preferences.viewMode,
  })
  document.documentElement.style.setProperty('--sidebar-w', `${preferences.sidebar.leftWidth}px`)
  document.documentElement.style.setProperty('--right-w', `${preferences.sidebar.rightWidth}px`)
  scheduleSessionPersistence()
}

async function activateVault(next: VaultAdapter, generation: number): Promise<void> {
  let initialOwnershipAcquire = true
  const nextOwnership = createVaultOwnership(next.vaultId, {
    onAcquire: async (ownershipSignal) => {
      // The outgoing owner flushes drafts and layout before releasing the lock.
      // Reading or scheduling a write earlier can replace its last snapshot.
      await restoreWorkspace(next, generation)
      if (generation !== sessionGeneration || adapter !== next) return
      const client = metadata
      await client?.resume()
      if (generation !== sessionGeneration || adapter !== next) return
      if (client && metadata === client) initMetadataClient(client, next)
      const controller = new AbortController()
      const abortForOwnership = (): void => controller.abort(ownershipSignal.reason)
      if (ownershipSignal.aborted) abortForOwnership()
      else ownershipSignal.addEventListener('abort', abortForOwnership, { once: true })
      moveController?.abort(new DOMException('Move recovery superseded', 'AbortError'))
      moveController = controller
      try {
        await inspectPersistedMoves(next, controller.signal)
      } catch (error) {
        if (!controller.signal.aborted && generation === sessionGeneration && adapter === next) {
          updateWorkspace({
            move: {
              ...workspace.move,
              phase: 'failed',
              error: `Move recovery failed: ${errMsg(error)}`,
            },
          })
        }
      } finally {
        ownershipSignal.removeEventListener('abort', abortForOwnership)
        if (moveController === controller) {
          moveController = null
          if (controller.signal.aborted && generation === sessionGeneration && adapter === next) {
            updateWorkspace({
              move: { phase: 'idle', progress: null, error: null, recoveries: [] },
            })
          }
        }
      }
      if (generation !== sessionGeneration || adapter !== next) return
      if (initialOwnershipAcquire) {
        initialOwnershipAcquire = false
        return
      }
      if (ownershipSignal.aborted) return
      await revalidateActiveDocuments()
      const document = activeDocument()
      if (document && isMarkdownPath(document.path)) scheduleMetadataStartup()
    },
    onRelease: async () => {
      if (generation !== sessionGeneration || adapter !== next) return
      ownershipReleasing = true
      moveController?.abort(new DOMException('Vault ownership released', 'AbortError'))
      try {
        // Losing IndexedDB must not prevent the disk save or strand the next owner.
        await flushPendingDrafts().catch(reportBackgroundPersistenceFailure)
        if (generation !== sessionGeneration || adapter !== next) return
        await flushPendingSaveAsync()
        if (generation !== sessionGeneration || adapter !== next) return
        await flushSessionPersistence().catch(reportBackgroundPersistenceFailure)
        if (generation === sessionGeneration && adapter === next) await metadata?.pause()
      } finally {
        if (generation === sessionGeneration && adapter === next) ownershipReleasing = false
      }
    },
    onChange: (active) => {
      if (generation !== sessionGeneration || adapter !== next) return
      setState((s) => {
        s.active = active
      })
      if (active) {
        if (getTaskPlanner()) scheduleMetadataStartup()
        plannerIndexRevision++
        schedulePlannerTasks()
      }
    },
  })
  ownership = nextOwnership
  nextOwnership.start()
  await nextOwnership.whenActive()
  if (generation !== sessionGeneration || adapter !== next || ownership !== nextOwnership) return

  void loadSnippets()
  setWaypointFlag('%% Waypoint %%')
  const waypointReady = next
    .read('.obsidian/plugins/waypoint/data.json')
    .then(({ content }) => {
      if (!waypointContextIsCurrent(next, generation)) return
      const config = JSON.parse(content) as { waypointFlag?: unknown }
      if (typeof config.waypointFlag === 'string') setWaypointFlag(config.waypointFlag)
    })
    .catch(() => undefined)

  const restoredPaths = new Set(
    (state.session?.workspace.groups ?? [])
      .map((group) => group.tabs.find((tab) => tab.id === group.activeTabId)?.path)
      .filter((path): path is string => Boolean(path)),
  )
  const hydration = Promise.allSettled([...restoredPaths].map((path) => hydrateDocument(path)))
  await discoverVault(next, restoredPaths.size === 0, waypointReady)
  const hydrationResults = await hydration
  const hydrationFailure = hydrationResults.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  )
  if (hydrationFailure && generation === sessionGeneration && adapter === next) {
    notify(`Some restored notes could not be reopened: ${errMsg(hydrationFailure.reason)}`)
  }
}

// A closed Waypoint writes directly to disk. Don't let an opening tab take its
// base stat from before that write and then try to save the same change again.
async function withFolderNoteAccess(path: string, run: () => Promise<boolean>): Promise<boolean> {
  const prior = folderNoteIO.get(path)
  const { promise, resolve } = Promise.withResolvers<void>()
  folderNoteIO.set(path, promise)
  try {
    if (prior) await prior
    return await run()
  } finally {
    if (folderNoteIO.get(path) === promise) folderNoteIO.delete(path)
    resolve()
  }
}

export interface OpenFileOptions {
  groupId?: string
  preview?: boolean
}

export async function openFile(path: string, options: OpenFileOptions = {}): Promise<boolean> {
  if (!adapter || !state.session) return false
  const groupId = options.groupId ?? state.activePaneId
  if (!paneById(groupId)) return false
  const epoch = navigationEpoch
  const request = nextPaneNavigationRequest(groupId)
  if (waypointCandidateForPath(path)) return withFolderNoteAccess(path, open)
  return open()

  async function open(): Promise<boolean> {
    if (!isCurrentPaneNavigation(groupId, request, epoch)) return false
    let prepared: PreparedOpenDocument | null = null
    try {
      if (documentForPath(path)) await hydrateDocument(path)
      else prepared = await prepareOpenDocument(path)
    } catch (error) {
      if (isCurrentPaneNavigation(groupId, request, epoch)) {
        notify(`Couldn't open ${path}: ${errMsg(error)}`)
      }
      return false
    }
    if (!isCurrentPaneNavigation(groupId, request, epoch) || !state.session) return false
    const group = paneById(groupId)
    if (!group) return false
    const existing = group.tabs.find((tab) => tab.path === path)
    try {
      let next = openSessionTab(state.session, groupId, {
        id: existing?.id ?? nextTabId(),
        path,
        preview: options.preview ?? state.settings.tabReusePreview,
        reusePreview: state.settings.tabReusePreview,
        activatedAt: nextTabActivity(),
        document: prepared?.document,
      })
      next = limitSessionTabs(next, groupId, tabLimitOptions())
      next.workspace.activeGroupId = groupId
      replaceSession(next)
    } catch (error) {
      notify(`Couldn't open ${path}: ${errMsg(error)}`)
      return false
    }
    if (prepared) {
      hydratedPaths.add(path)
      if (prepared.notice) notify(prepared.notice)
      const { content, revision, savedRevision, baseStat } = prepared.document
      markMarkdownOpenedForMetadata(
        path,
        content,
        revision === savedRevision ? (baseStat ?? undefined) : undefined,
      )
      if (!prepared.document.conflict) refreshOpenedWaypoint(path, content)
    }
    return activePath(groupId) === path
  }
}

async function hydrateDocument(path: string): Promise<void> {
  const currentAdapter = adapter
  const session = state.session
  const current = documentForPath(path)
  if (!currentAdapter || !session || !current) return
  const generation = sessionGeneration
  const { revision, savedRevision } = current
  // A save finishing during the read leaves the revision alone but makes the
  // disk text we read obsolete, so the saved revision has to match too.
  const isStale = (): boolean => {
    const latest = documentForPath(path)
    return (
      generation !== sessionGeneration ||
      adapter !== currentAdapter ||
      latest?.revision !== revision ||
      latest.savedRevision !== savedRevision
    )
  }
  const stat = await currentAdapter.stat(path)
  if (isStale()) return
  if (isImagePath(path)) {
    hydrateImageDocument(path, current, stat)
    return
  }
  if (stat === null) {
    if (current.revision !== current.savedRevision) {
      // Live edits can be newer than the last crash draft.
      if (current.baseStat !== null) recordExternalChange(path, null)
      return
    }
    recoverMissingDocumentFromDraft(path)
    return
  }
  if (hydratedPaths.has(path) && !current.baseStat?.textDigest && sameStat(current.baseStat, stat))
    return
  const disk = await currentAdapter.read(path)
  if (isStale()) return
  const latest = documentForPath(path)
  if (!latest || !state.session) return
  const draft = Object.hasOwn(state.session.drafts, path) ? state.session.drafts[path] : undefined
  const next = cloneSession(state.session)
  const target = next.workspace.documents[path]
  mergeDiskRead(path, target, latest, draft, disk)
  hydratedPaths.add(path)
  replaceSession(next)
  if (target.revision !== target.savedRevision) schedulePlannerTasks()
  markMarkdownOpenedForMetadata(
    path,
    target.content,
    target.content === disk.content ? disk.stat : undefined,
  )
  if (!target.conflict) refreshOpenedWaypoint(path, target.content)
}

// The file is gone from disk; a crash draft is the only surviving copy.
function recoverMissingDocumentFromDraft(path: string): void {
  const latestSession = state.session
  const draft =
    latestSession && Object.hasOwn(latestSession.drafts, path)
      ? latestSession.drafts[path]
      : undefined
  if (!draft || !latestSession || !documentForPath(path)) {
    throw new DOMException(`Missing: ${path}`, 'NotFoundError')
  }
  const next = cloneSession(latestSession)
  const target = next.workspace.documents[path]
  target.content = draft.content
  target.revision = Math.max(1, target.revision, draft.revision)
  target.savedRevision = Math.min(target.savedRevision, target.revision - 1)
  target.baseStat = null
  target.conflict = null
  hydratedPaths.add(path)
  replaceSession(next)
  notify(`Recovered local draft for missing "${path}". Saving will recreate the file.`)
}

// Reconcile a fresh disk read into `target`: unsaved edits over a changed file
// become a conflict; a crash draft wins only when the disk still matches its base.
function mergeDiskRead(
  path: string,
  target: DocumentSession,
  latest: DocumentSession,
  draft: CrashDraft | undefined,
  disk: ReadResult,
): void {
  if (latest.revision !== latest.savedRevision) {
    if (!sameStat(latest.baseStat, disk.stat)) {
      target.conflict = {
        kind: 'external-change',
        diskContent: disk.content,
        diskStat: disk.stat,
      }
    }
    return
  }
  if (draft && canRestoreDraft(draft, disk.stat)) {
    target.content = draft.content
    target.revision = Math.max(1, draft.revision)
    target.savedRevision = Math.min(target.savedRevision, target.revision - 1)
    target.baseStat = disk.stat
    target.conflict = null
    notify(`Recovered a local draft for "${path}".`)
  } else if (draft) {
    target.content = disk.content
    target.revision = Math.max(target.savedRevision, target.revision)
    target.savedRevision = target.revision
    target.baseStat = disk.stat
    target.conflict = {
      kind: 'recovered-draft',
      diskContent: disk.content,
      diskStat: disk.stat,
    }
    notify(draftConflictNotice(path, draft, disk.stat))
  } else {
    target.content = disk.content
    target.revision = Math.max(target.revision, target.savedRevision)
    target.savedRevision = target.revision
    target.baseStat = disk.stat
    target.conflict = null
  }
}

function draftConflictNotice(path: string, draft: CrashDraft, stat: FileStat): string {
  return sameStat(draft.baseStat, stat)
    ? `The local canvas draft for "${path}" is invalid. The file on disk was not changed.`
    : `"${path}" changed since its local draft. Choose which version to keep.`
}

function canRestoreDraft(draft: CrashDraft, diskStat: FileStat): boolean {
  if (!sameStat(draft.baseStat, diskStat)) return false
  if (!isCanvasPath(draft.path)) return true
  try {
    parseCanvas(draft.content)
    return true
  } catch {
    // Surface it as a recovery conflict and keep the original file editable after discard.
    return false
  }
}

export function setActivePane(groupId: string): void {
  if (!state.session) return
  replaceSession(setActiveGroupTransition(state.session, groupId))
}

export function splitPane(
  groupId: string = state.activePaneId,
  orientation: 'horizontal' | 'vertical' = 'horizontal',
  ratio = 0.5,
): string | null {
  const session = state.session
  const group = paneById(groupId)
  if (!session || !group) return null
  const random = window.crypto?.randomUUID?.() ?? `${sessionGeneration}-${++tabIdSeq}`
  const newGroupId = `pane-${random}`
  replaceSession(
    splitPaneTransition(session, groupId, {
      splitId: `split-${random}`,
      newGroupId,
      orientation,
      ratio,
      tabIds: group.tabs.map(() => nextTabId()),
    }),
  )
  return newGroupId
}

export function closePane(groupId: string = state.activePaneId): boolean {
  if (!state.session || state.session.workspace.groups.length === 1) return false
  replaceSession(closePaneTransition(state.session, groupId))
  return true
}

export function resizePaneSplit(splitId: string, ratio: number): void {
  if (!state.session) return
  replaceSession(resizeSplitTransition(state.session, splitId, ratio))
}
export function moveWorkspaceTab(
  fromGroupId: string,
  tabId: string,
  toGroupId: string,
  toIndex: number,
): boolean {
  const session = state.session
  const source = paneById(fromGroupId)
  const target = paneById(toGroupId)
  if (!session || !source || !target || !source.tabs.some((tab) => tab.id === tabId)) return false
  try {
    const next = moveTabTransition(
      session,
      fromGroupId,
      tabId,
      toGroupId,
      toIndex,
      state.settings.tabCloseBehavior,
    )
    if (fromGroupId !== toGroupId) next.workspace.activeGroupId = toGroupId
    replaceSession(next)
    return true
  } catch {
    return false
  }
}

export async function activateWorkspaceTab(
  tabId: string,
  groupId: string = state.activePaneId,
): Promise<void> {
  const tab = paneById(groupId)?.tabs.find((candidate) => candidate.id === tabId)
  if (!state.session || !tab) return
  const path = tab.path
  const epoch = navigationEpoch
  const request = nextPaneNavigationRequest(groupId)
  try {
    await hydrateDocument(path)
  } catch (error) {
    if (isCurrentPaneNavigation(groupId, request, epoch)) {
      notify(`Couldn't open ${path}: ${errMsg(error)}`)
    }
    return
  }
  if (!isCurrentPaneNavigation(groupId, request, epoch) || !state.session) return
  const current = paneById(groupId)?.tabs.find((candidate) => candidate.id === tabId)
  if (!current || current.path !== path) return
  try {
    const next = activateTabTransition(state.session, groupId, tabId, nextTabActivity())
    next.workspace.activeGroupId = groupId
    replaceSession(next)
  } catch {
    // The pane/tab changed after revalidation; leave the newer workspace intact.
  }
}

export async function closeTab(tabId: string, groupId: string = state.activePaneId): Promise<void> {
  const session = state.session
  const group = paneById(groupId)
  const tab = group?.tabs.find((candidate) => candidate.id === tabId)
  if (!session || !group || !tab) return
  const epoch = navigationEpoch
  const request = nextPaneNavigationRequest(groupId)
  const preview = closeTabTransition(session, groupId, tabId, state.settings.tabCloseBehavior)
  const previewGroup = preview.workspace.groups.find((candidate) => candidate.id === groupId)
  const successor = previewGroup?.tabs.find(
    (candidate) => candidate.id === previewGroup.activeTabId,
  )
  if (group.activeTabId === tabId && successor) {
    try {
      await hydrateDocument(successor.path)
    } catch (error) {
      if (isCurrentPaneNavigation(groupId, request, epoch)) {
        notify(`Couldn't activate ${successor.path}: ${errMsg(error)}`)
      }
      return
    }
  }
  if (!isCurrentPaneNavigation(groupId, request, epoch) || !state.session) return
  const latestGroup = paneById(groupId)
  if (!latestGroup?.tabs.some((candidate) => candidate.id === tabId)) return
  recentlyClosed.push({ vaultId: state.session.vaultId, groupId, path: tab.path })
  if (recentlyClosed.length > 20) recentlyClosed.shift()
  replaceSession(closeTabTransition(state.session, groupId, tabId, state.settings.tabCloseBehavior))
}

export function pinTab(tabId: string, groupId: string = state.activePaneId): void {
  if (!state.session) return
  replaceSession(pinSessionTab(state.session, groupId, tabId))
}

export async function reopenClosedTab(): Promise<boolean> {
  const session = state.session
  if (!session) return false
  while (recentlyClosed.length > 0) {
    const closed = recentlyClosed.pop()
    if (!closed || closed.vaultId !== session.vaultId) continue
    const groupId = paneById(closed.groupId) ? closed.groupId : state.activePaneId
    return openFile(closed.path, { groupId, preview: false })
  }
  return false
}

export async function cycleWorkspaceTab(
  direction: 'next' | 'previous',
  groupId: string = state.activePaneId,
): Promise<void> {
  const session = state.session
  if (!session) return
  const preview = cycleTabTransition(session, groupId, direction)
  const group = preview.workspace.groups.find((candidate) => candidate.id === groupId)
  const tab = group?.tabs.find((candidate) => candidate.id === group.activeTabId)
  if (tab) await activateWorkspaceTab(tab.id, groupId)
}

export function updateTabView(
  tabId: string,
  view: TabViewState,
  groupId: string = state.activePaneId,
): void {
  if (!state.session) return
  replaceSession(updateSessionTabView(state.session, groupId, tabId, view))
}

export async function openFileAtHeading(
  path: string,
  anchor: string | null,
  groupId: string = state.activePaneId,
): Promise<void> {
  if (path !== activePath(groupId) && !(await openFile(path, { groupId }))) return
  if (activePath(groupId) !== path || !anchor || !isMarkdownPath(path)) return
  const line = findHeadingLine(documentForPath(path)?.content ?? '', anchor)
  if (line !== null) await openFileAtLine(path, line, groupId)
}

export async function openFileAtLine(path: string, line: number, groupId: string): Promise<void> {
  const generation = sessionGeneration
  if (path !== activePath(groupId) && !(await openFile(path, { groupId }))) return
  requestAnimationFrame(() => {
    if (generation !== sessionGeneration || activePath(groupId) !== path) return
    window.dispatchEvent(
      new CustomEvent('opal:scroll-to-line', {
        detail: { line, path, groupId },
      }),
    )
  })
}

export const MAX_DRAFT_BYTES = 2 * 1024 * 1024
export const MAX_VAULT_DRAFT_BYTES = 8 * 1024 * 1024

function contentBytes(content: string): number {
  return new TextEncoder().encode(content).byteLength
}

export function setDocContent(path: string, content: string, expectedRevision?: number): boolean {
  const session = workspace.session
  if (workspace.editorMutationFrozen || !session) return false
  const { documents, groups } = session.workspace
  if (!Object.hasOwn(documents, path)) return false
  const document = documents[path]
  if (isCanvasPath(path) && (!workspace.settings.modules.canvas || document.conflict)) return false
  if (expectedRevision !== undefined && document.revision !== expectedRevision) return false
  if (document.content === content) return true

  // Keep the unchanged document, tab, and layout branches identical while typing.
  // The projection only needs to reconcile the edited document and newly pinned tabs.
  let updatedGroups: PaneGroup[] | undefined
  for (let groupIndex = 0; groupIndex < groups.length; groupIndex++) {
    const group = groups[groupIndex]
    let tabs: WorkspaceTab[] | undefined
    for (let tabIndex = 0; tabIndex < group.tabs.length; tabIndex++) {
      const tab = group.tabs[tabIndex]
      if (tab.path !== path || (tab.pinned && !tab.preview)) continue
      tabs ??= group.tabs.slice()
      tabs[tabIndex] = { ...tab, pinned: true, preview: false }
    }
    if (tabs) {
      updatedGroups ??= groups.slice()
      updatedGroups[groupIndex] = { ...group, tabs }
    }
  }

  const revision = document.revision + 1
  replaceSession(
    {
      ...session,
      workspace: {
        ...session.workspace,
        documents: { ...documents, [path]: { ...document, content, revision } },
        groups: updatedGroups ?? groups,
      },
    },
    false,
  )
  scheduleDraft(path, revision)
  scheduleSave(path)
  if (isMarkdownPath(path)) schedulePlannerTasks()
  return true
}

function scheduleDraft(path: string, revision: number): void {
  const previous = draftTimers.get(path)
  if (previous !== undefined) window.clearTimeout(previous)
  draftTimers.set(
    path,
    window.setTimeout(() => {
      draftTimers.delete(path)
      void persistDraft(path, revision).catch(reportBackgroundPersistenceFailure)
    }, 120),
  )
}

async function persistDraft(path: string, revision: number): Promise<void> {
  const session = state.session
  const document = documentForPath(path)
  if (
    !session ||
    !document ||
    document.revision !== revision ||
    document.savedRevision >= revision
  ) {
    return
  }
  const bytes = contentBytes(document.content)
  const otherBytes = Object.entries(session.drafts).reduce(
    (sum, [draftPath, draft]) => sum + (draftPath === path ? 0 : contentBytes(draft.content)),
    0,
  )
  if (bytes > MAX_DRAFT_BYTES || bytes + otherBytes > MAX_VAULT_DRAFT_BYTES) {
    if (!durableDraftWarnings.has(path)) {
      durableDraftWarnings.add(path)
      notify(
        `"${path}" is still unsaved in this tab, but is too large for crash recovery. Save it before closing Opal.`,
      )
    }
    return
  }
  durableDraftWarnings.delete(path)
  replaceSession(
    upsertDraft(session, {
      path,
      content: document.content,
      revision,
      updatedAt: Date.now(),
      baseStat: document.baseStat,
    }),
    false,
  )
  await flushSessionPersistence()
}

function scheduleSave(path: string): void {
  const previous = saveTimers.get(path)
  if (previous !== undefined) window.clearTimeout(previous)
  saveTimers.set(
    path,
    window.setTimeout(() => {
      saveTimers.delete(path)
      void save(path)
    }, 700),
  )
}

function rescheduleDirtyDocumentsWithin(targetPath: string): void {
  for (const document of Object.values(state.session?.workspace.documents ?? {})) {
    if (!pathWithin(document.path, targetPath) || document.revision === document.savedRevision) {
      continue
    }
    scheduleDraft(document.path, document.revision)
    scheduleSave(document.path)
  }
}

export async function flushPendingDrafts(): Promise<void> {
  for (const timer of draftTimers.values()) window.clearTimeout(timer)
  draftTimers.clear()
  const dirty = Object.values(state.session?.workspace.documents ?? {}).filter(
    (document) => document.revision !== document.savedRevision,
  )
  await Promise.all(dirty.map((document) => persistDraft(document.path, document.revision)))
}

export function flushPendingSave(): void {
  for (const timer of saveTimers.values()) window.clearTimeout(timer)
  saveTimers.clear()
  for (const document of Object.values(state.session?.workspace.documents ?? {})) {
    if (document.revision !== document.savedRevision) void save(document.path)
  }
}

// Ask the browser to confirm leaving while any note is not on disk yet: waiting
// for autosave, being written, rejected, or in conflict.
export function installUnsavedChangesGuard(): () => void {
  const guard = (event: BeforeUnloadEvent): void => {
    const documents = Object.values(workspace.session?.workspace.documents ?? {})
    if (documents.every((document) => document.revision === document.savedRevision)) return
    event.preventDefault()
    event.returnValue = true // Chrome and Edge before 119 ignore preventDefault()
  }
  window.addEventListener('beforeunload', guard)
  return () => window.removeEventListener('beforeunload', guard)
}

export async function flushPendingSaveAsync(): Promise<boolean> {
  for (const timer of saveTimers.values()) window.clearTimeout(timer)
  saveTimers.clear()
  for (let pass = 0; pass < 5; pass++) {
    const dirty = Object.values(state.session?.workspace.documents ?? {}).filter(
      (document) => document.revision !== document.savedRevision,
    )
    if (dirty.length === 0) return true
    const results = await Promise.all(dirty.map((document) => save(document.path)))
    if (results.some((result) => !result)) return false
  }
  return Object.values(state.session?.workspace.documents ?? {}).every(
    (document) => document.revision === document.savedRevision,
  )
}

async function revalidateActiveDocuments(): Promise<void> {
  const paths = new Set(
    state.session?.workspace.groups
      .map((group) => group.tabs.find((tab) => tab.id === group.activeTabId)?.path)
      .filter((path): path is string => Boolean(path)) ?? [],
  )
  const generation = sessionGeneration
  const results = await Promise.allSettled([...paths].map((path) => hydrateDocument(path)))
  const failed = results.find((result) => result.status === 'rejected')
  if (failed && generation === sessionGeneration)
    notify(`Couldn't refresh open files: ${errMsg(failed.reason)}`)
}

function setSaveStatus(path: string, status: 'saving' | 'failed' | null): void {
  setState((s) => {
    if (status) s.saveStatus[path] = status
    else delete s.saveStatus[path]
  })
}

function clearSaveStatus(): void {
  setState((s) => {
    s.saveStatus = {}
  })
}

export async function save(path: string | null = activePath()): Promise<boolean> {
  if (!path || !adapter) return true
  const pending = inFlightSaves.get(path)
  if (pending !== undefined) {
    const generation = sessionGeneration
    const result = await pending
    if (!result || generation !== sessionGeneration) return false
    const document = documentForPath(path)
    return document && document.revision !== document.savedRevision ? save(path) : result
  }
  const operation = performSave(path)
  inFlightSaves.set(path, operation)
  try {
    return await operation
  } finally {
    if (inFlightSaves.get(path) === operation) inFlightSaves.delete(path)
  }
}

async function performSave(path: string): Promise<boolean> {
  const currentAdapter = adapter
  if (!currentAdapter) return true
  if ([...pendingRenameSources, ...pendingDeletePaths].some((target) => pathWithin(path, target))) {
    return false
  }
  const generation = sessionGeneration
  await ownership?.whenActive()
  if (generation !== sessionGeneration || adapter !== currentAdapter) return false
  const document = documentForPath(path)
  if (!document || document.revision === document.savedRevision) return true
  if (document.conflict) return false
  const { revision, content } = document
  const expected = document.baseStat ?? undefined
  const canvas = isCanvasPath(path)
  setSaveStatus(path, 'saving')
  try {
    if (canvas) parseCanvas(content)
    // A missing file may have been recreated elsewhere since recovery.
    const stat = expected
      ? await currentAdapter.write(path, content, expected)
      : await currentAdapter.create(path, content)
    if (generation === sessionGeneration) setSaveStatus(path, null)
    if (generation !== sessionGeneration || adapter !== currentAdapter) return true
    if (!canvas) {
      updateMetadata(path, content, stat)
      recordWaypointContent(path, content)
      if (path === state.settings.snippetsPath.trim()) void loadSnippets(true)
    }
    await commitSavedRevision(path, revision, content, stat)
    if (
      !canvas &&
      waypointContextIsCurrent(currentAdapter, generation) &&
      folderNotePath(vaultTree(), parentPath(path)) === path
    )
      void refreshWaypointsFor(parentPath(path))
    return true
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ExistsError) {
      await recordSaveConflict(currentAdapter, path, generation)
    } else {
      notify(`Save failed: ${errMsg(error)}`)
    }
    settleFailedSave(path, generation)
    return false
  }
}

// A recorded conflict speaks for itself; otherwise the edit is still unwritten.
function settleFailedSave(path: string, generation: number): void {
  if (generation === sessionGeneration)
    setSaveStatus(path, documentForPath(path)?.conflict ? null : 'failed')
}

// Mark `revision` durable, drop its crash draft, then expand a TOC marker if
// the note is still exactly what was written.
async function commitSavedRevision(
  path: string,
  revision: number,
  content: string,
  stat: FileStat,
): Promise<void> {
  const latest = documentForPath(path)
  if (!state.session || !latest) return
  const next = cloneSession(removeDraft(state.session, path, revision))
  const target = next.workspace.documents[path]
  // Edits made while the write was pending now build on the committed version.
  const newerDraft = next.drafts[path]
  if (newerDraft && newerDraft.revision > revision) newerDraft.baseStat = stat
  target.baseStat = stat
  target.savedRevision = Math.max(target.savedRevision, revision)
  target.conflict = null
  replaceSession(next, false)
  const generation = sessionGeneration
  await flushSessionPersistence().catch(reportBackgroundPersistenceFailure)
  if (generation !== sessionGeneration || !workspace.settings.modules.toc || !isMarkdownPath(path))
    return
  const current = documentForPath(path)
  if (current?.revision !== revision || current.content !== content || !hasToc(content)) return
  const list = generateTocList(parseHeadings(content), path.replace(/\.md$/i, ''))
  const expanded = updateTocInContent(content, list)
  if (expanded !== null && expanded !== content) setDocContent(path, expanded, revision)
}

function recordExternalChange(path: string, disk: ReadResult | null): void {
  if (!state.session || !documentForPath(path)) return
  const next = cloneSession(state.session)
  next.workspace.documents[path].conflict = {
    kind: 'external-change',
    diskContent: disk?.content ?? '',
    diskStat: disk?.stat ?? null,
  }
  replaceSession(next)
}

async function recordSaveConflict(
  currentAdapter: VaultAdapter,
  path: string,
  generation: number,
): Promise<void> {
  let disk: ReadResult | null
  try {
    disk = await currentAdapter.read(path)
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
      if (generation === sessionGeneration) notify(`Couldn't check "${path}": ${errMsg(error)}`)
      return
    }
    disk = null
  }
  if (generation === sessionGeneration) recordExternalChange(path, disk)
}

export async function reloadFromDisk(path: string | null = activePath()): Promise<void> {
  const currentAdapter = adapter
  const generation = sessionGeneration
  if (!currentAdapter || !path || state.editorMutationFrozen) return
  const revision = documentForPath(path)?.revision
  const stale = () =>
    generation !== sessionGeneration ||
    state.editorMutationFrozen ||
    revision !== documentForPath(path)?.revision
  try {
    const disk = await currentAdapter.read(path)
    if (stale()) return
    updateMetadata(path, disk.content, disk.stat)
    recordWaypointContent(path, disk.content)
    if (!state.session || !documentForPath(path)) return
    const next = cloneSession(state.session)
    const document = next.workspace.documents[path]
    document.content = disk.content
    document.revision = Math.max(document.revision + 1, (next.drafts[path]?.revision ?? 0) + 1)
    document.savedRevision = document.revision
    document.baseStat = disk.stat
    document.conflict = null
    delete next.drafts[path]
    hydratedPaths.add(path)
    replaceSession(next, false)
    refreshOpenedWaypoint(path, disk.content)
    await flushSessionPersistence().catch(reportBackgroundPersistenceFailure)
  } catch (error) {
    if (stale()) return
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) {
      notify(`Couldn't reload "${path}": ${errMsg(error)}`)
      return
    }
    removeMetadata(path)
    await restartVaultDiscovery()
    if (stale()) return
    if (state.session)
      replaceSession(deleteSessionPath(state.session, path, state.settings.tabCloseBehavior))
    notify(`"${path}" was deleted on disk.`)
  }
}

export function useRecoveredDraft(path: string | null = activePath()): void {
  if (state.editorMutationFrozen) return
  if (!path || !state.session || !Object.hasOwn(state.session.drafts, path)) return
  const next = cloneSession(state.session)
  const draft = next.drafts[path]
  const document = next.workspace.documents[path]
  if (!document) return
  if (isCanvasPath(path)) {
    if (!workspace.settings.modules.canvas) return
    try {
      parseCanvas(draft.content)
    } catch (error) {
      notify(`Couldn't recover "${path}": ${errMsg(error)}`)
      return
    }
  }
  document.content = draft.content
  document.revision = Math.max(document.revision, draft.revision) + 1
  document.baseStat = document.conflict?.diskStat ?? document.baseStat
  document.conflict = null
  replaceSession(next, false)
  scheduleDraft(path, document.revision)
  scheduleSave(path)
}

export function applyManualMerge(path: string, content: string): void {
  if (state.editorMutationFrozen || isCanvasPath(path)) return
  const document = documentForPath(path)
  if (!document) return
  if (document.conflict?.kind !== 'recovered-draft') return
  const revision = document.revision
  if (!setDocContent(path, content, revision) || !state.session) return
  const next = cloneSession(state.session)
  const target = next.workspace.documents[path]
  target.baseStat = document.conflict.diskStat
  target.conflict = null
  // The chosen text may equal the disk version, or have a lower revision
  // than the recovered draft. Neither should resurrect that draft on restart.
  if (target.content === document.conflict.diskContent) {
    target.savedRevision = target.revision
    delete next.drafts[path]
    replaceSession(next)
  } else {
    target.revision = Math.max(target.revision, (next.drafts[path]?.revision ?? 0) + 1)
    replaceSession(next, false)
    scheduleDraft(path, target.revision)
    scheduleSave(path)
  }
}

export async function overwriteConflict(path: string | null = activePath()): Promise<void> {
  const currentAdapter = adapter
  const generation = sessionGeneration
  if (!currentAdapter || !path || state.editorMutationFrozen) return
  await ownership?.whenActive()
  if (generation !== sessionGeneration || state.editorMutationFrozen) return
  const document = documentForPath(path)
  if (!document) return
  const revision = document.revision
  const content = document.content
  const canvas = isCanvasPath(path)
  if (document.conflict?.kind !== 'external-change') return
  const expected = document.conflict.diskStat
  setSaveStatus(path, 'saving')
  try {
    if (canvas) parseCanvas(content)
    const stat = expected
      ? await currentAdapter.write(path, content, expected)
      : await currentAdapter.create(path, content)
    if (generation === sessionGeneration) setSaveStatus(path, null)
    if (generation !== sessionGeneration || !state.session || !documentForPath(path)) return
    updateMetadata(path, content, stat)
    await commitSavedRevision(path, revision, content, stat)
    if (generation !== sessionGeneration) return
    if (!canvas) refreshOpenedWaypoint(path, content)
    // Autosave of anything typed meanwhile was refused while the conflict stood.
    const latest = documentForPath(path)
    if (latest && latest.revision !== latest.savedRevision) scheduleSave(path)
  } catch (error) {
    if (error instanceof ConflictError || error instanceof ExistsError) {
      await recordSaveConflict(currentAdapter, path, generation)
    } else {
      notify(`Save failed: ${errMsg(error)}`)
    }
    settleFailedSave(path, generation)
  }
}

interface NoteCreationOptions {
  fallbackContent?: string
  createParent?: boolean
  preserveView?: boolean
}

export function createNote(
  folderPath: string,
  name: string,
  choose = false,
  options?: NoteCreationOptions,
): Promise<boolean> {
  return createDocument('note', folderPath, name, choose, options)
}

export function createCanvas(folderPath: string, name: string): Promise<boolean> {
  return createDocument('canvas', folderPath, name)
}

async function createDocument(
  kind: 'note' | 'canvas',
  folderPath: string,
  name: string,
  choose = false,
  options?: NoteCreationOptions,
): Promise<boolean> {
  const currentAdapter = adapter
  const generation = sessionGeneration
  const templatesAreCurrent = folderActionGuard()
  const canCreate = () =>
    adapter === currentAdapter &&
    generation === sessionGeneration &&
    !workspace.editorMutationFrozen &&
    (kind !== 'canvas' || workspace.settings.modules.canvas) &&
    !pathMutationPending(folderPath)
  if (!currentAdapter || !canCreate() || (choose && !templatesAreCurrent())) return false

  const nameError = () => {
    const tree = vaultTree()
    const folder =
      findFolder(tree, folderPath) ??
      (tree && options?.createParent
        ? { kind: 'folder' as const, name: nameOf(folderPath), path: folderPath, children: [] }
        : null)
    return entryNameError(folder, kind, name)
  }
  if (nameError() !== null) return false
  const path = joinPath(folderPath, entryName(kind, name.trim()))
  const templateIsCurrent = () => canCreate() && templatesAreCurrent()
  let selectedTemplate: string | undefined
  let content = kind === 'canvas' ? emptyCanvas() : (options?.fallbackContent ?? '')
  try {
    if (kind === 'note' && templatesAreCurrent()) {
      selectedTemplate = choose
        ? ((await chooseTemplate(document.body, vaultTemplatePaths())) ?? undefined)
        : templateFor(path, workspace.session?.preferences.templates ?? defaultTemplateSettings)
      if (choose && !selectedTemplate) return false
      if (selectedTemplate) {
        if (!templateIsCurrent()) return false
        try {
          const rendered = await readRenderedTemplate(
            currentAdapter,
            selectedTemplate,
            { path },
            templateIsCurrent,
          )
          if (rendered === null) return false
          content = rendered
        } catch (error) {
          if (!(error instanceof DOMException) || error.name !== 'NotFoundError' || choose)
            throw error
          if (!templateIsCurrent()) return false
          notify(`Template "${selectedTemplate}" no longer exists. Creating the note without it.`)
        }
      }
    }
    await ownership?.whenActive()
    if (!canCreate()) return false
    const parentMissing = folderPath !== '' && !(await currentAdapter.exists(folderPath))
    if (parentMissing && !options?.createParent) {
      if (canCreate()) notify(`Couldn't create ${kind}: "${folderPath}" no longer exists.`)
      return false
    }
    if (await currentAdapter.exists(path)) {
      if (canCreate()) notify(`Couldn't create ${kind}: "${path}" already exists.`)
      return false
    }
    if (
      !canCreate() ||
      (selectedTemplate && !templateIsCurrent()) ||
      nameError() !== null ||
      hasLocalDraft(path)
    )
      return false
    if (parentMissing) {
      await currentAdapter.createFolder(folderPath)
      if (!waypointContextIsCurrent(currentAdapter, generation)) return false
      patchCreatedEntry(folderPath, 'folder')
      if (!canCreate() || (selectedTemplate && !templateIsCurrent())) return false
    }
    const stat = await currentAdapter.create(path, content)
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    if (!patchCreatedEntry(path, 'file', kind === 'note' ? content : undefined))
      await restartVaultDiscovery()
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    if (kind === 'note') {
      updateMetadata(path, content, stat)
      void refreshWaypointsFor(folderPath)
    }
    const opened = await openFile(path, options?.preserveView ? undefined : { preview: false })
    if (
      opened &&
      kind === 'note' &&
      !options?.preserveView &&
      activePath() === path &&
      waypointContextIsCurrent(currentAdapter, generation)
    ) {
      updateWorkspace({ mode: 'live' })
      markMarkdownOpenedForMetadata(path, content, stat)
    }
    return true
  } catch (err) {
    if (canCreate() && (!selectedTemplate || templateIsCurrent()))
      notify(`Couldn't create ${kind}: ${errMsg(err)}`)
    return false
  }
}

export async function createFolder(
  parent: string,
  name: string,
  project = false,
): Promise<boolean> {
  const currentAdapter = adapter
  const generation = sessionGeneration
  const projectIsCurrent = folderActionGuard()
  const canCreate = () =>
    adapter === currentAdapter &&
    generation === sessionGeneration &&
    !workspace.editorMutationFrozen &&
    (!project || projectIsCurrent()) &&
    !pathMutationPending(parent)
  if (!currentAdapter || !canCreate()) return false
  const trimmed = name.trim()
  if (entryNameError(findFolder(vaultTree(), parent), 'folder', trimmed) !== null) return false
  const path = joinPath(parent, trimmed)
  try {
    if (project && !(await flushPendingSaveAsync())) return false
    await ownership?.whenActive()
    if (!canCreate()) return false
    if (parent !== '' && !(await currentAdapter.exists(parent))) {
      if (canCreate()) notify(`Couldn't create folder: "${parent}" no longer exists.`)
      return false
    }
    if (await currentAdapter.exists(path)) {
      if (canCreate()) notify(`Couldn't create folder: "${path}" already exists.`)
      return false
    }
    if (!canCreate()) return false
    await currentAdapter.createFolder(path)
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    setFolderExpanded(path, true)
    if (!patchCreatedEntry(path, 'folder')) await restartVaultDiscovery()
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    void refreshWaypointsFor(parent)
    return project ? canCreate() && ensureFolderHome(path, true, false) : true
  } catch (err) {
    if (canCreate()) notify(`Couldn't create folder: ${errMsg(err)}`)
    return false
  }
}

async function persistCommittedMutation(label: string): Promise<void> {
  try {
    await flushSessionPersistence()
  } catch (error) {
    notify(`${label} completed, but workspace recovery state could not be saved: ${errMsg(error)}`)
  }
}

async function inspectFailedMove(
  currentAdapter: VaultAdapter,
  from: string,
  to: string,
): Promise<boolean> {
  const journals = (await loadMoveJournals(currentAdapter.vaultId)).filter(
    (journal) => journal.from === from && journal.to === to,
  )
  const recoveries: MoveRecoveryItem[] = []
  for (const journal of journals) {
    const evidence = await currentAdapter.inspectMoveRecovery(journal)
    const recommended = classifyMoveRecovery(journal, evidence)
    if (
      evidence.source === 'missing' &&
      evidence.destination === 'matches' &&
      (recommended === 'clear' || recommended === 'cleanup-stage')
    ) {
      const recovered = await currentAdapter.recoverMove(journal)
      if (recovered !== 'needs-recovery') return true
      recoveries.push({
        journal,
        evidence: await currentAdapter.inspectMoveRecovery(journal),
        recommended: recovered,
      })
      continue
    }
    recoveries.push({ journal, evidence, recommended })
  }
  if (recoveries.length > 0) {
    updateWorkspace({
      move: {
        phase: 'needs-recovery',
        progress: null,
        error:
          'The move stopped with recoverable on-disk state. Review both copies before continuing.',
        recoveries,
      },
    })
  }
  return false
}

export async function renameEntry(from: string, to: string): Promise<void> {
  if (!adapter || from === to || !state.session || state.editorMutationFrozen) return
  invalidateNavigation()
  const currentAdapter = adapter
  const generation = sessionGeneration
  await ownership?.whenActive()
  if (adapter !== currentAdapter || generation !== sessionGeneration) return
  let sourceIsFolder = false
  let renameFolderNote = false
  try {
    if (!(await saveBeforeRename(currentAdapter, from, to))) return
    if (state.editorMutationFrozen) return
    sourceIsFolder =
      (await currentAdapter.stat(from)) === null && (await currentAdapter.exists(from))
    if (!sourceIsFolder && isCanvasPath(from) !== isCanvasPath(to)) {
      notify('Renaming cannot change a canvas file’s type.')
      return
    }
    renameFolderNote = sourceIsFolder && (await currentAdapter.exists(`${from}/${nameOf(from)}.md`))
  } catch (error) {
    // Permission loss or a disconnected handle: nothing has moved yet.
    notify(`Couldn't move: ${errMsg(error)}`)
    return
  }
  if (
    state.editorMutationFrozen ||
    adapter !== currentAdapter ||
    generation !== sessionGeneration
  ) {
    return
  }
  pendingRenameSources.add(from)
  moveController?.abort(new DOMException('Move superseded', 'AbortError'))
  const controller = new AbortController()
  moveController = controller
  updateWorkspace({ move: { phase: 'moving', progress: null, error: null, recoveries: [] } })
  if (!(await moveOnDisk(currentAdapter, from, to, controller))) return
  if (!waypointContextIsCurrent(currentAdapter, generation) || !state.session) {
    if (moveController === controller) {
      pendingRenameSources.delete(from)
      moveController = null
    }
    return
  }

  applyCommittedRename(from, to)
  await persistCommittedMutation('Move')
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  if (!patchMovedEntry(from, to, sourceIsFolder ? 'folder' : 'file')) {
    await restartVaultDiscovery()
  }
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  await revalidateActiveDocuments()
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  if (renameFolderNote)
    await renameMovedFolderNote(currentAdapter, generation, from, to, controller)
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  await settleWaypointCandidates(discoveryGeneration, currentAdapter)
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  await Promise.all([
    refreshWaypointsFor(sourceIsFolder ? to : parentPath(to), sourceIsFolder),
    refreshWaypointsFor(parentPath(from)),
  ])
  if (moveController === controller) {
    moveController = null
    updateWorkspace({ move: { phase: 'idle', progress: null, error: null, recoveries: [] } })
  }
}

// Validates the rename against the workspace and saves dirty notes under `from`
// so a move never strands unsaved edits. Returns whether the move may proceed.
async function saveBeforeRename(
  currentAdapter: VaultAdapter,
  from: string,
  to: string,
): Promise<boolean> {
  if (await currentAdapter.exists(to)) {
    notify(`Couldn't move: "${to}" already exists.`)
    return false
  }
  const session = state.session
  if (!session) return false
  try {
    renamePath(session, from, to)
  } catch (error) {
    notify(`Couldn't move: ${errMsg(error)}`)
    return false
  }
  const saves = await Promise.all(
    Object.values(session.workspace.documents)
      .filter(
        (document) =>
          pathWithin(document.path, from) && document.revision !== document.savedRevision,
      )
      .map((document) => save(document.path)),
  )
  if (saves.every(Boolean)) return true
  notify('Resolve the edit conflict before moving this entry.')
  return false
}

// A failed move may still have committed (recoverable from its journal).
// Returns whether the entry now lives at `to`.
async function moveOnDisk(
  currentAdapter: VaultAdapter,
  from: string,
  to: string,
  controller: AbortController,
): Promise<boolean> {
  try {
    await currentAdapter.move(from, to, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (moveController === controller) setMoveProgress(progress)
      },
    })
    return true
  } catch (error) {
    try {
      // A cancelled move still needs its journal inspected, so its signal stays out.
      if (await inspectFailedMove(currentAdapter, from, to)) return true
    } catch (inspectionError) {
      updateWorkspace({
        move: {
          phase: 'failed',
          progress: null,
          error: `Move failed and its recovery journal could not be inspected: ${errMsg(inspectionError)}`,
          recoveries: [],
        },
      })
    }
    pendingRenameSources.delete(from)
    rescheduleDirtyDocumentsWithin(from)
    if (state.move.phase !== 'needs-recovery' && moveController === controller) {
      updateWorkspace({
        move: {
          phase: controller.signal.aborted ? 'idle' : 'failed',
          progress: null,
          error: controller.signal.aborted ? null : errMsg(error),
          recoveries: workspace.move.recoveries,
        },
      })
    }
    if (!controller.signal.aborted) notify(`Couldn't move: ${errMsg(error)}`)
    return false
  }
}

function applyCommittedRename(from: string, to: string): void {
  if (!state.session) return
  replaceSession(renameSessionPath(state.session, from, to), false)
  pendingRenameSources.delete(from)
  for (const document of Object.values(state.session.workspace.documents)) {
    if (!pathWithin(document.path, to) || document.revision === document.savedRevision) continue
    scheduleDraft(document.path, document.revision)
    scheduleSave(document.path)
  }
  for (const path of [...hydratedPaths]) {
    if (!pathWithin(path, from)) continue
    hydratedPaths.delete(path)
    hydratedPaths.add(path === from ? to : `${to}${path.slice(from.length)}`)
  }
  renameMetadata(from, to)
}

// A folder note is named after its folder (Folder/Folder.md); after a folder
// rename it follows the new name unless that name is already taken.
async function renameMovedFolderNote(
  currentAdapter: VaultAdapter,
  generation: number,
  from: string,
  to: string,
  controller: AbortController,
): Promise<void> {
  const renamedNote = `${to}/${nameOf(to)}.md`
  const candidate = `${to}/${nameOf(from)}.md`
  try {
    if (
      candidate === renamedNote ||
      !(await currentAdapter.exists(candidate)) ||
      (await currentAdapter.exists(renamedNote)) ||
      !waypointContextIsCurrent(currentAdapter, generation)
    ) {
      return
    }
    await currentAdapter.move(candidate, renamedNote, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (moveController === controller) setMoveProgress(progress)
      },
    })
    if (!waypointContextIsCurrent(currentAdapter, generation)) return
    applyCommittedRename(candidate, renamedNote)
    await persistCommittedMutation('Folder-note move')
    if (!waypointContextIsCurrent(currentAdapter, generation)) return
    if (!patchMovedEntry(candidate, renamedNote, 'file')) await restartVaultDiscovery()
  } catch (error) {
    if (!waypointContextIsCurrent(currentAdapter, generation)) return
    notify(
      `Folder moved, but its folder note kept the old name. You can retry moving "${candidate}" to "${renamedNote}": ${errMsg(error)}`,
    )
  }
}

export function moveEntry(from: string, toFolder: string): Promise<void> {
  const base = nameOf(from)
  return renameEntry(from, toFolder ? `${toFolder}/${base}` : base)
}
function setMoveProgress(progress: MoveProgress): void {
  updateWorkspace({ move: { ...workspace.move, progress } })
}

export function cancelMove(): void {
  if (!moveController || workspace.move.phase !== 'moving') return
  updateWorkspace({ move: { ...workspace.move, phase: 'cancelling' } })
  moveController.abort(new DOMException('Move cancelled', 'AbortError'))
}

async function reconcileRecoveredMove(
  journal: MoveJournalV1,
  controller: AbortController,
): Promise<void> {
  if (controller.signal.aborted || state.session?.vaultId !== journal.vaultId) return
  if (state.session) {
    try {
      replaceSession(renameSessionPath(state.session, journal.from, journal.to), false)
      await flushSessionPersistence()
    } catch {
      // The recovered path may not have been part of the restored workspace.
    }
  }
  if (controller.signal.aborted || state.session?.vaultId !== journal.vaultId) return
  renameMetadata(journal.from, journal.to)
  await restartVaultDiscovery()
}

type MoveRecoveryChoice =
  'keep-source' | 'keep-destination' | 'resume' | 'preserve-both' | 'discard-destination'

type MoveRecoveryHandler = (
  currentAdapter: VaultAdapter,
  journal: MoveJournalV1,
  evidence: MoveRecoveryEvidence,
  controller: AbortController,
) => Promise<void>

export async function resolveMoveRecovery(id: string, choice: MoveRecoveryChoice): Promise<void> {
  const currentAdapter = adapter
  const item = state.move.recoveries.find((candidate) => candidate.journal.id === id)
  if (!currentAdapter || !item) return
  const journal = item.journal
  const controller = new AbortController()
  moveController = controller
  updateWorkspace({ move: { ...workspace.move, phase: 'moving', error: null } })
  try {
    const evidence = await currentAdapter.inspectMoveRecovery(journal, controller.signal)
    if (controller.signal.aborted || moveController !== controller) return
    await MOVE_RECOVERY_HANDLERS[choice](currentAdapter, journal, evidence, controller)
    if (adapter === currentAdapter) {
      await inspectPersistedMoves(currentAdapter, controller.signal)
    }
  } catch (error) {
    if (adapter === currentAdapter) {
      updateWorkspace({
        move: { ...workspace.move, phase: 'needs-recovery', error: errMsg(error) },
      })
    }
  } finally {
    if (moveController === controller) moveController = null
  }
}

// Each handler re-verifies the on-disk evidence it depends on and throws before
// deleting anything that no longer matches the journal.
const MOVE_RECOVERY_HANDLERS: Record<MoveRecoveryChoice, MoveRecoveryHandler> = {
  'preserve-both': async (currentAdapter, journal, evidence) => {
    if (evidence.stage !== 'matches' && evidence.stage !== 'missing') {
      throw new Error(
        'The staging copy could not be verified; all copies and the journal were preserved.',
      )
    }
    await discardStageAndJournal(currentAdapter, journal, evidence)
    await restartVaultDiscovery()
  },
  'discard-destination': async (currentAdapter, journal, evidence) => {
    if (evidence.source !== 'matches') {
      throw new Error('The source no longer matches the move journal; nothing was deleted.')
    }
    if (evidence.destination !== 'changed') {
      throw new Error(
        'The partial destination could not be verified as changed; nothing was deleted.',
      )
    }
    if (evidence.stage !== 'matches' && evidence.stage !== 'missing') {
      throw new Error('The staging copy could not be verified; nothing was deleted.')
    }
    await currentAdapter.remove(journal.to)
    await discardStageAndJournal(currentAdapter, journal, evidence)
    await restartVaultDiscovery()
  },
  'keep-source': async (currentAdapter, journal, evidence) => {
    if (evidence.source !== 'matches') {
      throw new Error('The source no longer matches the move journal; nothing was deleted.')
    }
    if (evidence.destination !== 'matches' && evidence.destination !== 'missing') {
      throw new Error('The destination has changed; nothing was deleted.')
    }
    if (evidence.stage !== 'matches' && evidence.stage !== 'missing') {
      throw new Error('The staging copy has changed; nothing was deleted.')
    }
    if (evidence.destination === 'matches') await currentAdapter.remove(journal.to)
    await discardStageAndJournal(currentAdapter, journal, evidence)
    await restartVaultDiscovery()
  },
  'keep-destination': async (currentAdapter, journal, evidence, controller) => {
    if (evidence.destination !== 'matches') {
      throw new Error('The destination does not match the move journal; nothing was deleted.')
    }
    if (evidence.source !== 'matches' && evidence.source !== 'missing') {
      throw new Error('The source has changed; nothing was deleted.')
    }
    if (evidence.stage !== 'matches' && evidence.stage !== 'missing') {
      throw new Error('The staging copy has changed; nothing was deleted.')
    }
    if (evidence.source === 'matches') await currentAdapter.remove(journal.from)
    await discardStageAndJournal(currentAdapter, journal, evidence)
    await reconcileRecoveredMove(journal, controller)
  },
  resume: async (currentAdapter, journal, evidence, controller) => {
    if (classifyMoveRecovery(journal, evidence) === 'needs-recovery') {
      throw new Error('The current evidence is not safe to resume; both copies were preserved.')
    }
    const action = await currentAdapter.recoverMove(journal, {
      signal: controller.signal,
      onProgress: (progress) => {
        if (moveController === controller) setMoveProgress(progress)
      },
    })
    if (action === 'needs-recovery') {
      throw new Error('The on-disk evidence changed; both copies and the journal were preserved.')
    }
    await reconcileRecoveredMove(journal, controller)
  },
}

// Removes a verified staging copy (never an unverified one) and the journal.
async function discardStageAndJournal(
  currentAdapter: VaultAdapter,
  journal: MoveJournalV1,
  evidence: MoveRecoveryEvidence,
): Promise<void> {
  if (journal.stagePath && evidence.stage === 'matches') {
    await currentAdapter.remove(parentPath(journal.stagePath))
  }
  await clearMoveJournal(currentAdapter.vaultId, journal.id)
}

export async function deleteEntry(path: string): Promise<void> {
  if (!adapter || state.editorMutationFrozen) return
  invalidateNavigation()
  const request = navigationEpoch
  await ownership?.whenActive()
  const currentAdapter = adapter
  const generation = sessionGeneration
  const entry = findEntry(vaultTree(), path)
  let isFolder = entry?.kind === 'folder'
  if (entry == null) {
    try {
      isFolder = (await currentAdapter.stat(path)) === null && (await currentAdapter.exists(path))
    } catch (error) {
      notify(`Couldn't delete: ${errMsg(error)}`)
      return
    }
  }
  if (!(await hydrateDeleteSuccessors(path, request))) return
  pendingDeletePaths.add(path)
  await settlePendingWritesWithin(path)
  try {
    if (state.editorMutationFrozen) {
      pendingDeletePaths.delete(path)
      rescheduleDirtyDocumentsWithin(path)
      return
    }
    if (adapter !== currentAdapter || generation !== sessionGeneration) return
    await currentAdapter.remove(path)
    if (adapter !== currentAdapter || generation !== sessionGeneration) return
    await commitDelete(path, isFolder, currentAdapter, generation)
  } catch (err) {
    pendingDeletePaths.delete(path)
    rescheduleDirtyDocumentsWithin(path)
    notify(`Couldn't delete: ${errMsg(err)}`)
  }
}

// Tabs showing the deleted path fall back to a successor; load those notes first
// so the workspace never lands on an unhydrated document. Returns whether the
// delete may proceed (false after a failed load or a newer navigation).
async function hydrateDeleteSuccessors(path: string, request: number): Promise<boolean> {
  const session = state.session
  if (!session) return true
  const preview = deleteSessionPath(session, path, state.settings.tabCloseBehavior)
  const successorPaths = new Set<string>()
  for (const group of session.workspace.groups) {
    const active = group.tabs.find((tab) => tab.id === group.activeTabId)
    if (!active || !pathWithin(active.path, path)) continue
    const previewGroup = preview.workspace.groups.find((candidate) => candidate.id === group.id)
    const successor = previewGroup?.tabs.find((tab) => tab.id === previewGroup.activeTabId)
    if (successor) successorPaths.add(successor.path)
  }
  try {
    await Promise.all([...successorPaths].map((successor) => hydrateDocument(successor)))
  } catch (error) {
    if (request === navigationEpoch) notify(`Couldn't prepare the next note: ${errMsg(error)}`)
    return false
  }
  return request === navigationEpoch
}

// Cancel scheduled saves/drafts under `path` and wait out saves already running.
async function settlePendingWritesWithin(path: string): Promise<void> {
  for (const timers of [saveTimers, draftTimers]) {
    for (const [documentPath, timer] of [...timers]) {
      if (!pathWithin(documentPath, path)) continue
      window.clearTimeout(timer)
      timers.delete(documentPath)
    }
  }
  await Promise.all(
    [...inFlightSaves]
      .filter(([documentPath]) => pathWithin(documentPath, path))
      .map(([, operation]) => operation),
  )
}

async function commitDelete(
  path: string,
  isFolder: boolean,
  currentAdapter: VaultAdapter,
  generation: number,
): Promise<void> {
  if (state.session) {
    replaceSession(deleteSessionPath(state.session, path, state.settings.tabCloseBehavior), false)
  }
  for (const hydrated of [...hydratedPaths]) {
    if (pathWithin(hydrated, path)) hydratedPaths.delete(hydrated)
  }
  pendingDeletePaths.delete(path)
  await persistCommittedMutation('Delete')
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  if (!patchDeletedEntry(path)) await restartVaultDiscovery()
  if (!waypointContextIsCurrent(currentAdapter, generation)) return
  void refreshWaypointsFor(parentPath(path))
  if (isFolder) {
    forgetPendingMetadataPath(path)
    forgetPlannerTasksUnder(path)
    reindexMetadata()
  } else {
    removeMetadata(path)
  }
}

export function setFlavor(flavor: Flavor): void {
  updateWorkspace({ flavor })
  document.documentElement.setAttribute('data-flavor', flavor)
  try {
    localStorage.setItem(FLAVOR_STORAGE_KEY, flavor)
  } catch {
    // private mode / storage disabled — flavor still applies for this session
  }
}

export function setMode(mode: ViewMode): void {
  updateWorkspace({ mode })
  saveMode(mode)
  updateSessionPreferences((preferences) => ({ ...preferences, viewMode: mode }))
}

export function cycleMode(): void {
  const order: ViewMode[] = ['source', 'live', 'read']
  setMode(order[(order.indexOf(state.mode) + 1) % order.length])
}

export function syncSidebarVisibilityForViewport(): void {
  const { ui, session } = workspace
  if (!session) return
  const { left, right } = dockedSidebars(window.innerWidth, session.preferences.sidebar)
  if (left === ui.left && right === ui.right) return
  updateWorkspace({
    ui: { ...ui, left, right, drawer: null, rightTab: right && ui.right ? ui.rightTab : 'focus' },
  })
}

function toggleSidebar(side: 'left' | 'right'): void {
  const { ui, session } = workspace
  const preferred = session?.preferences.sidebar ?? DEFAULT_VAULT_SESSION_PREFERENCES.sidebar
  const opening = !ui[side] && ui.drawer !== side
  const sidebar = { ...preferred, [`${side}Open`]: opening }
  if (side === 'right') sidebar.rightOpenExplicit = true
  const docked = dockedSidebars(window.innerWidth, sidebar)
  const temporary = ui.drawer === side || (opening && !docked[side])
  const drawer = temporary && opening ? side : null
  const visible = temporary ? dockedSidebars(window.innerWidth, preferred) : docked
  updateWorkspace({
    ui: {
      ...ui,
      ...visible,
      drawer,
      rightTab: side === 'right' || !visible.right ? 'focus' : ui.rightTab,
    },
  })
  if (!temporary) updateSessionPreferences((preferences) => ({ ...preferences, sidebar }))
}

export function toggleLeft(): void {
  toggleSidebar('left')
}

export function toggleRight(): void {
  toggleSidebar('right')
}

export function setSidebarWidthVar(side: 'left' | 'right', px: number): number {
  const other = side === 'left' ? 'right' : 'left'
  const otherWidth = workspace.ui[other] ? workspace[`${other}Width`] : 0
  const bounds = workspace.ui[side]
    ? sidebarBounds(side, window.innerWidth, otherWidth)
    : side === 'left'
      ? LEFT_BOUNDS
      : RIGHT_BOUNDS
  const clamped = clampWidth(px, bounds)
  const varName = side === 'left' ? '--sidebar-w' : '--right-w'
  document.documentElement.style.setProperty(varName, `${clamped}px`)
  return clamped
}

export function setLeftWidth(px: number): void {
  const clamped = setSidebarWidthVar('left', px)
  updateWorkspace({ leftWidth: clamped })
  updateSessionPreferences((preferences) => ({
    ...preferences,
    sidebar: { ...preferences.sidebar, leftWidth: clamped },
  }))
  syncSidebarVisibilityForViewport()
  try {
    localStorage.setItem(LEFT_WIDTH_KEY, String(clamped))
  } catch {
    // storage disabled — width still applies this session
  }
}

export function setRightWidth(px: number): void {
  const clamped = setSidebarWidthVar('right', px)
  updateWorkspace({ rightWidth: clamped })
  updateSessionPreferences((preferences) => ({
    ...preferences,
    sidebar: { ...preferences.sidebar, rightWidth: clamped },
  }))
  syncSidebarVisibilityForViewport()
  try {
    localStorage.setItem(RIGHT_WIDTH_KEY, String(clamped))
  } catch {
    // storage disabled — width still applies this session
  }
}

export function setRightTab(tab: RightTab): void {
  if (!workspace.ui.right && workspace.ui.drawer !== 'right') toggleRight()
  updateWorkspace({ ui: { ...workspace.ui, rightTab: tab } })
}

export function toggleFolder(path: string): void {
  setFolderExpanded(path, !Object.hasOwn(workspace.expanded, path))
}

export function setOverlay(key: keyof typeof closedOverlays, open: boolean): void {
  if (key === 'planner' && open && !getTaskPlanner()) return
  updateWorkspace({
    ui: { ...workspace.ui, ...closedOverlays, [key]: open },
    creator: null,
  })
}

export function openTablePalette(): void {
  updateWorkspace({
    ui: { ...workspace.ui, ...closedOverlays, palette: 'tables' },
    creator: null,
  })
}

// Settings is a non-modal floating window, independent of the exclusive overlay
// group above, so it can stay open alongside the palette/search.
export function setSettingsOpen(open: boolean): void {
  updateWorkspace({ ui: { ...workspace.ui, settings: open } })
}

export function toggleSettings(): void {
  setSettingsOpen(!workspace.ui.settings)
}

export function closeOverlays(): void {
  updateWorkspace({ ui: { ...workspace.ui, ...closedOverlays }, creator: null })
}

export function openCreator(kind: CreatorKind, folder = ''): void {
  if (kind === 'canvas' && !workspace.settings.modules.canvas) return
  updateWorkspace({ ui: { ...workspace.ui, ...closedOverlays }, creator: { kind, folder } })
}

export function closeCreator(): void {
  updateWorkspace({ creator: null })
}

export function dismissNotice(): void {
  setState((s) => {
    s.notice = null
  })
}

export function notify(message: string): void {
  setState((s) => {
    s.notice = message
  })
}

export function setGateError(message: string | null): void {
  setState((s) => {
    s.gateError = message
  })
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export { parentPath }

// ---- Settings ----------------------------------------------------------

function loadSettings(): OpalSettings {
  try {
    const raw = readLocalStorage(SETTINGS_STORAGE_KEY)
    return parseStoredSettings(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function persistSettings(): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(workspace.settings))
  } catch {
    // storage disabled — settings still apply this session
  }
}

function applySettings(s: OpalSettings): void {
  const root = document.documentElement.style
  const set = (name: string, value: string | null): void => {
    if (value) root.setProperty(name, value)
    else root.removeProperty(name)
  }
  set('--accent', s.accent === 'default' ? null : `var(--ctp-${s.accent})`)
  set(
    '--accent-hover',
    s.accent === 'default'
      ? null
      : `color-mix(in srgb, var(--ctp-${s.accent}) 80%, var(--ctp-text))`,
  )
  set('--font-ui', s.fontUi || null)
  set('--font-text', s.fontText || null)
  set('--font-mono', s.fontMono || null)
  set('--opal-font-size', `${s.fontSize}px`)
  set('--readable-width', `${s.lineWidth}px`)
  set('--reading-line-height', `${s.lineHeight}`)
  set('--tab-width', `${s.tabWidth}px`)
  set('--tab-max-visible', `${s.maxVisibleTabs}`)
  set('--heading-scale', `${s.headingScale}`)
}

export function setSetting<K extends keyof OpalSettings>(key: K, value: OpalSettings[K]): void {
  const foldersWereEnabled = workspace.settings.modules.folders
  const tasksWereEnabled = workspace.settings.modules.tasks
  const settings = { ...workspace.settings, [key]: value }
  updateWorkspace({
    settings,
    ...(workspace.creator?.kind === 'canvas' && !settings.modules.canvas ? { creator: null } : {}),
    ...(!settings.modules.tasks && workspace.ui.planner
      ? { ui: { ...workspace.ui, planner: false } }
      : {}),
  })
  applySettings(workspace.settings)
  persistSettings()
  if (key === 'modules') {
    applyTaskModuleChange(tasksWereEnabled)
    applyFolderModuleChange(foldersWereEnabled)
  }
  if (key === 'snippetsPath') void loadSnippets()
  const session = workspace.session
  if ((key === 'tabOpenLimitEnabled' || key === 'tabOpenLimit') && session) {
    let next = session
    for (const group of session.workspace.groups) {
      next = limitSessionTabs(next, group.id, tabLimitOptions())
    }
    replaceSession(next)
  }
}

export function setSettingsWindowBounds(bounds: SettingsWindowBounds | null): void {
  updateWorkspace({ settings: { ...workspace.settings, settingsWindowBounds: bounds } })
  persistSettings()
}

export function resetSettings(): void {
  const foldersWereEnabled = workspace.settings.modules.folders
  const tasksWereEnabled = workspace.settings.modules.tasks
  updateWorkspace({ settings: { ...DEFAULT_SETTINGS } })
  applySettings(workspace.settings)
  persistSettings()
  applyTaskModuleChange(tasksWereEnabled)
  applyFolderModuleChange(foldersWereEnabled)
  void loadSnippets()
}

// An unrelated module toggle must not invalidate in-flight task edits.
function applyTaskModuleChange(wasEnabled: boolean): void {
  if (wasEnabled !== workspace.settings.modules.tasks) applyPlannerActivation()
}

function applyFolderModuleChange(wasEnabled: boolean): void {
  const enabled = workspace.settings.modules.folders
  if (wasEnabled === enabled) return
  folderModuleEpoch += 1
  resetWaypointRefreshQueue()
  if (enabled && state.discovery.phase === 'complete') void refreshAllWaypoints()
}

// ---- Snippets ----------------------------------------------------------

let snippetRevision = 0
let snippetProblem: string | null = null

// `report` raises a notice after the snippets file is saved with entries Opal
// cannot use. The file itself is never rewritten; only valid entries expand.
export async function loadSnippets(report = false): Promise<void> {
  const revision = ++snippetRevision
  if (state.snippets.length) {
    setState((s) => {
      s.snippets = []
    })
  }
  const path = state.settings.snippetsPath.trim()
  if (!adapter || !path || !validSnippetPath(path)) return
  const token = adapter
  // A missing file disables snippets until the next reload. An earlier read must
  // never repopulate the menu after a newer edit or deletion at the same path.
  const file = await token.read(path).catch(() => undefined)
  if (
    !file ||
    revision !== snippetRevision ||
    adapter !== token ||
    state.settings.snippetsPath.trim() !== path
  )
    return
  const snippets = parseSnippets(file.content)
  setState((s) => {
    s.snippets = snippets
  })
  // Autosave repeats the same complaint while the file is being typed; say it once.
  const problem = snippetsProblem(file.content)
  if (report && problem && problem !== snippetProblem) {
    notify(`${path}: ${problem}. Invalid entries are not used.`)
  }
  snippetProblem = problem
}

// Both the inline editor and the direct Open command can create this file.
// Keep every operation bound to the vault and path that initiated it.
function snippetsTarget() {
  const path = workspace.settings.snippetsPath.trim()
  const currentAdapter = adapter
  const generation = sessionGeneration
  const owner = ownership
  if (!currentAdapter || !owner || !path || !validSnippetPath(path))
    throw new Error('No valid snippets file configured.')

  const assertCurrent = () => {
    if (
      adapter !== currentAdapter ||
      generation !== sessionGeneration ||
      workspace.settings.snippetsPath.trim() !== path ||
      workspace.editorMutationFrozen ||
      ownershipReleasing ||
      !owner.isActive() ||
      pathMutationPending(path)
    )
      throw new Error('The snippets file is no longer current.')
  }
  const assertWritable = () => {
    assertCurrent()
    if (hasLocalDraft(path) || documentForPath(path)?.conflict || inFlightSaves.has(path))
      throw new Error('The snippets file has pending changes.')
  }
  const write = async (text: string, expected?: FileStat) => {
    await owner.whenActive()
    assertWritable()
    if (!expected) {
      let folder = ''
      const parent = parentPath(path)
      for (const part of parent ? parent.split('/') : []) {
        folder = folder ? `${folder}/${part}` : part
        const exists = await currentAdapter.exists(folder)
        assertWritable()
        if (!exists) {
          await currentAdapter.createFolder(folder)
          assertWritable()
          patchCreatedEntry(folder, 'folder')
        }
      }
    }

    // Autosave waits for the whole commit, so a raw tab never saves against the
    // stat from before this write.
    const commit = async () => {
      // The adapter checks the original text digest as well as size and mtime,
      // and a competing create must not turn into an overwrite.
      const stat = expected
        ? await currentAdapter.write(path, text, expected)
        : await currentAdapter.create(path, text)
      if (adapter !== currentAdapter || generation !== sessionGeneration) return
      try {
        updateMetadata(path, text, stat)
        if (workspace.settings.snippetsPath.trim() === path) void loadSnippets()
        if (!expected && !patchCreatedEntry(path, 'file')) await restartVaultDiscovery()
        // A raw tab may have opened or become dirty during the write. Hydration
        // refreshes a clean tab and records a conflict instead of losing edits.
        if (adapter === currentAdapter && documentForPath(path)) await hydrateDocument(path)
      } catch (err) {
        notify(`Saved ${path}, but couldn't refresh it: ${errMsg(err)}`)
      }
    }
    const operation = commit()
    const saved = operation.then(
      () => true,
      () => false,
    )
    inFlightSaves.set(path, saved)
    try {
      await operation
    } finally {
      if (inFlightSaves.get(path) === saved) inFlightSaves.delete(path)
    }
  }
  return { path, currentAdapter, owner, assertCurrent, assertWritable, write }
}

export interface SnippetSession {
  path: string
  /** The file does not exist yet; `source` is the starting template. */
  create: boolean
  source: string
  /** Rejects instead of overwriting anything that changed since this session began. */
  save(text: string): Promise<void>
}

export async function editSnippetsFile(): Promise<SnippetSession> {
  const target = snippetsTarget()
  await target.owner.whenActive()
  target.assertCurrent()
  const { currentAdapter, path } = target
  // Include a raw tab's pending edit. A conflict or recovered draft has to be
  // resolved there, before anything is typed here.
  await save(path)
  target.assertWritable()
  const file = (await currentAdapter.exists(path)) ? await currentAdapter.read(path) : null
  target.assertCurrent()
  return {
    path,
    create: !file,
    source: file?.content ?? DEFAULT_SNIPPETS_TEMPLATE,
    save: (text: string) => target.write(text, file?.stat),
  }
}

export async function openSnippetsFile(): Promise<void> {
  if (!adapter || state.editorMutationFrozen) return
  const path = state.settings.snippetsPath.trim()
  if (!path) {
    notify('Set a snippets file path first')
    return
  }
  if (!validSnippetPath(path)) {
    notify('Snippets file must be a vault-relative .yaml or .yml path, e.g. Writing/snippets.yaml.')
    return
  }
  try {
    const target = snippetsTarget()
    await target.owner.whenActive()
    target.assertCurrent()
    if (!(await flushPendingSaveAsync())) return
    target.assertCurrent()
    // Opening a missing file with a crash draft recovers the draft instead.
    if (!hasLocalDraft(path) && !(await target.currentAdapter.exists(path)))
      await target.write(DEFAULT_SNIPPETS_TEMPLATE)
    target.assertCurrent()
    await openFile(path)
  } catch (err) {
    notify(`Couldn't open snippets file: ${errMsg(err)}`)
  }
}

// ---- Tasks -------------------------------------------------------------

export function getTaskPlanner(): TaskPlanner | null {
  const enabled = state.settings.modules.tasks
  return enabled ? planner() : null
}

export function plannerSettings(): PlannerSettings {
  return plannerSnapshot()?.settings ?? emptyPlannerSettings
}

export { plannerSnapshot }

function createPlanner(currentAdapter: VaultAdapter, generation: number, stored: unknown): void {
  const isCurrent = () =>
    adapter === currentAdapter && sessionGeneration === generation && getTaskPlanner() === instance
  const instance = new TaskPlanner(
    {
      save: (settings) => {
        if (isCurrent())
          updateSessionPreferences((preferences) => ({ ...preferences, planner: settings }))
      },
      edit: async (task, patch) => {
        await writeTask(task.path, isCurrent, (content) =>
          editTask(content, task, patch, localDay(), instance.settings.statuses),
        )
      },
      open: (task) => {
        if (isCurrent()) openTaskSource(task)
      },
      link: (target, fromPath) => {
        if (!isCurrent()) return
        const tree = vaultTree()
        const hash = target.indexOf('#')
        const note = (hash < 0 ? target : target.slice(0, hash)).trim()
        const path = note
          ? tree && resolveLink(note, resolveIndexForTree(tree), fromPath)
          : fromPath
        if (!path) {
          notify(`Couldn't find ${note}.`)
          return
        }
        closePlannerForNavigation()
        void openFileAtHeading(path, hash < 0 ? null : target.slice(hash + 1))
      },
      notify: (message) => {
        if (isCurrent()) notify(message)
      },
    },
    stored,
  )
  setPlanner(instance)
  unsubscribePlanner = instance.subscribe(setPlannerSnapshot)
  applyPlannerActivation(instance)
}

function disposePlanner(): void {
  unsubscribePlanner?.()
  unsubscribePlanner = undefined
  planner()?.destroy()
  setPlanner(null)
  setPlannerSnapshot(undefined)
  invalidatePlannerIndex()
  pendingTaskWrites.clear()
}

function applyPlannerActivation(instance = planner()): void {
  taskModuleSequence++
  const enabled = workspace.settings.modules.tasks
  instance?.setEnabled(enabled)
  if (!enabled) {
    discardPlannerSnapshot()
    return
  }
  if (ownership?.isActive() && state.metadataHealth.status !== 'failed') scheduleMetadataStartup()
  if (state.metadataHealth.error) instance?.setTasks(undefined, state.metadataHealth.error.message)
  else schedulePlannerTasks()
}

function discardPlannerSnapshot(): void {
  window.clearTimeout(plannerTaskTimer)
  plannerTaskTimer = undefined
  plannerTaskRequest = undefined
  indexedPlannerTasks = undefined
  loadedPlannerIndexRevision = -1
  plannerDraftTasks.clear()
}

function invalidatePlannerIndex(error?: string): void {
  discardPlannerSnapshot()
  planner()?.setTasks(undefined, error)
}

function schedulePlannerTasks(): void {
  if (!getTaskPlanner() || !metadataInitFinished || plannerTaskTimer !== undefined) return
  plannerTaskTimer = window.setTimeout(() => {
    plannerTaskTimer = undefined
    refreshPlannerTasks()
  }, 80)
}

function refreshPlannerTasks(): void {
  const instance = getTaskPlanner()
  const client = metadata
  if (
    !instance ||
    !client ||
    !metadataInitFinished ||
    !ownership?.isActive() ||
    ownershipReleasing ||
    plannerTaskRequest
  )
    return

  if (indexedPlannerTasks && loadedPlannerIndexRevision === plannerIndexRevision) {
    publishPlannerTasks(instance, indexedPlannerTasks, false)
    return
  }
  const revision = plannerIndexRevision
  const request = client.tasks()
  plannerTaskRequest = request
  const isCurrent = () =>
    plannerTaskRequest === request && metadata === client && getTaskPlanner() === instance
  void request.then(
    (tasks) => {
      if (!isCurrent()) return
      plannerTaskRequest = undefined
      if (!ownership?.isActive() || ownershipReleasing) return
      if (revision !== plannerIndexRevision) {
        schedulePlannerTasks()
        return
      }
      indexedPlannerTasks = tasks
      loadedPlannerIndexRevision = revision
      publishPlannerTasks(instance, tasks, true)
    },
    (error) => {
      if (!isCurrent()) return
      plannerTaskRequest = undefined
      if (!isExpectedMetadataCancellation(error)) instance.setTasks(undefined, errMsg(error))
      if (revision !== plannerIndexRevision) schedulePlannerTasks()
    },
  )
}

// A deleted folder is followed by a full reindex, during which the planner is not
// refreshed. Drop its tasks now rather than showing them until the scan finishes.
function forgetPlannerTasksUnder(path: string): void {
  const instance = getTaskPlanner()
  if (!instance || !indexedPlannerTasks) return
  indexedPlannerTasks = indexedPlannerTasks.filter((task) => !pathWithin(task.path, path))
  publishPlannerTasks(instance, indexedPlannerTasks, true)
}

function publishPlannerTasks(instance: TaskPlanner, indexed: TaskItem[], newIndex: boolean): void {
  // The worker is the vault-wide index. Overlay only dirty open documents so
  // a check or date edit is visible before autosave, without indexing drafts to disk.
  const documents = workspace.session?.workspace.documents
  const dirty = new Set<string>()
  let draftsChanged = false
  for (const document of Object.values(documents ?? {})) {
    const { path, content, revision, savedRevision } = document
    if (revision === savedRevision || !isMarkdownPath(path)) continue
    dirty.add(path)
    const previous = plannerDraftTasks.get(path)
    if (previous?.content === content) continue
    const tasks = parseTasks(path, content)
    plannerDraftTasks.set(path, { content, tasks })
    // Typing in prose leaves a note's tasks as they were. The planner already
    // shows exactly these rows, so republishing the whole vault would only
    // reclassify, re-render and re-schedule reminders for no visible change.
    if (!newIndex && !draftsChanged) {
      draftsChanged =
        !previous ||
        previous.tasks.length !== tasks.length ||
        (tasks.length > 0 && JSON.stringify(previous.tasks) !== JSON.stringify(tasks))
    }
  }
  for (const path of plannerDraftTasks.keys()) {
    if (dirty.has(path)) continue
    plannerDraftTasks.delete(path)
    draftsChanged = true
  }
  if (!newIndex && !draftsChanged) return
  if (!dirty.size) {
    instance.setTasks(indexed)
    return
  }
  const live = indexed.filter((task) => !dirty.has(task.path))
  for (const { tasks } of plannerDraftTasks.values()) {
    for (const task of tasks) live.push(task)
  }
  instance.setTasks(live)
}

function closePlannerForNavigation(): void {
  if (workspace.ui.planner) setOverlay('planner', false)
}

export function openTaskSource(task: Pick<TaskItem, 'path' | 'line'>): void {
  closePlannerForNavigation()
  void openFileAtLine(task.path, task.line, state.activePaneId)
}

const pendingTaskWrites = new Map<string, symbol>()

// Every task control shares the same permissions, session and revision guards.
async function writeTask(
  path: string,
  isCurrent: () => boolean,
  transform: (content: string) => string | null,
): Promise<void> {
  const currentAdapter = adapter
  const currentOwnership = ownership
  const generation = sessionGeneration
  const modules = taskModuleSequence
  const permitted = () =>
    adapter === currentAdapter &&
    generation === sessionGeneration &&
    modules === taskModuleSequence &&
    !workspace.editorMutationFrozen &&
    !ownershipReleasing &&
    isCurrent() &&
    ![...pendingRenameSources, ...pendingDeletePaths].some((target) => pathWithin(path, target))
  const assertCurrent = () => {
    if (!permitted() || !currentOwnership?.isActive())
      throw new Error('The task view is no longer current.')
  }
  if (!currentAdapter || !currentOwnership || !isMarkdownPath(path) || !permitted())
    throw new Error('The task view is no longer current.')
  if (pendingTaskWrites.has(path))
    throw new Error('Another task edit is already in progress in this note.')
  const lock = Symbol()
  pendingTaskWrites.set(path, lock)

  const checkPermission = async () => {
    if (
      currentAdapter.kind === 'fsa' &&
      (await currentAdapter.root.queryPermission({ mode: 'readwrite' })) !== 'granted'
    )
      throw new Error('Write permission is unavailable.')
    assertCurrent()
  }
  const updateOpen = (document: DocumentSession, diskStat: FileStat | null) => {
    if (!hydratedPaths.has(path) || document.conflict || !sameStat(document.baseStat, diskStat))
      throw new Error(
        'The note changed on disk. Reload it or resolve the conflict before editing the task.',
      )
    const next = transform(document.content)
    if (next !== null && !setDocContent(path, next, document.revision))
      throw new Error('The note changed while the task was being edited.')
  }
  try {
    await currentOwnership.whenActive()
    assertCurrent()
    await checkPermission()
    assertCurrent()

    const pendingSave = inFlightSaves.get(path)
    if (pendingSave) {
      await pendingSave
      assertCurrent()
    }
    const before = documentForPath(path)
    if (before) {
      const diskStat = await currentAdapter.stat(path)
      assertCurrent()
      await checkPermission()
      assertCurrent()
      const open = documentForPath(path)
      if (!open) throw new Error('The note closed while the task was being edited.')
      updateOpen(open, diskStat)
      return
    }

    const { content, stat } = await currentAdapter.read(path)
    assertCurrent()
    await checkPermission()
    assertCurrent()
    const openedDuringRead = documentForPath(path)
    if (openedDuringRead) {
      updateOpen(openedDuringRead, stat)
      return
    }
    const next = transform(content)
    if (next === null || next === content) return
    const written = await currentAdapter.write(path, next, stat)
    if (adapter === currentAdapter && generation === sessionGeneration) {
      updateMetadata(path, next, written)
      recordWaypointContent(path, next)
    }
  } finally {
    if (pendingTaskWrites.get(path) === lock) pendingTaskWrites.delete(path)
  }
}

async function tryTaskWrite(
  path: string,
  isCurrent: () => boolean,
  transform: (content: string) => string | null,
): Promise<boolean> {
  if (!adapter || !isMarkdownPath(path) || !isCurrent()) return false
  const generation = sessionGeneration
  try {
    await writeTask(path, isCurrent, transform)
    return true
  } catch (error) {
    if (sessionGeneration === generation && isCurrent())
      notify(`Couldn't update task: ${errMsg(error)}`)
    return false
  }
}

function taskOnLine(path: string, content: string, line: number, expectedLine?: string): TaskItem {
  if (expectedLine !== undefined && content.split(/\r?\n/)[line] !== expectedLine)
    throw new Error('The task changed. Refresh the note before editing it.')
  const task = parseTasks(path, content).find((candidate) => candidate.line === line)
  if (!task) throw new Error('The task is no longer at this line.')
  return task
}

export function openTaskEditorAt(path: string, line: number, expectedLine?: string): void {
  const instance = getTaskPlanner()
  const doc = documentForPath(path)
  if (!instance || !doc) return
  try {
    instance.edit(document.body, taskOnLine(path, doc.content, line, expectedLine))
  } catch (error) {
    notify(`Couldn't edit task: ${errMsg(error)}`)
  }
}

export async function toggleTaskAt(
  path: string,
  line: number,
  expectedLine?: string,
): Promise<void> {
  const instance = getTaskPlanner()
  await tryTaskWrite(
    path,
    () => getTaskPlanner() === instance,
    (content) => {
      const task = taskOnLine(path, content, line, expectedLine)
      if (!instance) return cycleTaskLine(content, line, localDay())
      const statuses = instance.settings.statuses
      const current = statusFor(task, statuses)
      if (current.status === 'non-task') return null
      return editTask(content, task, { marker: current.next }, localDay(), statuses)
    },
  )
}

export async function setTaskStatusAt(
  path: string,
  line: number,
  status: TaskStatus,
  expectedLine?: string,
): Promise<void> {
  const instance = getTaskPlanner()
  await tryTaskWrite(
    path,
    () => getTaskPlanner() === instance,
    (content) => {
      const task = taskOnLine(path, content, line, expectedLine)
      return instance
        ? editTask(
            content,
            task,
            { marker: statusToChar(status) },
            localDay(),
            instance.settings.statuses,
          )
        : setTaskStatusLine(content, line, status, localDay())
    },
  )
}

export async function setTaskMarkerAt(
  path: string,
  line: number,
  marker: string,
  expectedLine?: string,
): Promise<void> {
  const instance = getTaskPlanner()
  if (!instance) return
  await tryTaskWrite(
    path,
    () => getTaskPlanner() === instance,
    (content) =>
      editTask(
        content,
        taskOnLine(path, content, line, expectedLine),
        { marker },
        localDay(),
        instance.settings.statuses,
      ),
  )
}

export async function completeFocusTask(task: TaskItem): Promise<void> {
  const instance = getTaskPlanner()
  await tryTaskWrite(
    task.path,
    () => getTaskPlanner() === instance,
    (content) => {
      if (instance)
        return editTask(content, task, { marker: 'x' }, localDay(), instance.settings.statuses)
      // Keep the legacy completion stamp, but validate the snapshot first.
      setDataviewTask(content, task, true)
      return setTaskStatusLine(content, task.line, 'done', localDay())
    },
  )
}

/**
 * `'marker'` replaced only the checkbox symbol, so the control may show it at once.
 * `'edited'` followed the configured Tasks cycle (dates, recurrence, deletion), which
 * can add or remove rows; the shared index must publish the real result.
 */
export type DataviewToggle = 'marker' | 'edited' | false

export async function toggleDataviewTask(
  task: DvTaskResult['task'],
  checked: boolean,
  isCurrent: () => boolean,
): Promise<DataviewToggle> {
  const instance = getTaskPlanner()
  const statuses = instance?.settings.statuses
  // Symbols configured as non-tasks, and Tasks being off, keep plain Dataview behavior.
  const patch = instance && statuses ? taskTogglePatch(task, statuses) : undefined
  const written = await tryTaskWrite(
    task.path,
    () =>
      workspace.settings.modules.dataview &&
      getTaskPlanner() === instance &&
      instance?.settings.statuses === statuses &&
      isCurrent(),
    (content) =>
      patch
        ? editTask(content, task, patch, localDay(), statuses)
        : setDataviewTask(content, task, checked),
  )
  return written && (patch ? 'edited' : 'marker')
}

// ---- Folder templates --------------------------------------------------

const defaultTemplateSettings = readTemplateSettings(undefined)

function folderActionGuard(): () => boolean {
  const currentAdapter = adapter
  const generation = sessionGeneration
  const moduleEpoch = folderModuleEpoch
  const settingsEpoch = templateSettingsEpoch
  const navigation = navigationEpoch
  return () =>
    currentAdapter !== null &&
    adapter === currentAdapter &&
    generation === sessionGeneration &&
    moduleEpoch === folderModuleEpoch &&
    settingsEpoch === templateSettingsEpoch &&
    navigation === navigationEpoch &&
    workspace.settings.modules.folders &&
    !workspace.editorMutationFrozen
}

function pathMutationPending(path: string): boolean {
  for (const target of pendingRenameSources) if (pathWithin(path, target)) return true
  for (const target of pendingDeletePaths) if (pathWithin(path, target)) return true
  return false
}

function hasLocalDraft(path: string): boolean {
  const document = documentForPath(path)
  return (
    !!(document && document.revision !== document.savedRevision) ||
    (workspace.session !== null && Object.hasOwn(workspace.session.drafts, path))
  )
}

function vaultTemplatePaths(): string[] {
  return templateFiles(
    markdownFilesForTree(vaultTree()).map((file) => file.path),
    workspace.session?.preferences.templates ?? defaultTemplateSettings,
  )
}

async function readRenderedTemplate(
  currentAdapter: VaultAdapter,
  path: string,
  context: TemplateContext,
  isCurrent: () => boolean,
): Promise<string | null> {
  const template = documentForPath(path)
  const source =
    template &&
    hydratedPaths.has(path) &&
    !template.conflict &&
    template.revision !== template.savedRevision
      ? template.content
      : (await currentAdapter.read(path)).content
  if (!isCurrent()) return null
  return renderTemplate(source, context, (label, initial) =>
    isCurrent() ? promptTemplate(document.body, label, initial) : Promise.resolve(null),
  )
}

export async function configureFolderTemplates(): Promise<void> {
  const isCurrent = folderActionGuard()
  const session = workspace.session
  if (!session || !isCurrent()) return
  const tree = vaultTree()
  const settings = await configureTemplates(
    document.body,
    session.preferences.templates ?? defaultTemplateSettings,
    foldersForTree(tree),
    markdownFilesForTree(tree).map((file) => file.path),
  )
  if (!settings || !isCurrent()) return
  templateSettingsEpoch += 1
  updateSessionPreferences((preferences) => ({ ...preferences, templates: settings }))
}

// ---- Portable preferences ----------------------------------------------

// Reads and writes can span permission prompts and vault switches. Settings from one
// vault must never land in another, or in a vault that is being released.
function preferencesGuard(): () => void {
  const currentAdapter = adapter
  const currentOwnership = ownership
  const generation = sessionGeneration
  if (!currentAdapter || !currentOwnership || !workspace.session)
    throw new Error('Open a vault first.')
  return () => {
    if (
      adapter !== currentAdapter ||
      ownership !== currentOwnership ||
      generation !== sessionGeneration ||
      ownershipReleasing
    )
      throw new Error('The vault changed. Try again.')
  }
}

async function preferencesPermission(currentAdapter: VaultAdapter): Promise<void> {
  if (
    currentAdapter.kind === 'fsa' &&
    (await currentAdapter.root.queryPermission({ mode: 'readwrite' })) !== 'granted'
  )
    throw new Error('Write permission is unavailable.')
}

export async function savePreferencesToVault(): Promise<string> {
  const assertCurrent = preferencesGuard()
  const currentAdapter = adapter!
  if (workspace.editorMutationFrozen) throw new Error('The vault is read-only right now.')
  await ownership!.whenActive()
  assertCurrent()
  await preferencesPermission(currentAdapter)
  assertCurrent()
  const session = workspace.session!
  const settings = planner()?.settings ?? readPlannerSettings(session.preferences.planner)
  const templates = session.preferences.templates ?? defaultTemplateSettings
  const stat = await currentAdapter.stat(PREFERENCES_PATH)
  assertCurrent()
  if (stat === null) {
    // A file created since the check is another author's data: create never overwrites it.
    await currentAdapter.create(PREFERENCES_PATH, serializePreferences(settings, templates, null))
    if (!patchCreatedEntry(PREFERENCES_PATH, 'file')) await restartVaultDiscovery()
  } else {
    // Only replace a previous Opal preferences file, and only if it is unchanged since read.
    const { content, stat: read } = await currentAdapter.read(PREFERENCES_PATH)
    assertCurrent()
    await currentAdapter.write(
      PREFERENCES_PATH,
      serializePreferences(settings, templates, content),
      read,
    )
  }
  return `Saved ${PREFERENCES_PATH} to the vault.`
}

/** Returns null when the user declines to replace the local settings. */
export async function loadPreferencesFromVault(
  confirm: (preferences: PortablePreferences) => Promise<boolean>,
): Promise<string | null> {
  const assertCurrent = preferencesGuard()
  const currentAdapter = adapter!
  await ownership!.whenActive()
  assertCurrent()
  if ((await currentAdapter.stat(PREFERENCES_PATH)) === null)
    throw new Error(`${PREFERENCES_PATH} was not found in this vault.`)
  const { content } = await currentAdapter.read(PREFERENCES_PATH)
  assertCurrent()
  const preferences = parsePreferences(content)
  if (!(await confirm(preferences))) return null
  assertCurrent()
  const instance = planner()
  const session = workspace.session
  if (!instance || !session) throw new Error('Settings are not ready yet.')
  const previous = { planner: instance.settings, templates: session.preferences.templates }
  const apply = (next: { planner: PlannerSettings; templates?: TemplateSettings }) => {
    instance.replaceSettings(next.planner)
    templateSettingsEpoch += 1
    updateSessionPreferences((current) => ({
      ...current,
      planner: instance.settings,
      templates: next.templates,
    }))
  }
  apply(preferences)
  try {
    await flushSessionPersistence()
  } catch (error) {
    // Rules this device cannot keep would vanish on reload; do not leave them half-applied.
    if (adapter === currentAdapter && instance === planner()) apply(previous)
    throw new Error(
      `Could not load the settings because this device could not store them: ${errMsg(error)}`,
    )
  }
  return `Loaded ${describePreferences(preferences)} from ${PREFERENCES_PATH}.`
}

async function requestFolderChild(parent: string, project: boolean): Promise<void> {
  const isCurrent = folderActionGuard()
  if (!isCurrent()) return
  const label = project ? 'Project folder name' : 'Note name'
  const name = await promptTemplate(document.body, label, '')
  if (name === null || !isCurrent()) return
  const problem = entryNameError(findFolder(vaultTree(), parent), project ? 'folder' : 'note', name)
  if (problem) {
    notify(problem)
    return
  }
  if (project) await createFolder(parent, name, true)
  else await createNote(parent, name, true)
}

export function requestProjectFolder(parent = ''): Promise<void> {
  return requestFolderChild(parent, true)
}

export function requestTemplatedNote(parent = ''): Promise<void> {
  return requestFolderChild(parent, false)
}

export async function insertTemplate(): Promise<void> {
  const currentAdapter = adapter
  const actionIsCurrent = folderActionGuard()
  if (!currentAdapter || !actionIsCurrent() || workspace.ui.planner) return
  const group = state.activePaneId
  const tab = activeTab(group)
  const path = tab?.path ?? null
  const revision = documentForPath(path)?.revision
  if (!path || !isMarkdownPath(path) || revision === undefined) return
  const navigation = selectionRequestSeq
  const view = activeEditor()
  if (!view || !canFormat(view)) return
  const editorState = view.state
  const { doc, selection } = editorState
  const isCurrent = () =>
    actionIsCurrent() &&
    selectionRequestSeq === navigation &&
    !workspace.ui.planner &&
    state.activePaneId === group &&
    activeTab(group)?.id === tab?.id &&
    documentForPath(path)?.revision === revision &&
    activeEditor() === view &&
    view.state === editorState &&
    canFormat(view)
  if (!isCurrent()) return
  try {
    const selected = await chooseTemplate(document.body, vaultTemplatePaths())
    if (selected === null || !isCurrent()) return
    const { from, to } = selection.main
    const content = await readRenderedTemplate(
      currentAdapter,
      selected,
      { path, selection: doc.sliceString(from, to) },
      isCurrent,
    )
    if (content === null || !isCurrent()) return
    const insert = editorState.toText(content)
    view.dispatch({
      changes: { from, to, insert },
      selection: { anchor: from + insert.length },
      scrollIntoView: true,
      userEvent: 'input.template',
    })
    view.focus()
  } catch (error) {
    if (isCurrent()) notify(`Couldn't insert template: ${errMsg(error)}`)
  }
}

// ---- Waypoint ----------------------------------------------------------

function recordWaypointContent(path: string, content: string): void {
  const identity = waypointCandidateForPath(path)
  if (!identity) return
  const { folderPath, priority } = identity
  const slot = priority === 'named-note' ? 'namedNote' : 'index'
  const containsWaypoint = hasWaypoint(content)
  const status = containsWaypoint ? 'waypoint' : 'plain'
  const previous = waypointMembership.candidates.get(folderPath)?.[slot]
  if (previous?.status === status) return
  const generation = waypointMembership.generation
  const hadWaypoint = waypointMembership.folders.has(folderPath)
  applyWaypointTransition({ type: 'candidate-upsert', path, generation }, false)
  const candidate = waypointMembership.candidates.get(folderPath)?.[slot]
  if (!candidate) return
  applyWaypointTransition(
    {
      type: 'candidate-result',
      path,
      hasWaypoint: containsWaypoint,
      generation,
      revision: candidate.revision,
    },
    false,
  )
  syncWaypointReadErrors()
  publishWaypointMembership(
    state.discovery.phase === 'complete' && pendingWaypointReads(waypointMembership).length === 0,
  )
  if (hadWaypoint !== waypointMembership.folders.has(folderPath))
    void refreshWaypointsFor(folderPath)
}

function refreshOpenedWaypoint(path: string, content: string): void {
  if (folderNotePath(vaultTree(), parentPath(path)) !== path) return
  recordWaypointContent(path, content)
  void refreshWaypointsFor(parentPath(path))
}

function waypointContextIsCurrent(currentAdapter: VaultAdapter, generation: number): boolean {
  return adapter === currentAdapter && sessionGeneration === generation
}

async function updateWaypointFor(
  path: string,
  currentAdapter: VaultAdapter,
  generation: number,
): Promise<boolean> {
  const epoch = waypointRefreshEpoch
  const isCurrent = () =>
    waypointContextIsCurrent(currentAdapter, generation) &&
    epoch === waypointRefreshEpoch &&
    workspace.settings.modules.folders &&
    !state.editorMutationFrozen &&
    !ownershipReleasing &&
    !pathMutationPending(path)
  if (!isMarkdownPath(path) || !isCurrent()) return false
  const expand = (content: string): string | null => {
    if (!hasWaypoint(content)) return null
    const folder = findFolder(vaultTree(), parentPath(path))
    if (!folder) return null
    const next = updateWaypointInContent(
      content,
      generateWaypointList(folder, waypointMembership.folders),
    )
    return next === content ? null : next
  }

  const updateOpen = (document: DocumentSession): boolean => {
    if (!hydratedPaths.has(path) || document.conflict) return false
    const next = expand(document.content)
    if (next === null || !setDocContent(path, next, document.revision)) return false
    recordWaypointContent(path, next)
    return true
  }
  try {
    await ownership?.whenActive()
    if (!isCurrent()) return false
    return await withFolderNoteAccess(path, async () => {
      if (!isCurrent()) return false
      const document = documentForPath(path)
      if (document) return updateOpen(document)
      if (hasLocalDraft(path)) return false
      const { content, stat } = await currentAdapter.read(path)
      if (!isCurrent()) return false
      const opened = documentForPath(path)
      if (opened) return updateOpen(opened)
      if (hasLocalDraft(path)) return false
      const next = expand(content)
      if (next === null) return false
      const written = await currentAdapter.write(path, next, stat)
      if (!waypointContextIsCurrent(currentAdapter, generation)) return false
      updateMetadata(path, next, written)
      recordWaypointContent(path, next)
      return true
    })
  } catch (err) {
    if (isCurrent()) notify(`Couldn't update waypoint: ${errMsg(err)}`)
    return false
  }
}

export async function updateWaypoint(path: string): Promise<boolean> {
  const currentAdapter = adapter
  if (!currentAdapter) return false
  return updateWaypointFor(path, currentAdapter, sessionGeneration)
}

// Coalesce all callers onto one ancestor pass. A note is written at most once
// per pass even when several mutations affect the same branch.
export function refreshWaypointsFor(folderPath: string, subtree = false): Promise<void> {
  const currentAdapter = adapter
  if (
    !currentAdapter ||
    !workspace.settings.modules.folders ||
    state.discovery.phase !== 'complete'
  )
    return Promise.resolve()
  const generation = sessionGeneration
  const epoch = waypointRefreshEpoch
  const pending = waypointRefreshPending
  const tree = vaultTree()
  const enqueue = (dir: string) => {
    if (!waypointMembership.folders.has(dir)) return
    const note = folderNotePath(tree, dir)
    if (note) pending.add(note)
  }
  let dir = folderPath
  for (;;) {
    enqueue(dir)
    if (!dir) break
    dir = parentPath(dir)
  }
  if (subtree) {
    for (const dir of waypointMembership.folders)
      if (!folderPath || dir.startsWith(`${folderPath}/`)) enqueue(dir)
  }
  if (!waypointRefreshOperation) {
    let operation: Promise<void>
    operation = Promise.resolve()
      .then(async () => {
        while (
          epoch === waypointRefreshEpoch &&
          waypointContextIsCurrent(currentAdapter, generation) &&
          pending.size > 0
        ) {
          const paths = [...pending]
          pending.clear()
          for (const path of paths) {
            if (
              epoch !== waypointRefreshEpoch ||
              !waypointContextIsCurrent(currentAdapter, generation)
            )
              return
            await updateWaypointFor(path, currentAdapter, generation)
          }
        }
      })
      .finally(() => {
        if (epoch === waypointRefreshEpoch && waypointRefreshOperation === operation)
          waypointRefreshOperation = null
      })
    waypointRefreshOperation = operation
  }
  return waypointRefreshOperation
}

export function refreshAllWaypoints(): Promise<void> {
  return refreshWaypointsFor('', true)
}

export async function rebuildWaypointMembership(): Promise<void> {
  if (workspace.settings.modules.folders) await restartVaultDiscovery()
}

export async function createFolderNote(folderPath: string, project = false): Promise<void> {
  await ensureFolderHome(folderPath, project, true)
}

async function ensureFolderHome(
  folderPath: string,
  project: boolean,
  flush: boolean,
): Promise<boolean> {
  const currentAdapter = adapter
  const generation = sessionGeneration
  const folderIsCurrent = folderActionGuard()
  if (!currentAdapter || !waypointContextIsCurrent(currentAdapter, generation)) return false
  const canCreate = () => folderIsCurrent() && !pathMutationPending(folderPath)
  const openExisting = async (path: string): Promise<boolean> => {
    if (!waypointContextIsCurrent(currentAdapter, generation) || state.editorMutationFrozen)
      return false
    if (project) {
      if (canCreate()) notify('This folder already has a folder note.')
      return false
    }
    return openFile(path)
  }

  try {
    await ownership?.whenActive()
    if (!waypointContextIsCurrent(currentAdapter, generation) || state.editorMutationFrozen)
      return false
    const existing = folderNotePath(vaultTree(), folderPath)
    if (existing) return openExisting(existing)
    if (!canCreate() || (flush && !(await flushPendingSaveAsync())) || !canCreate()) return false
    if (folderPath && !(await currentAdapter.exists(folderPath))) {
      if (canCreate()) notify(`Couldn't create folder note: "${folderPath}" no longer exists.`)
      return false
    }
    const index = joinPath(folderPath, 'index.md')
    const path = folderPath ? joinPath(folderPath, `${nameOf(folderPath)}.md`) : index
    if (await currentAdapter.stat(path)) return openExisting(path)
    if (index !== path && (await currentAdapter.stat(index))) return openExisting(index)
    if (!canCreate() || hasLocalDraft(path) || (index !== path && hasLocalDraft(index)))
      return false
    const content = project ? projectHome(folderPath) : folderHome(folderPath)
    const stat = await currentAdapter.create(path, content)
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    if (!patchCreatedEntry(path, 'file', content)) await restartVaultDiscovery()
    if (!waypointContextIsCurrent(currentAdapter, generation)) return false
    updateMetadata(path, content, stat)
    await openFile(path)
    if (waypointContextIsCurrent(currentAdapter, generation)) await refreshWaypointsFor(folderPath)
    return true
  } catch (err) {
    if (canCreate()) notify(`Couldn't create folder note: ${errMsg(err)}`)
    return false
  }
}

function flushVisibilityBoundary(): void {
  if (document.visibilityState !== 'hidden') return
  const generation = sessionGeneration
  void flushPendingDrafts()
    .catch(reportBackgroundPersistenceFailure)
    .then(async () => {
      if (generation !== sessionGeneration) return
      await flushPendingSaveAsync()
      if (generation === sessionGeneration) await flushSessionPersistence()
    })
    .catch(reportBackgroundPersistenceFailure)
}

document.addEventListener('visibilitychange', flushVisibilityBoundary)
window.addEventListener('pagehide', () => {
  void flushPendingDrafts()
    .then(() => flushSessionPersistence())
    .catch(reportBackgroundPersistenceFailure)
})

applySettings(state.settings)

// Apply persisted sidebar widths to the layout CSS vars (JS overrides the
// theme.css fallbacks). Setters keep these in sync while dragging.
document.documentElement.style.setProperty('--sidebar-w', `${state.leftWidth}px`)
document.documentElement.style.setProperty('--right-w', `${state.rightWidth}px`)

function loadMode(): ViewMode {
  const m = readLocalStorage(MODE_STORAGE_KEY)
  return m === 'source' || m === 'live' || m === 'read' ? m : 'live'
}

function saveMode(mode: ViewMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode)
  } catch {
    // storage disabled — mode still applies this session
  }
}

function loadLeftWidth(): number {
  const v = parseInt(readLocalStorage(LEFT_WIDTH_KEY) ?? '', 10)
  return clampWidth(Number.isNaN(v) ? 280 : v, LEFT_BOUNDS)
}

function loadRightWidth(): number {
  const v = parseInt(readLocalStorage(RIGHT_WIDTH_KEY) ?? '', 10)
  return clampWidth(Number.isNaN(v) ? 320 : v, RIGHT_BOUNDS)
}
