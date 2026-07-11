import { batch } from 'solid-js'
import { createStore } from 'solid-js/store'
import { MetadataClient } from './metadata'
import type { IndexProgress, TaskStatus } from './metadata/types'
import {
  DEFAULT_SETTINGS,
  type OpalSettings,
  parseStoredSettings,
  SETTINGS_STORAGE_KEY,
  type SettingsWindowBounds,
} from './settings'
import { DEFAULT_SNIPPETS_TEMPLATE, parseSnippets, type Snippet } from './snippets'
import { createOpenRequestGate } from './store-tab-race'
import {
  closeTab as closeTabModel,
  deleteTabPaths,
  limitTabs,
  type OpenTab,
  openTab,
  pinTab as pinTabModel,
  renameTabPaths,
} from './tabs'
import { cycleTaskLine, setTaskStatusLine } from './tasks'
import { DEFAULT_FLAVOR, FLAVOR_STORAGE_KEY, type Flavor, isFlavor } from './theme/catppuccin'
import { findHeadingLine, generateTocList, hasToc, parseHeadings, updateTocInContent } from './toc'
import { entryNameError, findEntry, findFolder, firstMarkdown, folderNotePath } from './tree'
import type { FileStat, TFolder } from './types'
import { ConflictError, type VaultAdapter, type VaultKind } from './vault/adapter'
import { createVaultOwnership, type VaultOwnership } from './vault/ownership'
import { clearPersistedVault } from './vault/persist'
import { ensureMdExt, extOf, nameOf, parentPath } from './vault/walk'
import {
  generateWaypointList,
  getWaypointFlag,
  hasWaypoint,
  setWaypointFlag,
  updateWaypointInContent,
} from './waypoint'

export type ViewMode = 'source' | 'live' | 'read'
export type RightTab = 'backlinks' | 'outline' | 'tags'
const MODE_STORAGE_KEY = 'opal-mode'
const LEFT_WIDTH_KEY = 'opal-left-w'
const RIGHT_WIDTH_KEY = 'opal-right-w'

export interface OpenDoc {
  path: string
  content: string
  stat: FileStat
  dirty: boolean
}

export interface UiState {
  left: boolean
  right: boolean
  rightTab: RightTab
  palette: boolean
  switcher: boolean
  search: boolean
  graph: boolean
  settings: boolean
}

export interface CreatorState {
  kind: 'note' | 'folder'
  /** Folder the new entry lands in; '' = vault root. */
  folder: string
}

export interface OpalState {
  status: 'gate' | 'opening' | 'ready'
  vaultName: string | null
  vaultKind: VaultKind | null
  active: boolean
  tree: TFolder | null
  activeFile: string | null
  doc: OpenDoc | null
  tabs: OpenTab[]
  mode: ViewMode
  flavor: Flavor
  leftWidth: number
  rightWidth: number
  /** Path with an unresolved external-edit conflict, or null. */
  conflictPath: string | null
  notice: string | null
  index: IndexProgress
  /** Bumped whenever the worker index changes, so resources refetch. */
  indexVersion: number
  ui: UiState
  creator: CreatorState | null
  expanded: Record<string, boolean>
  settings: OpalSettings
  snippets: Snippet[]
}

function initialFlavor(): Flavor {
  const attr = document.documentElement.getAttribute('data-flavor')
  if (isFlavor(attr)) return attr
  const stored = localStorage.getItem(FLAVOR_STORAGE_KEY)
  return isFlavor(stored) ? stored : DEFAULT_FLAVOR
}

const [state, setState] = createStore<OpalState>({
  status: 'gate',
  vaultName: null,
  vaultKind: null,
  active: true,
  tree: null,
  activeFile: null,
  doc: null,
  tabs: [],
  mode: loadMode(),
  flavor: initialFlavor(),
  leftWidth: loadLeftWidth(),
  rightWidth: loadRightWidth(),
  conflictPath: null,
  notice: null,
  index: { indexed: 0, total: 0, done: true },
  indexVersion: 0,
  ui: {
    left: true,
    right: true,
    rightTab: 'backlinks',
    palette: false,
    switcher: false,
    search: false,
    graph: false,
    settings: false,
  },
  creator: null,
  expanded: {},
  settings: loadSettings(),
  snippets: [],
})

export { state }

// Non-reactive singletons. Components reach these via the getters.
let adapter: VaultAdapter | null = null
let metadata: MetadataClient | null = null
let ownership: VaultOwnership | null = null
let saveTimer: number | undefined
let tabActivitySeq = 0
const openRequests = createOpenRequestGate()

let metadataStartScheduled = false
let metadataInitFinished = false
let metadataSessionId = 0
const pendingMetadataUpdates = new Map<string, string>()

function isMarkdownPath(path: string): boolean {
  return extOf(nameOf(path)) === 'md'
}

