import { CANVAS_EXTENSION } from '@opal/core/modules'
import { buildResolveIndex, type ResolveIndex } from './metadata/resolve'
import type { TAbstractFile, TFile, TFolder } from './types'
import type { DiscoveryEvent } from './vault/adapter'
import {
  basenameOf,
  ensureCanvasExt,
  ensureMdExt,
  extOf,
  isIgnoredName,
  nameOf,
} from './vault/walk'

// Pure helpers over the vault tree. Shared by the store and the (virtualized)
// explorer so both agree on traversal/flattening.

export interface FlatNode {
  entry: TAbstractFile
  depth: number
  /** One-based position among siblings, excluding hidden folder notes. */
  positionInSet: number
}
export interface DiscoveryTreeState {
  tree: TFolder | null
  scanned: number
  complete: boolean
  /** Append-only path indexes used to keep progressive reduction near-linear. */
  folderIndex: Map<string, TFolder>
  seenPaths: Set<string>
}

export const EMPTY_DISCOVERY_TREE: DiscoveryTreeState = {
  tree: null,
  scanned: 0,
  complete: false,
  folderIndex: new Map(),
  seenPaths: new Set(),
}

function entryFromDiscovery(
  entry: Extract<DiscoveryEvent, { type: 'entries' }>['entries'][number],
): TAbstractFile {
  if (entry.kind === 'folder') {
    return { kind: 'folder', path: entry.path, name: entry.name, children: [] }
  }
  return {
    kind: 'file',
    path: entry.path,
    name: entry.name,
    basename: basenameOf(entry.name),
    ext: extOf(entry.name),
    stat: { size: 0, mtimeMs: 0 },
  }
}
export interface PureDiscoveryTreeState {
  tree: TFolder | null
  scanned: number
  complete: boolean
}

export const EMPTY_PURE_DISCOVERY_TREE: PureDiscoveryTreeState = {
  tree: null,
  scanned: 0,
  complete: false,
}

function appendDiscoverySnapshot(
  folder: TFolder,
  parentPath: string,
  entries: readonly TAbstractFile[],
): TFolder | null {
  if (folder.path === parentPath) {
    const existing = new Set(folder.children.map((child) => child.path))
    if (entries.some((entry) => existing.has(entry.path))) {
      throw new Error(`Discovery emitted a duplicate child for "${parentPath}".`)
    }
    return { ...folder, children: [...folder.children, ...entries] }
  }
  for (let index = 0; index < folder.children.length; index++) {
    const child = folder.children[index]
    if (child?.kind !== 'folder') continue
    const updated = appendDiscoverySnapshot(child, parentPath, entries)
    if (!updated) continue
    const children = folder.children.slice()
    children[index] = updated
    return { ...folder, children }
  }
  return null
}

/** Referentially transparent reducer for consumers that require immutable snapshots. */
export function reduceDiscoveryTreePure(
  state: PureDiscoveryTreeState,
  event: DiscoveryEvent,
): PureDiscoveryTreeState {
  if (event.type === 'root') {
    return { tree: { ...event.root, children: [] }, scanned: 0, complete: false }
  }
  if (!state.tree) throw new Error('Discovery entries arrived before the root event.')
  if (event.type === 'complete') {
    if (event.scanned !== state.scanned) {
      throw new Error('Discovery completion count does not match emitted entries.')
    }
    return { ...state, complete: true }
  }
  if (event.scanned !== state.scanned + event.entries.length) {
    throw new Error('Discovery scan count is not contiguous.')
  }
  const tree = appendDiscoverySnapshot(
    state.tree,
    event.parentPath,
    event.entries.map(entryFromDiscovery),
  )
  if (!tree) throw new Error(`Discovery emitted children before parent "${event.parentPath}".`)
  return { tree, scanned: event.scanned, complete: false }
}

/** Deterministic, IO-free progressive reducer with append-only indexed internals. */
export function reduceDiscoveryTree(
  state: DiscoveryTreeState,
  event: DiscoveryEvent,
): DiscoveryTreeState {
  if (event.type === 'root') {
    const tree = { ...event.root, children: [] }
    return {
      tree,
      scanned: 0,
      complete: false,
      folderIndex: new Map([['', tree]]),
      seenPaths: new Set(),
    }
  }
  if (!state.tree) throw new Error('Discovery entries arrived before the root event.')
  if (event.type === 'complete') {
    if (event.scanned !== state.scanned) {
      throw new Error('Discovery completion count does not match emitted entries.')
    }
    return { ...state, complete: true }
  }
  if (event.scanned !== state.scanned + event.entries.length) {
    throw new Error('Discovery scan count is not contiguous.')
  }
  const parent = state.folderIndex.get(event.parentPath)
  if (!parent) {
    throw new Error(`Discovery emitted children before parent "${event.parentPath}".`)
  }
  const entries = event.entries.map(entryFromDiscovery)
  for (const entry of entries) {
    if (state.seenPaths.has(entry.path)) {
      throw new Error(`Discovery emitted a duplicate child for "${event.parentPath}".`)
    }
    state.seenPaths.add(entry.path)
    if (entry.kind === 'folder') state.folderIndex.set(entry.path, entry)
  }

  // Clone the changed folder and each ancestor up to the root. Besides making
  // the returned snapshot immutable, this gives Solid store consumers a changed
  // reference at every level of the published branch.
  let branch = { ...parent, children: [...parent.children, ...entries] }
  let branchPath = event.parentPath
  state.folderIndex.set(branchPath, branch)
  while (branchPath !== '') {
    const separator = branchPath.lastIndexOf('/')
    const ancestorPath = separator < 0 ? '' : branchPath.slice(0, separator)
    const ancestor = state.folderIndex.get(ancestorPath)
    if (!ancestor) {
      throw new Error(`Discovery lost ancestor "${ancestorPath}" for "${event.parentPath}".`)
    }
    branch = {
      ...ancestor,
      children: ancestor.children.map((entry) => (entry.path === branchPath ? branch : entry)),
    }
    state.folderIndex.set(ancestorPath, branch)
    branchPath = ancestorPath
  }
  return {
    tree: branch,
    scanned: event.scanned,
    complete: false,
    folderIndex: state.folderIndex,
    seenPaths: state.seenPaths,
  }
}

