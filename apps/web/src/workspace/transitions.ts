import {
  cloneSessionPreferences,
  type CrashDraft,
  DEFAULT_TAB_VIEW_STATE,
  type DocumentSession,
  MAX_PANE_SPLIT_RATIO,
  MIN_PANE_SPLIT_RATIO,
  type PaneGroup,
  type PaneLayoutNode,
  type PaneLayoutSplit,
  type TabViewState,
  type VaultSessionEnvelope,
  type WorkspaceTab,
} from './types'

export type TabCloseBehavior = 'right' | 'left' | 'recent'
export type TabCycleDirection = 'next' | 'previous'

export interface OpenWorkspaceTabOptions {
  id: string
  path: string
  activatedAt: number
  pinned?: boolean
  preview?: boolean
  reusePreview?: boolean
  view?: TabViewState
  document?: DocumentSession
}

export interface TabLimitOptions {
  enabled: boolean
  limit: number
}

export interface SplitPaneOptions {
  splitId: string
  newGroupId: string
  orientation: 'horizontal' | 'vertical'
  ratio: number
  tabIds: string[]
}

export function setActiveGroup(
  envelope: VaultSessionEnvelope,
  groupId: string,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  requireGroup(next, groupId)
  next.workspace.activeGroupId = groupId
  return next
}

export function splitPane(
  envelope: VaultSessionEnvelope,
  groupId: string,
  options: SplitPaneOptions,
): VaultSessionEnvelope {
  if (
    !options.splitId ||
    !options.newGroupId ||
    options.tabIds.some((tabId) => !tabId) ||
    (options.orientation !== 'horizontal' && options.orientation !== 'vertical')
  ) {
    throw new WorkspaceTransitionError('Split pane IDs and orientation must be valid.')
  }
  assertSplitRatio(options.ratio)
  const next = cloneEnvelope(envelope)
  const source = requireGroup(next, groupId)
  if (next.workspace.groups.some((group) => group.id === options.newGroupId)) {
    throw new WorkspaceTransitionError(`Duplicate pane group ID: ${options.newGroupId}`)
  }
  if (findLayoutSplit(next.workspace.layout, options.splitId)) {
    throw new WorkspaceTransitionError(`Duplicate pane split ID: ${options.splitId}`)
  }
  if (
    options.tabIds.length !== source.tabs.length ||
    new Set(options.tabIds).size !== options.tabIds.length
  ) {
    throw new WorkspaceTransitionError('Split pane requires one unique new tab ID per source tab.')
  }
  for (const tabId of options.tabIds) {
    if (findTab(next, tabId)) throw new WorkspaceTransitionError(`Duplicate tab ID: ${tabId}`)
  }

  const clonedTabs = source.tabs.map((tab, index) => ({
    ...tab,
    id: options.tabIds[index],
    view: cloneView(tab.view),
  }))
  const activeIndex = source.tabs.findIndex((tab) => tab.id === source.activeTabId)
  const newGroup: PaneGroup = {
    id: options.newGroupId,
    tabs: clonedTabs,
    activeTabId: activeIndex < 0 ? null : clonedTabs[activeIndex].id,
  }
  const replacement: PaneLayoutSplit = {
    kind: 'split',
    id: options.splitId,
    orientation: options.orientation,
    ratio: options.ratio,
    first: { kind: 'pane', groupId },
    second: { kind: 'pane', groupId: options.newGroupId },
  }
  const replaced = replaceLayoutPane(next.workspace.layout, groupId, replacement)
  if (!replaced.replaced)
    throw new WorkspaceTransitionError(`Pane group is missing from layout: ${groupId}`)
  next.workspace.layout = replaced.node
  next.workspace.groups.push(newGroup)
  next.workspace.activeGroupId = options.newGroupId
  return next
}

export function closePane(envelope: VaultSessionEnvelope, groupId: string): VaultSessionEnvelope {
  if (envelope.workspace.groups.length === 1) {
    throw new WorkspaceTransitionError('Cannot close the last pane group.')
  }
  const next = cloneEnvelope(envelope)
  requireGroup(next, groupId)
  if (!layoutContainsGroup(next.workspace.layout, groupId)) {
    throw new WorkspaceTransitionError(`Pane group is missing from layout: ${groupId}`)
  }
  const layout = removeLayoutPane(next.workspace.layout, groupId)
  if (!layout) throw new WorkspaceTransitionError('Cannot close the last pane group.')
  next.workspace.layout = layout
  next.workspace.groups = next.workspace.groups.filter((group) => group.id !== groupId)
  if (next.workspace.activeGroupId === groupId) {
    next.workspace.activeGroupId = firstLayoutGroupId(layout)
  }

  pruneUnreferencedCleanDocuments(next)
  return next
}