function disposeMetadataClient(): void {
  metadataSessionId++
  metadata?.dispose()
  metadata = null
  metadataStartScheduled = false
  metadataInitFinished = false
  pendingMetadataUpdates.clear()
}

function afterPaint(cb: () => void): void {
  if (document.visibilityState === 'visible') {
    requestAnimationFrame(() => window.setTimeout(cb, 0))
  } else {
    window.setTimeout(cb, 0)
  }
}

function markMarkdownOpenedForMetadata(path: string, content: string): void {
  if (!isMarkdownPath(path)) return
  if (!metadataInitFinished) pendingMetadataUpdates.set(path, content)
  scheduleMetadataStartup()
}

function scheduleMetadataStartup(): void {
  const next = adapter
  if (!next || metadata || metadataStartScheduled || state.status !== 'ready') return
  metadataStartScheduled = true
  const vaultId = next.vaultId
  const sessionId = metadataSessionId
  afterPaint(() => {
    metadataStartScheduled = false
    if (
      sessionId !== metadataSessionId ||
      !adapter ||
      adapter.vaultId !== vaultId ||
      metadata ||
      state.status !== 'ready'
    )
      return
    startMetadataClient(adapter)
  })
}

function startMetadataClient(next: VaultAdapter): void {
  if (metadata) return
  const client = new MetadataClient()
  metadata = client
  metadataInitFinished = false
  client.onProgress((p) => setState('index', p))
  client.onChange(() => setState('indexVersion', (v) => v + 1))
  initMetadataClient(client, next)
}

function initMetadataClient(client: MetadataClient, next: VaultAdapter): void {
  metadataInitFinished = false
  const vaultId = next.vaultId
  void client
    .init(next.root, vaultId)
    .then(() => {
      if (metadata !== client || adapter?.vaultId !== vaultId) return
      metadataInitFinished = true
      flushPendingMetadataUpdates(client)
    })
    .catch((err) => {
      if (metadata !== client || adapter?.vaultId !== vaultId) return
      metadata = null
      metadataInitFinished = false
      pendingMetadataUpdates.clear()
      client.dispose()
      setState('index', { indexed: 0, total: 0, done: true })
      notify(metadataInitFailureNotice(err))
    })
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
  for (const [path, content] of updates) void client.update(path, content)
}

function updateMetadata(path: string, content: string): void {
  if (!isMarkdownPath(path)) return
  if (!metadataInitFinished) pendingMetadataUpdates.set(path, content)
  const client = metadata
  if (client) void client.update(path, content)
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
  void metadata?.remove(path)
}

function renamePendingMetadataPath(from: string, to: string): void {
  const prefix = `${from}/`
  for (const [path, content] of [...pendingMetadataUpdates]) {
    if (path === from || path.startsWith(prefix)) {
      pendingMetadataUpdates.delete(path)
      pendingMetadataUpdates.set(path === from ? to : to + path.slice(from.length), content)
    }
  }
}