export async function treeFromDiscovery(events: AsyncIterable<DiscoveryEvent>): Promise<TFolder> {
  let state = EMPTY_DISCOVERY_TREE
  for await (const event of events) state = reduceDiscoveryTree(state, event)
  if (!state.tree || !state.complete) throw new Error('Discovery ended without completion.')
  return state.tree
}

// Tree snapshots share unchanged entries, so reusing one row object per entry
// (and depth/position) lets the explorer's keyed rows skip re-rendering unchanged rows
// each time discovery or a file operation publishes a new snapshot.
const flatNodes = new WeakMap<TAbstractFile, FlatNode>()

// Depth-first list of currently-visible rows for the virtualizer: a folder's
// children are included only when it is expanded.
// Keep set sizes per snapshot, not per cached node: appending a sibling must
// neither invalidate the other rows nor mutate previous discovery snapshots.
export function flattenTree(
  root: TFolder | null,
  expanded: Record<string, boolean>,
  siblingCounts?: Map<string, number>,
): FlatNode[] {
  const out: FlatNode[] = []
  if (root) pushChildren(root, 0, expanded, out, siblingCounts)
  return out
}

function pushChildren(
  folder: TFolder,
  depth: number,
  expanded: Record<string, boolean>,
  out: FlatNode[],
  siblingCounts?: Map<string, number>,
): void {
  // A named folder's own folder note (Folder/Folder.md or Folder/index.md) is
  // hidden from the tree — it's opened by clicking the folder row instead.
  const own = folder.path
    ? [`${folder.path}/${nameOf(folder.path)}.md`, `${folder.path}/index.md`]
    : []
  let positionInSet = 0
  for (const entry of folder.children) {
    if (entry.kind === 'file' && own.includes(entry.path)) continue
    positionInSet++
    let node = flatNodes.get(entry)
    if (node?.depth !== depth || node.positionInSet !== positionInSet) {
      node = { entry, depth, positionInSet }
      flatNodes.set(entry, node)
    }
    out.push(node)
    if (entry.kind === 'folder' && expanded[entry.path]) {
      pushChildren(entry, depth + 1, expanded, out, siblingCounts)
    }
  }
  siblingCounts?.set(folder.path, positionInSet)
}

export function findEntry(root: TFolder | null, path: string): TAbstractFile | null {
  if (!root) return null
  if (path === root.path) return root
  const stack: TAbstractFile[] = [...root.children]
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) break
    if (entry.path === path) return entry
    if (entry.kind === 'folder') stack.push(...entry.children)
  }
  return null
}

export function findFolder(root: TFolder | null, path: string): TFolder | null {
  if (root && path === '') return root
  const entry = findEntry(root, path)
  return entry && entry.kind === 'folder' ? entry : null
}

// First markdown file, preferring shallow files (a root note before descending).
export function firstMarkdown(folder: TFolder | null): TFile | null {
  if (!folder) return null
  for (const child of folder.children) {
    if (child.kind === 'file' && child.ext === 'md') return child
  }
  for (const child of folder.children) {
    if (child.kind === 'folder') {
      const found = firstMarkdown(child)
      if (found) return found
    }
  }
  return null
}

// Flat list of every file, optionally filtered by extension.
export function collectFiles(root: TFolder | null, ext?: string | readonly string[]): TFile[] {
  const out: TFile[] = []
  if (!root) return out
  const stack: TAbstractFile[] = [...root.children]
  while (stack.length > 0) {
    const entry = stack.pop()
    if (!entry) break
    if (entry.kind === 'folder') stack.push(...entry.children)
    else if (!ext || (typeof ext === 'string' ? entry.ext === ext : ext.includes(entry.ext))) {
      out.push(entry)
    }
  }
  return out
}