export function resizeSplit(
  envelope: VaultSessionEnvelope,
  splitId: string,
  ratio: number,
): VaultSessionEnvelope {
  assertSplitRatio(ratio)
  const next = cloneEnvelope(envelope)
  const split = findLayoutSplit(next.workspace.layout, splitId)
  if (!split) throw new WorkspaceTransitionError(`Unknown pane split ID: ${splitId}`)
  split.ratio = ratio
  return next
}

export function openTab(
  envelope: VaultSessionEnvelope,
  groupId: string,
  options: OpenWorkspaceTabOptions,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const group = requireGroup(next, groupId)
  const existing = group.tabs.find((tab) => tab.path === options.path)
  if (existing) {
    existing.lastActiveAt = options.activatedAt
    if (options.pinned || options.preview === false) {
      existing.pinned = options.pinned ?? existing.pinned
      existing.preview = false
    }
    group.activeTabId = existing.id
    ensureDocument(next, options)
    return next
  }

  const reused = options.reusePreview
    ? group.tabs.find((tab) => tab.preview && !tab.pinned)
    : undefined
  let reusedPreview = false
  if (reused) {
    reused.path = options.path
    reused.pinned = options.pinned ?? false
    reused.preview = (options.preview ?? true) && !reused.pinned
    reused.lastActiveAt = options.activatedAt
    reused.view = cloneView(options.view ?? DEFAULT_TAB_VIEW_STATE)
    group.activeTabId = reused.id
    reusedPreview = true
  } else {
    if (findTab(next, options.id))
      throw new WorkspaceTransitionError(`Duplicate tab ID: ${options.id}`)
    const pinned = options.pinned ?? false
    group.tabs.push({
      id: options.id,
      path: options.path,
      pinned,
      preview: (options.preview ?? false) && !pinned,
      lastActiveAt: options.activatedAt,
      view: cloneView(options.view ?? DEFAULT_TAB_VIEW_STATE),
    })
    group.activeTabId = options.id
  }

  ensureDocument(next, options)
  // Replacing a preview tab's path can strand the old clean document.
  if (reusedPreview) pruneUnreferencedCleanDocuments(next)
  return next
}

export function activateTab(
  envelope: VaultSessionEnvelope,
  groupId: string,
  tabId: string,
  activatedAt: number,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const group = requireGroup(next, groupId)
  const tab = requireTab(group, tabId)
  tab.lastActiveAt = activatedAt
  group.activeTabId = tab.id
  return next
}

export function updateTabView(
  envelope: VaultSessionEnvelope,
  groupId: string,
  tabId: string,
  view: TabViewState,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  requireTab(requireGroup(next, groupId), tabId).view = cloneView(view)
  return next
}

export function closeTab(
  envelope: VaultSessionEnvelope,
  groupId: string,
  tabId: string,
  behavior: TabCloseBehavior,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const group = requireGroup(next, groupId)
  const index = group.tabs.findIndex((tab) => tab.id === tabId)
  if (index < 0) return next

  const wasActive = group.activeTabId === tabId
  const original = group.tabs
  group.tabs = original.filter((tab) => tab.id !== tabId)
  if (wasActive) group.activeTabId = selectAfterRemoval(original, index, new Set([tabId]), behavior)
  pruneUnreferencedCleanDocuments(next)
  return next
}

export function pinTab(
  envelope: VaultSessionEnvelope,
  groupId: string,
  tabId: string,
  pinned = true,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const tab = requireTab(requireGroup(next, groupId), tabId)
  tab.pinned = pinned
  if (pinned) tab.preview = false
  return next
}