function renameMetadata(from: string, to: string): void {
  renamePendingMetadataPath(from, to)
  void metadata?.rename(from, to)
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

function tabLimitOptions() {
  return { enabled: state.settings.tabOpenLimitEnabled, limit: state.settings.tabOpenLimit }
}

function setTabsForOpenedPath(path: string, preview: boolean): void {
  setState('tabs', (tabs) =>
    openTab(tabs, {
      path,
      preview,
      reusePreview: state.settings.tabReusePreview,
      activePath: path,
      activatedAt: nextTabActivity(),
      limit: tabLimitOptions(),
    }),
  )
}

function clearActiveFile(): void {
  batch(() => {
    setState('activeFile', null)
    setState('doc', null)
    setState('conflictPath', null)
  })
}

function pathWithin(path: string | null, target: string): boolean {
  return path === target || path?.startsWith(`${target}/`) === true
}

function renamedOpenPath(path: string | null, from: string, to: string): string | null {
  if (path === null) return null
  if (path === from) return to
  const prefix = `${from}/`
  return path.startsWith(prefix) ? `${to}${path.slice(from.length)}` : path
}

function applyOpenPathRename(from: string, to: string): string | null {
  const active = state.activeFile
  const docPath = state.doc?.path ?? null
  const conflict = state.conflictPath
  const nextActive = renamedOpenPath(active, from, to)
  const nextDocPath = renamedOpenPath(docPath, from, to)
  const nextConflict = renamedOpenPath(conflict, from, to)

  if (nextActive === active && nextDocPath === docPath && nextConflict === conflict) return null

  batch(() => {
    if (nextActive !== active) setState('activeFile', nextActive)
    if (state.doc && nextDocPath !== docPath) setState('doc', 'path', nextDocPath ?? state.doc.path)
    if (nextConflict !== conflict) setState('conflictPath', nextConflict)
  })
  return nextActive !== active ? nextActive : null
}

export async function readNoteForExport(path: string): Promise<{ path: string; content: string }> {
  if (state.doc?.path === path && state.doc.dirty) {
    return { path, content: state.doc.content }
  }
  if (!adapter) throw new Error('No vault is open.')
  const { content } = await adapter.read(path)
  return { path, content }
}

export async function forgetVaultOnThisDevice(): Promise<void> {
  if (adapter && !(await flushPendingSaveAsync())) {
    throw new Error(
      'Save or resolve the active note conflict before forgetting this vault on this device.',
    )
  }

  const client = metadata ?? new MetadataClient()
  const disposeTemporaryClient = client !== metadata
  let purged = false
  try {
    await client.purgeLocalIndexes()
    purged = true
    client.dispose()
    if (!disposeTemporaryClient && metadata === client) metadata = null
    await clearPersistedVault()
  } catch (err) {
    if (!purged && disposeTemporaryClient) client.dispose()
    throw err
  }

  resetVaultSession()
}

function resetVaultSession(): void {
  openRequests.invalidate()
  cancelPendingSave()
  ownership?.dispose()
  ownership = null
  disposeMetadataClient()
  adapter = null
  waypointFolders = new Set()
  setWaypointFlag('%% Waypoint %%')
  batch(() => {
    setState('status', 'gate')
    setState('vaultName', null)
    setState('vaultKind', null)
    setState('active', true)
    setState('tree', null)
    setState('activeFile', null)
    setState('doc', null)
    setState('tabs', [])
    setState('conflictPath', null)
    setState('notice', null)
    setState('index', { indexed: 0, total: 0, done: true })
    setState('indexVersion', (v) => v + 1)
    setState('expanded', {})
    setState('snippets', [])
    setState('creator', null)
    setState('ui', 'palette', false)
    setState('ui', 'switcher', false)
    setState('ui', 'search', false)
    setState('ui', 'graph', false)
    setState('ui', 'settings', false)
  })
}

export async function openVault(next: VaultAdapter): Promise<void> {
  ownership?.dispose()
  ownership = null
  openRequests.invalidate()
  batch(() => {
    setState('status', 'opening')
    setState('vaultName', next.name)
    setState('vaultKind', next.kind)
    setState('active', true)
    setState('activeFile', null)
    setState('doc', null)
    setState('tabs', [])
    setState('conflictPath', null)
    setState('expanded', {})
    setState('snippets', [])
  })
  adapter = next

  disposeMetadataClient()

  const tree = await next.list()
  batch(() => {
    setState('tree', tree)
    setState('status', 'ready')
  })
  ownership = createVaultOwnership(next.vaultId, {
    onAcquire: async () => {
      await metadata?.resume()
      setState('active', true)
      await resyncActiveFileFromDisk()
      if (state.doc && isMarkdownPath(state.doc.path)) scheduleMetadataStartup()
    },
    onRelease: async () => {
      await flushPendingSaveAsync()
      await metadata?.pause()
      setState('active', false)
    },
    onChange: (active) => setState('active', active),
  })
  ownership.start()
  void loadSnippets()
  setWaypointFlag('%% Waypoint %%') // reset to default first so a custom flag never leaks into the next vault
  try {
    const cfg = JSON.parse((await next.read('.obsidian/plugins/waypoint/data.json')).content) as {
      waypointFlag?: unknown
    }
    if (typeof cfg.waypointFlag === 'string') setWaypointFlag(cfg.waypointFlag)
  } catch {
    // no waypoint config in this vault -> keep the default flag
  }
  void refreshAllWaypoints()

  const first = firstMarkdown(tree)
  if (first) void openFile(first.path)
}

export async function refreshTree(): Promise<void> {
  if (!adapter) return
  setState('tree', await adapter.list())
}

export async function openFile(path: string): Promise<boolean> {
  const request = openRequests.begin(path)
  if (!adapter) return false
  if (!(await flushPendingSaveAsync())) return false // keep current note open to resolve its conflict
  if (!openRequests.isCurrent(request)) return false
  try {
    const { content, stat } = await adapter.read(path)
    if (!openRequests.isCurrent(request)) return false
    batch(() => {
      setState('doc', { path, content, stat, dirty: false })
      setState('activeFile', path)
      setState('conflictPath', null)
      setTabsForOpenedPath(path, state.settings.tabReusePreview)
    })
    markMarkdownOpenedForMetadata(path, content)
    return true
  } catch (err) {
    if (!openRequests.isCurrent(request)) return false
    notify(`Couldn't open ${path}: ${errMsg(err)}`)
    return false
  }
}

export async function closeTab(path: string): Promise<void> {
  if (state.activeFile !== path) {
    openRequests.invalidatePath(path)
    const result = closeTabModel(
      state.tabs,
      path,
      state.activeFile,
      state.settings.tabCloseBehavior,
    )
    setState('tabs', result.tabs)
    return
  }

  const closeRequest = openRequests.begin(path)
  if (!(await flushPendingSaveAsync())) return
  if (!openRequests.isCurrent(closeRequest)) return
  const result = closeTabModel(state.tabs, path, state.activeFile, state.settings.tabCloseBehavior)
  setState('tabs', result.tabs)
  clearActiveFile()
  if (result.nextPath) await openFile(result.nextPath)
}

export function pinTab(path: string): void {
  setState('tabs', (tabs) => pinTabModel(tabs, path))
}

// Open `path` (if not already active) then scroll to a `#heading` anchor, if any.
// Same-note links skip the re-open (no editor reset). Both EditorPane (live) and
// ReadingView listen for `opal:scroll-to-line` (0-based source line).
export async function openFileAtHeading(path: string, anchor: string | null): Promise<void> {
  if (path !== state.activeFile && !(await openFile(path))) return
  if (state.activeFile !== path || !anchor) return
  const line = findHeadingLine(state.doc?.content ?? '', anchor)
  if (line === null) return
  requestAnimationFrame(() => {
    if (state.activeFile !== path) return
    window.dispatchEvent(new CustomEvent('opal:scroll-to-line', { detail: { line } }))
  })
}

export function setDocContent(content: string): void {
  if (!state.doc) return
  batch(() => {
    setState('tabs', (tabs) => pinTabModel(tabs, state.doc?.path ?? ''))
    setState('doc', 'content', content)
    setState('doc', 'dirty', true)
  })
  scheduleSave()
}

function scheduleSave(): void {
  window.clearTimeout(saveTimer)
  saveTimer = window.setTimeout(() => void save(), 700)
}

export function flushPendingSave(): void {
  cancelPendingSave()
  if (state.doc?.dirty) void save()
}

export async function flushPendingSaveAsync(): Promise<boolean> {
  cancelPendingSave()
  // The user can keep typing during the async write, re-dirtying the doc; loop
  // (bounded) so a file switch never drops post-save keystrokes.
  for (let i = 0; i < 5 && state.doc?.dirty; i++) {
    if (!(await save())) return false
  }
  return !state.doc?.dirty
}

function cancelPendingSave(): void {
  window.clearTimeout(saveTimer)
  saveTimer = undefined
}

async function resyncActiveFileFromDisk(): Promise<void> {
  if (!adapter || !state.doc) return
  cancelPendingSave()
  const path = state.doc.path
  const stat = await adapter.stat(path)
  if (state.doc?.path !== path) return
  if (!stat || stat.mtimeMs !== state.doc.stat.mtimeMs || stat.size !== state.doc.stat.size) {
    await reloadFromDisk()
  }
}

export async function save(): Promise<boolean> {
  if (!adapter) return true
  await ownership?.whenActive()
  const doc = state.doc
  if (!doc?.dirty) return true
  const { path, content } = doc
  try {
    const stat = await adapter.write(path, content, doc.stat)
    updateMetadata(path, content)
    if (path === state.settings.snippetsPath.trim()) void loadSnippets()
    if (state.doc?.path === path) {
      batch(() => {
        setState('doc', 'stat', stat)
        setState('doc', 'dirty', state.doc?.content !== content)
        setState('conflictPath', null)
      })
    }
    // Expand/refresh a `%% toc %%` marker from the note's own headings, but only
    // when the active doc still equals the saved snapshot (don't clobber keystrokes).
    if (state.doc?.path === path && state.doc?.content === content && hasToc(content)) {
      const list = generateTocList(parseHeadings(content), path.replace(/\.md$/i, ''))
      const next = updateTocInContent(content, list)
      if (next !== null && next !== content) setDocContent(next)
    }
    if (folderNotePath(state.tree, parentPath(path)) === path)
      void refreshWaypointsFor(parentPath(path))
    return true
  } catch (err) {
    if (err instanceof ConflictError) {
      if (state.doc?.path === path) setState('conflictPath', path)
      return false
    }
    notify(`Save failed: ${errMsg(err)}`)
    return false
  }
}

// Re-read the file from disk, discarding in-memory edits (conflict resolution).
export async function reloadFromDisk(): Promise<void> {
  if (!adapter || !state.doc) return
  const path = state.doc.path
  try {
    const { content, stat } = await adapter.read(path)
    updateMetadata(path, content)
    if (state.doc?.path !== path) return
    batch(() => {
      setState('doc', { path, content, stat, dirty: false })
      setState('conflictPath', null)
    })
  } catch (err) {
    if (!(err instanceof DOMException && err.name === 'NotFoundError')) {
      // Transient read error (permission/IO) — keep the unsaved doc + banner.
      notify(`Couldn't reload "${path}": ${errMsg(err)}`)
      return
    }
    // The file was deleted on disk; drop it from the UI.
    openRequests.invalidate()
    removeMetadata(path)
    await refreshTree()
    if (state.doc?.path === path) {
      const result = deleteTabPaths(
        state.tabs,
        path,
        state.activeFile,
        state.settings.tabCloseBehavior,
      )
      setState('tabs', result.tabs)
      clearActiveFile()
      if (result.nextPath) await openFile(result.nextPath)
    }
    notify(`"${path}" was deleted on disk.`)
  }
}

// Force-write over the external change (conflict resolution).
export async function overwriteConflict(): Promise<void> {
  if (!adapter || !state.doc) return
  await ownership?.whenActive()
  const doc = state.doc
  if (!doc) return
  const { path, content } = doc
  try {
    const stat = await adapter.write(path, content)
    updateMetadata(path, content)
    await refreshTree() // may have re-created a file deleted on disk
    if (state.doc?.path !== path) return
    batch(() => {
      setState('doc', 'stat', stat)
      setState('doc', 'dirty', state.doc?.content !== content)
      setState('conflictPath', null)
    })
  } catch (err) {
    notify(`Save failed: ${errMsg(err)}`)
  }
}

export async function createNote(folderPath: string, name: string): Promise<boolean> {
  if (!adapter) return false
  const trimmed = name.trim()
  if (entryNameError(findFolder(state.tree, folderPath), 'note', trimmed) != null) return false
  await ownership?.whenActive()
  if (folderPath !== '' && !(await adapter.exists(folderPath))) {
    notify(`Couldn't create note: "${folderPath}" no longer exists.`)
    return false
  }
  if (!(await flushPendingSaveAsync())) return false // resolve the current note's conflict first
  const file = ensureMdExt(trimmed)
  const path = folderPath ? `${folderPath}/${file}` : file
  try {
    const stat = await adapter.create(path, '')
    await refreshTree()
    updateMetadata(path, '')
    openRequests.invalidate()
    batch(() => {
      setState('doc', { path, content: '', stat, dirty: false })
      setState('activeFile', path)
      setTabsForOpenedPath(path, false)
      setState('mode', 'live')
    })
    markMarkdownOpenedForMetadata(path, '')
    void refreshWaypointsFor(folderPath)
    return true
  } catch (err) {
    notify(`Couldn't create note: ${errMsg(err)}`)
    return false
  }
}

export async function createFolder(parent: string, name: string): Promise<boolean> {
  if (!adapter) return false
  const trimmed = name.trim()
  if (entryNameError(findFolder(state.tree, parent), 'folder', trimmed) != null) return false
  await ownership?.whenActive()
  if (parent !== '' && !(await adapter.exists(parent))) {
    notify(`Couldn't create folder: "${parent}" no longer exists.`)
    return false
  }
  const path = parent ? `${parent}/${trimmed}` : trimmed
  if (await adapter.exists(path)) {
    notify(`Couldn't create folder: "${path}" already exists.`)
    return false
  }
  try {
    await adapter.createFolder(path)
    batch(() => {
      setState('expanded', path, true)
    })
    await refreshTree()
    void refreshWaypointsFor(parent)
    return true
  } catch (err) {
    notify(`Couldn't create folder: ${errMsg(err)}`)
    return false
  }
}

export async function renameEntry(from: string, to: string): Promise<void> {
  if (!adapter || from === to) return
  openRequests.invalidate()
  await ownership?.whenActive()
  const wasActive = pathWithin(state.activeFile, from)
  if (wasActive && !(await flushPendingSaveAsync())) {
    notify('Resolve the edit conflict on this note before moving it.')
    return
  }
  // Renaming a folder with a name-matched folder note (Folder/Folder.md) should
  // follow-rename that note so it stays the folder note of the new folder.
  const renameFolderNote =
    findEntry(state.tree, from)?.kind === 'folder' &&
    folderNotePath(state.tree, from) === `${from}/${nameOf(from)}.md`
  try {
    await adapter.rename(from, to)
    let movedNote: string | null = null
    const renamedNote = `${to}/${nameOf(to)}.md`
    if (renameFolderNote) {
      const candidate = `${to}/${nameOf(from)}.md`
      if (
        candidate !== renamedNote &&
        (await adapter.exists(candidate)) &&
        !(await adapter.exists(renamedNote))
      ) {
        await adapter.rename(candidate, renamedNote)
        movedNote = candidate
      }
    }
    await refreshTree()
    openRequests.invalidate()
    applyOpenPathRename(from, to)
    renameMetadata(from, to)
    setState('tabs', (tabs) => renameTabPaths(tabs, from, to))
    if (movedNote) {
      applyOpenPathRename(movedNote, renamedNote)
      renameMetadata(movedNote, renamedNote)
      setState('tabs', (tabs) => renameTabPaths(tabs, movedNote, renamedNote))
    }
    await refreshWaypointsFor(to)
    await refreshWaypointsFor(parentPath(from))
  } catch (err) {
    notify(`Couldn't rename: ${errMsg(err)}`)
  }
}

export function moveEntry(from: string, toFolder: string): Promise<void> {
  const base = nameOf(from)
  return renameEntry(from, toFolder ? `${toFolder}/${base}` : base)
}

export async function deleteEntry(path: string): Promise<void> {
  if (!adapter) return
  openRequests.invalidate()
  await ownership?.whenActive()
  const entry = findEntry(state.tree, path)
  const isFolder = entry?.kind === 'folder'
  const affectsActive = pathWithin(state.activeFile, path)
  if (affectsActive) {
    cancelPendingSave() // don't resurrect a file we're deleting
  } else if (!(await flushPendingSaveAsync())) return
  try {
    await adapter.remove(path)
    await refreshTree()
    void refreshWaypointsFor(parentPath(path))
    if (isFolder) {
      forgetPendingMetadataPath(path)
      reindexMetadata()
    } else {
      removeMetadata(path)
    }
    openRequests.invalidate()
    const currentAffectsActive = pathWithin(state.activeFile, path)
    const result = deleteTabPaths(
      state.tabs,
      path,
      state.activeFile,
      state.settings.tabCloseBehavior,
    )
    setState('tabs', result.tabs)
    if (currentAffectsActive) {
      clearActiveFile()
      if (result.nextPath) await openFile(result.nextPath)
    }
  } catch (err) {
    notify(`Couldn't delete: ${errMsg(err)}`)
  }
}

export function setFlavor(flavor: Flavor): void {
  setState('flavor', flavor)
  document.documentElement.setAttribute('data-flavor', flavor)
  try {
    localStorage.setItem(FLAVOR_STORAGE_KEY, flavor)
  } catch {
    // private mode / storage disabled — flavor still applies for this session
  }
}

export function setMode(mode: ViewMode): void {
  setState('mode', mode)
  saveMode(mode)
}

export function cycleMode(): void {
  const order: ViewMode[] = ['source', 'live', 'read']
  setMode(order[(order.indexOf(state.mode) + 1) % order.length])
}

export function toggleLeft(): void {
  setState('ui', 'left', (v) => !v)
}

export function toggleRight(): void {
  setState('ui', 'right', (v) => !v)
}

export function setSidebarWidthVar(side: 'left' | 'right', px: number): number {
  const clamped = side === 'left' ? clampLeft(px) : clampRight(px)
  const varName = side === 'left' ? '--sidebar-w' : '--right-w'
  document.documentElement.style.setProperty(varName, `${clamped}px`)
  return clamped
}

export function setLeftWidth(px: number): void {
  const clamped = clampLeft(px)
  setState('leftWidth', clamped)
  document.documentElement.style.setProperty('--sidebar-w', `${clamped}px`)
  try {
    localStorage.setItem(LEFT_WIDTH_KEY, String(clamped))
  } catch {
    // storage disabled — width still applies this session
  }
}

export function setRightWidth(px: number): void {
  const clamped = clampRight(px)
  setState('rightWidth', clamped)
  document.documentElement.style.setProperty('--right-w', `${clamped}px`)
  try {
    localStorage.setItem(RIGHT_WIDTH_KEY, String(clamped))
  } catch {
    // storage disabled — width still applies this session
  }
}

export function setRightTab(tab: RightTab): void {
  batch(() => {
    setState('ui', 'rightTab', tab)
    setState('ui', 'right', true)
  })
}

export function toggleFolder(path: string): void {
  setState('expanded', path, (v) => !v)
}

export function setOverlay(key: 'palette' | 'switcher' | 'search' | 'graph', open: boolean): void {
  batch(() => {
    setState('ui', 'palette', false)
    setState('ui', 'switcher', false)
    setState('ui', 'search', false)
    setState('ui', 'graph', false)
    setState('creator', null)
    setState('ui', key, open)
  })
}

// Settings is a non-modal floating window, independent of the exclusive overlay
// group above, so it can stay open alongside the palette/search.
export function setSettingsOpen(open: boolean): void {
  setState('ui', 'settings', open)
}

export function toggleSettings(): void {
  setState('ui', 'settings', (v) => !v)
}

export function closeOverlays(): void {
  batch(() => {
    setState('ui', 'palette', false)
    setState('ui', 'switcher', false)
    setState('ui', 'search', false)
    setState('ui', 'graph', false)
    setState('creator', null)
  })
}

export function openCreator(kind: 'note' | 'folder', folder = ''): void {
  batch(() => {
    setState('ui', 'palette', false)
    setState('ui', 'switcher', false)
    setState('ui', 'search', false)
    setState('ui', 'graph', false)
    setState('creator', { kind, folder })
  })
}

export function closeCreator(): void {
  setState('creator', null)
}

export function dismissNotice(): void {
  setState('notice', null)
}

export function notify(message: string): void {
  setState('notice', message)
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export { parentPath }

// ---- Settings ----------------------------------------------------------

function loadSettings(): OpalSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY)
    return parseStoredSettings(raw ? JSON.parse(raw) : null)
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

function persistSettings(): void {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(state.settings))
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
  setState('settings', key as keyof OpalSettings, value)
  applySettings(state.settings)
  persistSettings()
  if (key === 'snippetsPath') void loadSnippets()
  if (key === 'tabOpenLimitEnabled' || key === 'tabOpenLimit') {
    setState('tabs', (tabs) => limitTabs(tabs, state.activeFile, tabLimitOptions()))
  }
}