// Tree snapshots are immutable, so per-tree derived lists can be cached by
// root identity: overlays and completions reopening on the same tree reuse them.
const markdownFilesCache = new WeakMap<TFolder, readonly TFile[]>()
const openableFilesCache = new WeakMap<TFolder, readonly TFile[]>()
const foldersCache = new WeakMap<TFolder, readonly string[]>()
const EMPTY_FILES: readonly TFile[] = []
const EMPTY_FOLDERS: readonly string[] = []

// Cached collectFiles(tree, 'md'). Callers must not mutate the result.
export function markdownFilesForTree(tree: TFolder | null): readonly TFile[] {
  if (!tree) return EMPTY_FILES
  let files = markdownFilesCache.get(tree)
  if (!files) {
    files = collectFiles(tree, 'md')
    markdownFilesCache.set(tree, files)
  }
  return files
}

// The switcher can open canvases; note completions stay Markdown-only.
export function openableFilesForTree(tree: TFolder | null): readonly TFile[] {
  if (!tree) return EMPTY_FILES
  let files = openableFilesCache.get(tree)
  if (!files) {
    files = collectFiles(tree, ['md', CANVAS_EXTENSION])
    openableFilesCache.set(tree, files)
  }
  return files
}

// Same ordering as `a.localeCompare(b)` (default locale and options), without
// resolving a collator on every comparison.
const compareDefaultLocale = new Intl.Collator().compare

// Every folder path in the tree, excluding the implicit root "", sorted for a
// stable destination picker.
export function collectFolders(root: TFolder | null): string[] {
  const out: string[] = []
  if (!root) return out
  const stack: TFolder[] = []
  for (const c of root.children) if (c.kind === 'folder') stack.push(c)
  while (stack.length > 0) {
    const folder = stack.pop()
    if (!folder) break
    out.push(folder.path)
    for (const c of folder.children) if (c.kind === 'folder') stack.push(c)
  }
  return out.sort(compareDefaultLocale)
}

// Cached collectFolders(tree). Callers must not mutate the result.
export function foldersForTree(tree: TFolder | null): readonly string[] {
  if (!tree) return EMPTY_FOLDERS
  let folders = foldersCache.get(tree)
  if (!folders) {
    folders = collectFolders(tree)
    foldersCache.set(tree, folders)
  }
  return folders
}

// Unique child name within `folder`: base + optional ext (no dot), suffixing
// " 1", " 2", ... until it no longer collides (case-insensitive).
export function uniqueChildName(folder: TFolder | null, base: string, ext: string): string {
  const taken = new Set((folder?.children ?? []).map((c) => c.name.toLowerCase()))
  const suffix = ext ? `.${ext}` : ''
  let candidate = `${base}${suffix}`
  let n = 1
  while (taken.has(candidate.toLowerCase())) candidate = `${base} ${n++}${suffix}`
  return candidate
}

// Case-insensitive: is `name` already a child (file or folder) of `folder`?
export function childNameTaken(folder: TFolder | null, name: string): boolean {
  const lower = name.toLowerCase()
  return (folder?.children ?? []).some((c) => c.name.toLowerCase() === lower)
}

export type CreatorKind = 'note' | 'canvas' | 'folder'

export function entryName(kind: CreatorKind, name: string): string {
  if (kind === 'note') return ensureMdExt(name)
  if (kind === 'canvas') return ensureCanvasExt(name)
  return name
}

// Validate a proposed new child for `folder` (the resolved destination — null
// means it no longer exists). Returns null when legal, else a short,
// inline-displayable reason.
export function entryNameError(
  folder: TFolder | null,
  kind: CreatorKind,
  name: string,
): string | null {
  if (!folder) return 'That folder no longer exists'
  const trimmed = name.trim()
  if (!trimmed) return 'Enter a name'
  if (/[\\/]/.test(trimmed)) return 'Name can’t contain slashes'
  const final = entryName(kind, trimmed)
  if (isIgnoredName(final)) return 'That name would be hidden'
  if (childNameTaken(folder, final)) return `“${final}” already exists`
  return null
}

let _riTree: TFolder | null = null
let _riIndex: ResolveIndex | null = null

// Cached resolve index for the current vault tree. Rebuilt only when the tree
// object identity changes. Reading view + live-preview widgets share this so a
// render / widget creation is O(1), not O(vault). Worker-safe: pure, no store/DOM.
export function resolveIndexForTree(tree: TFolder | null): ResolveIndex {
  if (tree !== _riTree || !_riIndex) {
    _riTree = tree
    _riIndex = buildResolveIndex(collectFiles(tree).map((f) => f.path))
  }
  return _riIndex
}

// A folder note is Folder/Folder.md or Folder/index.md. Returns its path or null.
export function folderNotePath(root: TFolder | null, folderPath: string): string | null {
  const folder = findFolder(root, folderPath)
  if (!folder) return null
  const name = nameOf(folderPath)
  const candidates = folderPath
    ? [`${folderPath}/${name}.md`, `${folderPath}/index.md`]
    : ['index.md']
  for (const c of candidates) {
    if (folder.children.some((ch) => ch.kind === 'file' && ch.path === c)) return c
  }
  return null
}