export function moveTab(
  envelope: VaultSessionEnvelope,
  fromGroupId: string,
  tabId: string,
  toGroupId: string,
  toIndex: number,
  closeBehavior: TabCloseBehavior = 'right',
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const from = requireGroup(next, fromGroupId)
  const to = requireGroup(next, toGroupId)
  const fromIndex = from.tabs.findIndex((tab) => tab.id === tabId)
  if (fromIndex < 0) throw new WorkspaceTransitionError(`Unknown tab ID: ${tabId}`)

  if (from === to) {
    const [tab] = from.tabs.splice(fromIndex, 1)
    from.tabs.splice(clampIndex(toIndex, from.tabs.length), 0, tab)
    return next
  }
  if (to.tabs.some((candidate) => candidate.path === from.tabs[fromIndex].path)) {
    throw new WorkspaceTransitionError(`Pane group ${toGroupId} already contains this path.`)
  }

  const original = [...from.tabs]
  const [tab] = from.tabs.splice(fromIndex, 1)
  if (from.activeTabId === tabId) {
    from.activeTabId = selectAfterRemoval(original, fromIndex, new Set([tabId]), closeBehavior)
  }
  to.tabs.splice(clampIndex(toIndex, to.tabs.length), 0, tab)
  to.activeTabId = tab.id
  return next
}

export function renamePath(
  envelope: VaultSessionEnvelope,
  from: string,
  to: string,
): VaultSessionEnvelope {
  if (from === to) return cloneEnvelope(envelope)
  const next = cloneEnvelope(envelope)
  for (const group of next.workspace.groups) {
    for (const tab of group.tabs) tab.path = renamedPath(tab.path, from, to)
  }
  next.workspace.documents = renamePathRecord(
    next.workspace.documents,
    from,
    to,
    (document, path) => cloneDocument(document, path),
  )
  next.drafts = renamePathRecord(next.drafts, from, to, (draft, path) => cloneDraft(draft, path))
  return next
}

export function deletePath(
  envelope: VaultSessionEnvelope,
  path: string,
  behavior: TabCloseBehavior,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  for (const group of next.workspace.groups) {
    const original = group.tabs
    const removedIds = new Set(
      original.filter((tab) => pathMatches(tab.path, path)).map((tab) => tab.id),
    )
    if (removedIds.size === 0) continue
    const activeIndex = original.findIndex((tab) => tab.id === group.activeTabId)
    group.tabs = original.filter((tab) => !removedIds.has(tab.id))
    if (group.activeTabId !== null && removedIds.has(group.activeTabId)) {
      group.activeTabId = selectAfterRemoval(
        original,
        Math.max(0, activeIndex),
        removedIds,
        behavior,
      )
    }
  }
  next.workspace.documents = omitPathRecord(next.workspace.documents, path)
  next.drafts = omitPathRecord(next.drafts, path)
  return next
}

export function limitTabs(
  envelope: VaultSessionEnvelope,
  groupId: string,
  options: TabLimitOptions,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  if (!options.enabled) return next
  const group = requireGroup(next, groupId)
  const limit = Number.isFinite(options.limit) ? Math.max(1, Math.floor(options.limit)) : 1
  if (group.tabs.length <= limit) return next

  const candidates = group.tabs
    .filter((tab) => {
      const document = Object.hasOwn(next.workspace.documents, tab.path)
        ? next.workspace.documents[tab.path]
        : undefined
      return (
        tab.id !== group.activeTabId &&
        !tab.pinned &&
        (!document || document.revision === document.savedRevision)
      )
    })
    .sort((left, right) => {
      const recency = left.lastActiveAt - right.lastActiveAt
      if (recency !== 0) return recency
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0
    })
  const removed = new Set<string>()
  for (const tab of candidates) {
    if (group.tabs.length - removed.size <= limit) break
    removed.add(tab.id)
  }
  group.tabs = group.tabs.filter((tab) => !removed.has(tab.id))
  pruneUnreferencedCleanDocuments(next)
  return next
}

export function cycleTab(
  envelope: VaultSessionEnvelope,
  groupId: string,
  direction: TabCycleDirection,
  activatedAt?: number,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const group = requireGroup(next, groupId)
  if (group.tabs.length === 0) return next
  const activeIndex = group.tabs.findIndex((tab) => tab.id === group.activeTabId)
  const offset = direction === 'next' ? 1 : -1
  const nextIndex = (Math.max(0, activeIndex) + offset + group.tabs.length) % group.tabs.length
  const tab = group.tabs[nextIndex]
  group.activeTabId = tab.id
  if (activatedAt !== undefined) tab.lastActiveAt = activatedAt
  return next
}

export function upsertDraft(
  envelope: VaultSessionEnvelope,
  draft: CrashDraft,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const document = Object.hasOwn(next.workspace.documents, draft.path)
    ? next.workspace.documents[draft.path]
    : undefined
  if (document && draft.revision <= document.savedRevision) return next
  const current = Object.hasOwn(next.drafts, draft.path) ? next.drafts[draft.path] : undefined
  if (
    current &&
    (current.revision > draft.revision ||
      (current.revision === draft.revision && current.updatedAt > draft.updatedAt))
  ) {
    return next
  }
  definePathRecordValue(next.drafts, draft.path, cloneDraft(draft))
  return next
}