export function setSettingsWindowBounds(bounds: SettingsWindowBounds | null): void {
  setState('settings', 'settingsWindowBounds', bounds)
  persistSettings()
}

export function resetSettings(): void {
  setState('settings', { ...DEFAULT_SETTINGS })
  applySettings(state.settings)
  persistSettings()
  void loadSnippets()
}

// ---- Snippets ----------------------------------------------------------

export async function loadSnippets(): Promise<void> {
  if (!adapter) return
  const path = state.settings.snippetsPath.trim()
  if (!path) {
    setState('snippets', [])
    return
  }
  const token = adapter
  try {
    const { content } = await adapter.read(path)
    if (adapter !== token || state.settings.snippetsPath.trim() !== path) return
    setState('snippets', parseSnippets(content))
  } catch {
    if (adapter === token && state.settings.snippetsPath.trim() === path) setState('snippets', [])
  }
}

async function ensureParentDirs(path: string): Promise<void> {
  if (!adapter) return
  const parent = parentPath(path)
  if (!parent) return
  let cur = ''
  for (const seg of parent.split('/')) {
    cur = cur ? `${cur}/${seg}` : seg
    if (!(await adapter.exists(cur))) await adapter.createFolder(cur)
  }
}

export async function openSnippetsFile(): Promise<void> {
  if (!adapter) return
  await ownership?.whenActive()
  if (!(await flushPendingSaveAsync())) return
  const path = state.settings.snippetsPath.trim()
  if (!path) {
    notify('Set a snippets file path first')
    return
  }
  try {
    if (await adapter.exists(path)) {
      await openFile(path)
    } else {
      await ensureParentDirs(path)
      await adapter.create(path, DEFAULT_SNIPPETS_TEMPLATE)
      await refreshTree()
      updateMetadata(path, DEFAULT_SNIPPETS_TEMPLATE)
      await openFile(path)
      void loadSnippets()
    }
  } catch (err) {
    notify(`Couldn't open snippets file: ${errMsg(err)}`)
  }
}

// ---- Tasks -------------------------------------------------------------

export function localToday(): string {
  const d = new Date()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${d.getFullYear()}-${mm}-${dd}`
}

// Toggle a task anywhere in the vault. Active doc -> in-memory (normal autosave);
// background file -> read + toggle + conflict-checked write + reindex.
export async function toggleTaskAt(path: string, line: number): Promise<void> {
  if (!adapter) return
  await ownership?.whenActive()
  const today = localToday()
  if (state.doc?.path === path) {
    const next = cycleTaskLine(state.doc.content, line, today)
    if (next !== null) setDocContent(next)
    return
  }
  try {
    const { content, stat } = await adapter.read(path)
    const next = cycleTaskLine(content, line, today)
    if (next === null) return
    await adapter.write(path, next, stat)
    updateMetadata(path, next)
  } catch (err) {
    notify(`Couldn't update task: ${errMsg(err)}`)
  }
}

// Set a task anywhere in the vault to an explicit status. Active doc ->
// in-memory (normal autosave); background file -> read + set +
// conflict-checked write + reindex.
export async function setTaskStatusAt(
  path: string,
  line: number,
  status: TaskStatus,
): Promise<void> {
  if (!adapter) return
  await ownership?.whenActive()
  const today = localToday()
  if (state.doc?.path === path) {
    const next = setTaskStatusLine(state.doc.content, line, status, today)
    if (next !== null) setDocContent(next)
    return
  }
  try {
    const { content, stat } = await adapter.read(path)
    const next = setTaskStatusLine(content, line, status, today)
    if (next === null) return
    await adapter.write(path, next, stat)
    updateMetadata(path, next)
  } catch (err) {
    notify(`Couldn't update task: ${errMsg(err)}`)
  }
}