/** Remove only the draft revision known to have been durably saved. */
export function removeDraft(
  envelope: VaultSessionEnvelope,
  path: string,
  savedRevision: number,
): VaultSessionEnvelope {
  const next = cloneEnvelope(envelope)
  const current = Object.hasOwn(next.drafts, path) ? next.drafts[path] : undefined
  if (current && current.revision <= savedRevision) delete next.drafts[path]
  return next
}

export class WorkspaceTransitionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WorkspaceTransitionError'
  }
}

function ensureDocument(next: VaultSessionEnvelope, options: OpenWorkspaceTabOptions): void {
  if (options.document && options.document.path !== options.path) {
    throw new WorkspaceTransitionError('Document session path must match the opened tab path.')
  }
  if (!Object.hasOwn(next.workspace.documents, options.path)) {
    definePathRecordValue(
      next.workspace.documents,
      options.path,
      options.document
        ? cloneDocument(options.document)
        : {
            path: options.path,
            content: '',
            revision: 0,
            savedRevision: 0,
            baseStat: null,
            conflict: null,
          },
    )
  }
}

function requireGroup(envelope: VaultSessionEnvelope, groupId: string): PaneGroup {
  const group = envelope.workspace.groups.find((candidate) => candidate.id === groupId)
  if (!group) throw new WorkspaceTransitionError(`Unknown pane group ID: ${groupId}`)
  return group
}

function requireTab(group: PaneGroup, tabId: string): WorkspaceTab {
  const tab = group.tabs.find((candidate) => candidate.id === tabId)
  if (!tab) throw new WorkspaceTransitionError(`Unknown tab ID: ${tabId}`)
  return tab
}

function findTab(envelope: VaultSessionEnvelope, tabId: string): WorkspaceTab | undefined {
  for (const group of envelope.workspace.groups) {
    const tab = group.tabs.find((candidate) => candidate.id === tabId)
    if (tab) return tab
  }
  return undefined
}

function selectAfterRemoval(
  tabs: readonly WorkspaceTab[],
  removedIndex: number,
  removedIds: ReadonlySet<string>,
  behavior: TabCloseBehavior,
): string | null {
  const remaining = tabs.filter((tab) => !removedIds.has(tab.id))
  if (remaining.length === 0) return null
  if (behavior === 'recent') {
    return remaining.reduce((best, tab) =>
      tab.lastActiveAt > best.lastActiveAt ||
      (tab.lastActiveAt === best.lastActiveAt && tab.id < best.id)
        ? tab
        : best,
    ).id
  }
  if (behavior === 'left') {
    for (let index = removedIndex - 1; index >= 0; index--) {
      if (!removedIds.has(tabs[index].id)) return tabs[index].id
    }
    for (let index = removedIndex + 1; index < tabs.length; index++) {
      if (!removedIds.has(tabs[index].id)) return tabs[index].id
    }
    return null
  }
  for (let index = removedIndex + 1; index < tabs.length; index++) {
    if (!removedIds.has(tabs[index].id)) return tabs[index].id
  }
  for (let index = removedIndex - 1; index >= 0; index--) {
    if (!removedIds.has(tabs[index].id)) return tabs[index].id
  }
  return null
}

function renamedPath(path: string, from: string, to: string): string {
  if (path === from) return to
  return path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : path
}

function pathMatches(path: string, target: string): boolean {
  return path === target || path.startsWith(`${target}/`)
}

function renamePathRecord<T>(
  record: Record<string, T>,
  from: string,
  to: string,
  withPath: (value: T, path: string) => T,
): Record<string, T> {
  const renamed: Record<string, T> = {}
  for (const [path, value] of Object.entries(record)) {
    const nextPath = renamedPath(path, from, to)
    if (Object.hasOwn(renamed, nextPath)) {
      throw new WorkspaceTransitionError(`Renaming ${from} to ${to} would collide at ${nextPath}.`)
    }
    definePathRecordValue(renamed, nextPath, withPath(value, nextPath))
  }
  return renamed
}

function omitPathRecord<T>(record: Record<string, T>, path: string): Record<string, T> {
  return Object.fromEntries(
    Object.entries(record).filter(([candidate]) => !pathMatches(candidate, path)),
  )
}

function clampIndex(index: number, length: number): number {
  if (!Number.isFinite(index)) return length
  return Math.max(0, Math.min(length, Math.floor(index)))
}