// ---- Waypoint ----------------------------------------------------------

// Folder paths whose folder note holds a waypoint — parent maps prune at these.
let waypointFolders = new Set<string>()

export async function updateWaypoint(path: string): Promise<boolean> {
  if (!adapter) return false
  await ownership?.whenActive()
  const folder = findFolder(state.tree, parentPath(path))
  if (!folder) return false
  const list = generateWaypointList(folder, waypointFolders)
  if (state.doc?.path === path) {
    const next = updateWaypointInContent(state.doc.content, list)
    if (next === null || next === state.doc.content) return false
    setDocContent(next)
    return true
  }
  try {
    const { content, stat } = await adapter.read(path)
    const next = updateWaypointInContent(content, list)
    if (next === null || next === content) return false
    await adapter.write(path, next, stat)
    updateMetadata(path, next)
    return true
  } catch (err) {
    notify(`Couldn't update waypoint: ${errMsg(err)}`)
    return false
  }
}

// Regenerate the waypoint in a folder's note and its ancestors (their maps
// include descendants) after the folder's contents change.
export async function refreshWaypointsFor(folderPath: string): Promise<void> {
  await scanWaypointFolders()
  const done = new Set<string>()
  let dir: string | null = folderPath
  while (dir !== null) {
    const note = folderNotePath(state.tree, dir)
    if (note && !done.has(note)) {
      done.add(note)
      await updateWaypoint(note)
    }
    dir = dir === '' ? null : parentPath(dir)
  }
}

// Walk the tree, read each folder note, and rebuild `waypointFolders` (the set of
// folders whose note holds a waypoint) so parent maps prune at them. Rebuilt on
// every refresh so a deleted/renamed folder note can't leave a stale entry.
async function scanWaypointFolders(): Promise<{ dir: string; note: string }[]> {
  const folders: { dir: string; note: string }[] = []
  const walk = (folder: TFolder): void => {
    for (const ch of folder.children) {
      if (ch.kind !== 'folder') continue
      const note = folderNotePath(state.tree, ch.path)
      if (note) folders.push({ dir: ch.path, note })
      walk(ch)
    }
  }
  if (state.tree) walk(state.tree)
  const found = new Set<string>()
  for (const f of folders) {
    try {
      if (adapter && hasWaypoint((await adapter.read(f.note)).content)) found.add(f.dir)
    } catch {
      // ignore unreadable folder notes
    }
  }
  waypointFolders = found
  return folders
}

// Expand every folder note that contains a waypoint marker — runs on vault open
// so seeded / hand-typed markers render without a manual command.
export async function refreshAllWaypoints(): Promise<void> {
  if (!adapter) return
  const folders = await scanWaypointFolders()
  for (const f of folders) if (waypointFolders.has(f.dir)) await updateWaypoint(f.note)
}