function assertSplitRatio(ratio: number): void {
  if (!Number.isFinite(ratio) || ratio < MIN_PANE_SPLIT_RATIO || ratio > MAX_PANE_SPLIT_RATIO) {
    throw new WorkspaceTransitionError('Pane split ratio is outside the supported bounds.')
  }
}

function layoutContainsGroup(node: PaneLayoutNode, groupId: string): boolean {
  if (node.kind === 'pane') return node.groupId === groupId
  return layoutContainsGroup(node.first, groupId) || layoutContainsGroup(node.second, groupId)
}

function replaceLayoutPane(
  node: PaneLayoutNode,
  groupId: string,
  replacement: PaneLayoutNode,
): { node: PaneLayoutNode; replaced: boolean } {
  if (node.kind === 'pane') {
    return node.groupId === groupId
      ? { node: replacement, replaced: true }
      : { node, replaced: false }
  }
  const first = replaceLayoutPane(node.first, groupId, replacement)
  if (first.replaced) return { node: { ...node, first: first.node }, replaced: true }
  const second = replaceLayoutPane(node.second, groupId, replacement)
  return second.replaced
    ? { node: { ...node, second: second.node }, replaced: true }
    : { node, replaced: false }
}

function removeLayoutPane(node: PaneLayoutNode, groupId: string): PaneLayoutNode | null {
  if (node.kind === 'pane') return node.groupId === groupId ? null : node
  const first = removeLayoutPane(node.first, groupId)
  const second = removeLayoutPane(node.second, groupId)
  if (!first) return second
  if (!second) return first
  return { ...node, first, second }
}

function firstLayoutGroupId(node: PaneLayoutNode): string {
  return node.kind === 'pane' ? node.groupId : firstLayoutGroupId(node.first)
}

function findLayoutSplit(node: PaneLayoutNode, splitId: string): PaneLayoutSplit | undefined {
  if (node.kind === 'pane') return undefined
  if (node.id === splitId) return node
  return findLayoutSplit(node.first, splitId) ?? findLayoutSplit(node.second, splitId)
}

function cloneLayout(node: PaneLayoutNode): PaneLayoutNode {
  if (node.kind === 'pane') return { ...node }
  return { ...node, first: cloneLayout(node.first), second: cloneLayout(node.second) }
}

function cloneEnvelope(envelope: VaultSessionEnvelope): VaultSessionEnvelope {
  return {
    ...envelope,
    workspace: {
      activeGroupId: envelope.workspace.activeGroupId,
      groups: envelope.workspace.groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((tab) => ({ ...tab, view: cloneView(tab.view) })),
      })),
      documents: Object.fromEntries(
        Object.entries(envelope.workspace.documents).map(([path, document]) => [
          path,
          cloneDocument(document),
        ]),
      ),
      layout: cloneLayout(envelope.workspace.layout),
    },
    drafts: Object.fromEntries(
      Object.entries(envelope.drafts).map(([path, draft]) => [path, cloneDraft(draft)]),
    ),
    preferences: cloneSessionPreferences(envelope.preferences),
  }
}

function cloneDocument(document: DocumentSession, path = document.path): DocumentSession {
  return {
    ...document,
    path,
    baseStat: document.baseStat ? { ...document.baseStat } : null,
    conflict: document.conflict
      ? {
          ...document.conflict,
          diskStat: document.conflict.diskStat ? { ...document.conflict.diskStat } : null,
        }
      : null,
  }
}

function cloneDraft(draft: CrashDraft, path = draft.path): CrashDraft {
  return {
    ...draft,
    path,
    baseStat: draft.baseStat ? { ...draft.baseStat } : null,
  }
}

function definePathRecordValue<T>(record: Record<string, T>, path: string, value: T): void {
  Object.defineProperty(record, path, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function pruneUnreferencedCleanDocuments(envelope: VaultSessionEnvelope): void {
  const referencedPaths = new Set(
    envelope.workspace.groups.flatMap((group) => group.tabs.map((tab) => tab.path)),
  )
  for (const [path, document] of Object.entries(envelope.workspace.documents)) {
    if (
      !referencedPaths.has(path) &&
      document.revision === document.savedRevision &&
      document.conflict === null
    ) {
      delete envelope.workspace.documents[path]
    }
  }
}

function cloneView(view: TabViewState): TabViewState {
  return { scrollTop: view.scrollTop, selection: { ...view.selection } }
}