// Create (or open) a folder's note: Folder/Folder.md seeded with a waypoint marker.
export async function createFolderNote(folderPath: string): Promise<void> {
  if (!adapter) return
  await ownership?.whenActive()
  const existing = folderNotePath(state.tree, folderPath)
  if (existing) {
    await openFile(existing)
    return
  }
  if (!(await flushPendingSaveAsync())) return
  const name = nameOf(folderPath)
  const path = `${folderPath}/${name}.md`
  const content = `# ${name}\n\n${getWaypointFlag()}\n`
  try {
    await adapter.create(path, content)
    await refreshTree()
    updateMetadata(path, content)
    await openFile(path)
    await refreshWaypointsFor(folderPath)
  } catch (err) {
    notify(`Couldn't create folder note: ${errMsg(err)}`)
  }
}

applySettings(state.settings)

// Apply persisted sidebar widths to the layout CSS vars (JS overrides the
// theme.css fallbacks). Setters keep these in sync while dragging.
document.documentElement.style.setProperty('--sidebar-w', `${state.leftWidth}px`)
document.documentElement.style.setProperty('--right-w', `${state.rightWidth}px`)

function loadMode(): ViewMode {
  const m = localStorage.getItem(MODE_STORAGE_KEY)
  return m === 'source' || m === 'live' || m === 'read' ? m : 'live'
}

function saveMode(mode: ViewMode): void {
  try {
    localStorage.setItem(MODE_STORAGE_KEY, mode)
  } catch {
    // storage disabled — mode still applies this session
  }
}

function clampLeft(px: number): number {
  return Math.max(180, Math.min(520, Math.round(px)))
}

function clampRight(px: number): number {
  return Math.max(220, Math.min(560, Math.round(px)))
}

function loadLeftWidth(): number {
  const v = parseInt(localStorage.getItem(LEFT_WIDTH_KEY) ?? '', 10)
  return clampLeft(Number.isNaN(v) ? 280 : v)
}

function loadRightWidth(): number {
  const v = parseInt(localStorage.getItem(RIGHT_WIDTH_KEY) ?? '', 10)
  return clampRight(Number.isNaN(v) ? 320 : v)
}
