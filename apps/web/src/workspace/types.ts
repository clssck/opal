import { type PlannerSettings, readPlannerSettings } from '@opal/core/planner/model'
import { readTemplateSettings, type TemplateSettings } from '@opal/core/templates'
import * as v from 'valibot'
import type { FileStat } from '../types'

export const VAULT_SESSION_VERSION = 3 as const
export const MAIN_PANE_GROUP_ID = 'main'
export const MIN_PANE_SPLIT_RATIO = 0.1
export const MAX_PANE_SPLIT_RATIO = 0.9

export interface EditorSelectionState {
  anchor: number
  head: number
}

export interface TabViewState {
  scrollTop: number
  selection: EditorSelectionState
}

export interface WorkspaceTab {
  id: string
  path: string
  pinned: boolean
  preview: boolean
  lastActiveAt: number
  view: TabViewState
}

export interface PaneGroup {
  id: string
  tabs: WorkspaceTab[]
  activeTabId: string | null
}

export interface DocumentConflict {
  kind: 'external-change' | 'recovered-draft'
  diskContent: string
  diskStat: FileStat | null
}

/** A path has exactly one live document session, even when several panes show it. */
export interface DocumentSession {
  path: string
  content: string
  revision: number
  savedRevision: number
  baseStat: FileStat | null
  conflict: DocumentConflict | null
}

export interface PaneLayoutLeaf {
  kind: 'pane'
  groupId: string
}

export interface PaneLayoutSplit {
  kind: 'split'
  id: string
  orientation: 'horizontal' | 'vertical'
  ratio: number
  first: PaneLayoutNode
  second: PaneLayoutNode
}

export type PaneLayoutNode = PaneLayoutLeaf | PaneLayoutSplit

export interface WorkspaceState {
  groups: PaneGroup[]
  documents: Record<string, DocumentSession>
  activeGroupId: string
  layout: PaneLayoutNode
}

export interface CrashDraft {
  path: string
  content: string
  revision: number
  updatedAt: number
  baseStat: FileStat | null
}
export type WorkspaceViewMode = 'source' | 'live' | 'read'

export interface VaultSessionPreferences {
  planner?: PlannerSettings
  templates?: TemplateSettings
  expandedFolders: string[]
  sidebar: {
    leftOpen: boolean
    rightOpen: boolean
    /** Older sessions wrote rightOpen=true even when the sidebar was never toggled. */
    rightOpenExplicit?: true
    leftWidth: number
    rightWidth: number
  }
  viewMode: WorkspaceViewMode
}

export interface VaultSessionEnvelope {
  version: typeof VAULT_SESSION_VERSION
  vaultId: string
  workspace: WorkspaceState
  drafts: Record<string, CrashDraft>
  preferences: VaultSessionPreferences
}

export interface LegacyVaultSessionEnvelopeV2 {
  version: 2
  vaultId: string
  workspace: WorkspaceState
  drafts: Record<string, CrashDraft>
}

export interface VaultSessionEnvelopeV1 {
  version: 1
  vaultId: string
  workspace: {
    groups: PaneGroup[]
    documents: Record<string, DocumentSession>
  }
  drafts: Record<string, CrashDraft>
}

export interface LegacyVaultSessionV0 {
  version: 0
  vaultId: string
  tabs: Array<{
    path: string
    preview?: boolean
    pinned?: boolean
    lastActiveAt?: number
    view?: TabViewState
  }>
  activePath: string | null
  documents?: Record<string, DocumentSession>
  drafts?: Record<string, CrashDraft>
}

const NonNegativeIntegerSchema = v.pipe(v.number(), v.finite(), v.integer(), v.minValue(0))
const NonNegativeNumberSchema = v.pipe(v.number(), v.finite(), v.minValue(0))
const NonEmptyStringSchema = v.pipe(v.string(), v.minLength(1))

const EditorSelectionStateSchema = v.object({
  anchor: NonNegativeIntegerSchema,
  head: NonNegativeIntegerSchema,
})

const TabViewStateSchema = v.object({
  scrollTop: NonNegativeNumberSchema,
  selection: EditorSelectionStateSchema,
})

const WorkspaceTabSchema = v.object({
  id: NonEmptyStringSchema,
  path: NonEmptyStringSchema,
  pinned: v.boolean(),
  preview: v.boolean(),
  lastActiveAt: NonNegativeNumberSchema,
  view: TabViewStateSchema,
})

const PaneGroupSchema = v.object({
  id: NonEmptyStringSchema,
  tabs: v.array(WorkspaceTabSchema),
  activeTabId: v.nullable(NonEmptyStringSchema),
})

const PaneLayoutLeafSchema = v.object({
  kind: v.literal('pane'),
  groupId: NonEmptyStringSchema,
})

const PaneLayoutNodeSchema: v.GenericSchema<PaneLayoutNode> = v.lazy(() =>
  v.variant('kind', [
    PaneLayoutLeafSchema,
    v.object({
      kind: v.literal('split'),
      id: NonEmptyStringSchema,
      orientation: v.picklist(['horizontal', 'vertical']),
      ratio: v.pipe(
        v.number(),
        v.finite(),
        v.minValue(MIN_PANE_SPLIT_RATIO),
        v.maxValue(MAX_PANE_SPLIT_RATIO),
      ),
      first: PaneLayoutNodeSchema,
      second: PaneLayoutNodeSchema,
    }),
  ]),
)

const FileStatSchema = v.object({
  size: NonNegativeNumberSchema,
  mtimeMs: NonNegativeNumberSchema,
  textDigest: v.optional(NonEmptyStringSchema),
})

const DocumentConflictSchema = v.object({
  kind: v.picklist(['external-change', 'recovered-draft']),
  diskContent: v.string(),
  diskStat: v.nullable(FileStatSchema),
})

const DocumentSessionSchema = v.object({
  path: NonEmptyStringSchema,
  content: v.string(),
  revision: NonNegativeIntegerSchema,
  savedRevision: NonNegativeIntegerSchema,
  baseStat: v.optional(v.nullable(FileStatSchema), null),
  conflict: v.optional(v.nullable(DocumentConflictSchema), null),
})

const CrashDraftSchema = v.object({
  path: NonEmptyStringSchema,
  content: v.string(),
  revision: NonNegativeIntegerSchema,
  updatedAt: NonNegativeNumberSchema,
  baseStat: v.optional(v.nullable(FileStatSchema), null),
})

const WorkspaceStateSchema = v.object({
  groups: v.array(PaneGroupSchema),
  documents: v.unknown(),
  activeGroupId: NonEmptyStringSchema,
  layout: PaneLayoutNodeSchema,
})
const VaultSessionPreferencesSchema = v.object({
  planner: v.optional(v.pipe(v.unknown(), v.transform(readPlannerSettings))),
  templates: v.optional(v.pipe(v.unknown(), v.transform(readTemplateSettings))),
  expandedFolders: v.array(NonEmptyStringSchema),
  sidebar: v.object({
    leftOpen: v.boolean(),
    rightOpen: v.boolean(),
    rightOpenExplicit: v.optional(v.literal(true)),
    leftWidth: v.pipe(v.number(), v.finite(), v.minValue(180), v.maxValue(520)),
    rightWidth: v.pipe(v.number(), v.finite(), v.minValue(220), v.maxValue(560)),
  }),
  viewMode: v.picklist(['source', 'live', 'read']),
})

const VaultSessionEnvelopeSchema = v.object({
  version: v.literal(VAULT_SESSION_VERSION),
  vaultId: NonEmptyStringSchema,
  workspace: WorkspaceStateSchema,
  drafts: v.unknown(),
  preferences: VaultSessionPreferencesSchema,
})

const LegacyVaultSessionEnvelopeV2Schema = v.object({
  version: v.literal(2),
  vaultId: NonEmptyStringSchema,
  workspace: WorkspaceStateSchema,
  drafts: v.unknown(),
})

const VaultSessionEnvelopeV1Schema = v.object({
  version: v.literal(1),
  vaultId: NonEmptyStringSchema,
  workspace: v.object({
    groups: v.array(PaneGroupSchema),
    documents: v.unknown(),
  }),
  drafts: v.unknown(),
})

const LegacyTabSchema = v.object({
  path: NonEmptyStringSchema,
  preview: v.optional(v.boolean()),
  pinned: v.optional(v.boolean()),
  lastActiveAt: v.optional(NonNegativeNumberSchema),
  view: v.optional(TabViewStateSchema),
})

const LegacyVaultSessionV0Schema = v.object({
  version: v.literal(0),
  vaultId: NonEmptyStringSchema,
  tabs: v.array(LegacyTabSchema),
  activePath: v.nullable(NonEmptyStringSchema),
  documents: v.optional(v.unknown()),
  drafts: v.optional(v.unknown()),
})

export const DEFAULT_TAB_VIEW_STATE: TabViewState = {
  scrollTop: 0,
  selection: { anchor: 0, head: 0 },
}
export const DEFAULT_VAULT_SESSION_PREFERENCES: Readonly<VaultSessionPreferences> = {
  expandedFolders: [],
  sidebar: {
    leftOpen: true,
    rightOpen: false,
    leftWidth: 280,
    rightWidth: 320,
  },
  viewMode: 'live',
}

export function createDefaultVaultSessionPreferences(): VaultSessionPreferences {
  return {
    expandedFolders: [],
    sidebar: { ...DEFAULT_VAULT_SESSION_PREFERENCES.sidebar },
    viewMode: DEFAULT_VAULT_SESSION_PREFERENCES.viewMode,
  }
}

export function cloneSessionPreferences(
  preferences: VaultSessionPreferences,
): VaultSessionPreferences {
  const { expandedFolders, sidebar, viewMode, planner, templates } = preferences
  return {
    expandedFolders: [...expandedFolders],
    sidebar: { ...sidebar },
    viewMode,
    ...(templates && {
      templates: { folder: templates.folder, rules: templates.rules.map((rule) => ({ ...rule })) },
    }),
    ...(planner && {
      planner: {
        ...planner,
        statuses: planner.statuses.map((row) => ({ ...row })),
        filters: planner.filters.map((row) => ({ ...row })),
      },
    }),
  }
}

export class VaultSessionValidationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'VaultSessionValidationError'
  }
}

export function createEmptyVaultSession(vaultId: string): VaultSessionEnvelope {
  if (!vaultId) throw new VaultSessionValidationError('Vault ID must not be empty.')
  return {
    version: VAULT_SESSION_VERSION,
    vaultId,
    workspace: {
      groups: [{ id: MAIN_PANE_GROUP_ID, tabs: [], activeTabId: null }],
      documents: {},
      activeGroupId: MAIN_PANE_GROUP_ID,
      layout: { kind: 'pane', groupId: MAIN_PANE_GROUP_ID },
    },
    drafts: {},
    preferences: createDefaultVaultSessionPreferences(),
  }
}

export function parseVaultSession(
  input: unknown,
  expectedVaultId: string,
  createTabId: (path: string, index: number) => string = (_path, index) => `tab-${index + 1}`,
  createSplitId: (index: number) => string = (index) => `split-${index + 1}`,
): VaultSessionEnvelope {
  const current = v.safeParse(VaultSessionEnvelopeSchema, input)
  if (current.success) {
    const documents = parseDocumentSessionRecord(current.output.workspace.documents)
    const drafts = parseCrashDraftRecord(current.output.drafts)
    if (!documents || !drafts)
      throw new VaultSessionValidationError('Stored vault session is malformed.')
    const envelope: VaultSessionEnvelope = {
      ...current.output,
      workspace: { ...current.output.workspace, documents },
      drafts,
    }
    assertVaultSessionInvariants(envelope, expectedVaultId)
    return envelope
  }

  const versionTwo = v.safeParse(LegacyVaultSessionEnvelopeV2Schema, input)
  if (versionTwo.success) {
    const documents = parseDocumentSessionRecord(versionTwo.output.workspace.documents)
    const drafts = parseCrashDraftRecord(versionTwo.output.drafts)
    if (!documents || !drafts)
      throw new VaultSessionValidationError('Stored vault session is malformed.')
    const migrated = migrateV2VaultSession({
      ...versionTwo.output,
      workspace: { ...versionTwo.output.workspace, documents },
      drafts,
    })
    assertVaultSessionInvariants(migrated, expectedVaultId)
    return migrated
  }

  const versionOne = v.safeParse(VaultSessionEnvelopeV1Schema, input)
  if (versionOne.success) {
    const documents = parseDocumentSessionRecord(versionOne.output.workspace.documents)
    const drafts = parseCrashDraftRecord(versionOne.output.drafts)
    if (!documents || !drafts)
      throw new VaultSessionValidationError('Stored vault session is malformed.')
    const migrated = migrateV1VaultSession(
      {
        ...versionOne.output,
        workspace: { ...versionOne.output.workspace, documents },
        drafts,
      },
      createSplitId,
    )
    assertVaultSessionInvariants(migrated, expectedVaultId)
    return migrated
  }

  const legacy = v.safeParse(LegacyVaultSessionV0Schema, input)
  if (legacy.success) {
    const documents =
      legacy.output.documents === undefined
        ? {}
        : parseDocumentSessionRecord(legacy.output.documents)
    const drafts =
      legacy.output.drafts === undefined ? {} : parseCrashDraftRecord(legacy.output.drafts)
    if (!documents || !drafts)
      throw new VaultSessionValidationError('Stored vault session is malformed.')
    const migrated = migrateLegacyVaultSession({ ...legacy.output, documents, drafts }, createTabId)
    assertVaultSessionInvariants(migrated, expectedVaultId)
    return migrated
  }

  throw new VaultSessionValidationError('Stored vault session is malformed.')
}

export function migrateV2VaultSession(legacy: LegacyVaultSessionEnvelopeV2): VaultSessionEnvelope {
  return {
    version: VAULT_SESSION_VERSION,
    vaultId: legacy.vaultId,
    workspace: structuredClone(legacy.workspace),
    drafts: structuredClone(legacy.drafts),
    preferences: createDefaultVaultSessionPreferences(),
  }
}

export function migrateV1VaultSession(
  legacy: VaultSessionEnvelopeV1,
  createSplitId: (index: number) => string,
): VaultSessionEnvelope {
  if (legacy.workspace.groups.length === 0) {
    throw new VaultSessionValidationError('A vault session must have at least one pane group.')
  }
  const groups = structuredClone(legacy.workspace.groups)
  return {
    version: VAULT_SESSION_VERSION,
    vaultId: legacy.vaultId,
    workspace: {
      groups,
      documents: structuredClone(legacy.workspace.documents),
      activeGroupId: groups[0].id,
      layout: createMigratedLayout(groups, createSplitId),
    },
    drafts: structuredClone(legacy.drafts),
    preferences: createDefaultVaultSessionPreferences(),
  }
}

export function migrateLegacyVaultSession(
  legacy: LegacyVaultSessionV0,
  createTabId: (path: string, index: number) => string,
): VaultSessionEnvelope {
  const tabs = legacy.tabs.map((tab, index) => {
    const pinned = tab.pinned ?? false
    return {
      id: createTabId(tab.path, index),
      path: tab.path,
      pinned,
      preview: !pinned && (tab.preview ?? false),
      lastActiveAt: tab.lastActiveAt ?? index,
      view: tab.view ?? cloneView(DEFAULT_TAB_VIEW_STATE),
    }
  })
  const requestedActive = legacy.activePath
    ? tabs.find((tab) => tab.path === legacy.activePath)
    : undefined
  const fallbackActive = tabs.reduce<(typeof tabs)[number] | undefined>((best, tab) => {
    if (!best || tab.lastActiveAt > best.lastActiveAt) return tab
    if (tab.lastActiveAt === best.lastActiveAt && tab.id < best.id) return tab
    return best
  }, undefined)
  const activeTabId = requestedActive?.id ?? fallbackActive?.id ?? null
  const documents = { ...(legacy.documents ?? {}) }
  for (const tab of tabs) {
    if (!Object.hasOwn(documents, tab.path)) {
      definePathRecordValue(documents, tab.path, {
        path: tab.path,
        content: '',
        revision: 0,
        savedRevision: 0,
        baseStat: null,
        conflict: null,
      })
    }
  }

  return {
    version: VAULT_SESSION_VERSION,
    vaultId: legacy.vaultId,
    workspace: {
      groups: [{ id: MAIN_PANE_GROUP_ID, tabs, activeTabId }],
      documents,
      activeGroupId: MAIN_PANE_GROUP_ID,
      layout: { kind: 'pane', groupId: MAIN_PANE_GROUP_ID },
    },
    drafts: legacy.drafts ?? {},
    preferences: createDefaultVaultSessionPreferences(),
  }
}

export function assertVaultSessionInvariants(
  envelope: VaultSessionEnvelope,
  expectedVaultId: string = envelope.vaultId,
): void {
  if (envelope.vaultId !== expectedVaultId) {
    throw new VaultSessionValidationError('Stored vault session belongs to a different vault.')
  }
  const expandedFolders = envelope.preferences.expandedFolders
  for (let index = 1; index < expandedFolders.length; index++) {
    if (expandedFolders[index - 1] >= expandedFolders[index]) {
      throw new VaultSessionValidationError(
        'Expanded folders must be unique and sorted in lexical order.',
      )
    }
  }
  const groupIds = assertPaneGroupInvariants(envelope.workspace)
  if (!groupIds.has(envelope.workspace.activeGroupId)) {
    throw new VaultSessionValidationError('Workspace has an invalid active pane group.')
  }
  assertLayoutInvariants(envelope.workspace.layout, groupIds)
  for (const [path, document] of Object.entries(envelope.workspace.documents)) {
    if (path !== document.path) {
      throw new VaultSessionValidationError(`Document session key does not match its path: ${path}`)
    }
    if (document.savedRevision > document.revision) {
      throw new VaultSessionValidationError(
        `Document session has an impossible saved revision: ${path}`,
      )
    }
  }
  for (const [path, draft] of Object.entries(envelope.drafts)) {
    if (path !== draft.path)
      throw new VaultSessionValidationError(`Draft key does not match its path: ${path}`)
  }
}

/** Validates every pane group and its tabs; returns the set of group IDs. */
function assertPaneGroupInvariants(workspace: WorkspaceState): Set<string> {
  if (workspace.groups.length === 0) {
    throw new VaultSessionValidationError('A vault session must have at least one pane group.')
  }
  const groupIds = new Set<string>()
  const tabIds = new Set<string>()
  for (const group of workspace.groups) {
    if (groupIds.has(group.id))
      throw new VaultSessionValidationError(`Duplicate pane group ID: ${group.id}`)
    groupIds.add(group.id)
    assertGroupTabInvariants(group, tabIds, workspace.documents)
    if (group.activeTabId !== null && !group.tabs.some((tab) => tab.id === group.activeTabId)) {
      throw new VaultSessionValidationError(`Pane group ${group.id} has an invalid active tab.`)
    }
    if (group.tabs.length > 0 && group.activeTabId === null) {
      throw new VaultSessionValidationError(`Pane group ${group.id} has tabs but no active tab.`)
    }
  }
  return groupIds
}

/** Tab IDs are unique across the workspace (`tabIds` accumulates); paths within a group. */
function assertGroupTabInvariants(
  group: PaneGroup,
  tabIds: Set<string>,
  documents: WorkspaceState['documents'],
): void {
  const groupPaths = new Set<string>()
  for (const tab of group.tabs) {
    if (tabIds.has(tab.id)) throw new VaultSessionValidationError(`Duplicate tab ID: ${tab.id}`)
    tabIds.add(tab.id)
    if (groupPaths.has(tab.path)) {
      throw new VaultSessionValidationError(
        `Pane group ${group.id} has duplicate path: ${tab.path}`,
      )
    }
    groupPaths.add(tab.path)
    if (tab.pinned && tab.preview) {
      throw new VaultSessionValidationError(`Pinned tab cannot be a preview: ${tab.id}`)
    }
    if (!Object.hasOwn(documents, tab.path)) {
      throw new VaultSessionValidationError(`Tab has no document session: ${tab.path}`)
    }
  }
}

/** Every pane group appears exactly once; split IDs are unique and ratios in range. */
function assertLayoutInvariants(layout: PaneLayoutNode, groupIds: ReadonlySet<string>): void {
  const layoutGroupCounts = new Map<string, number>()
  const splitIds = new Set<string>()
  const visitLayout = (node: PaneLayoutNode): void => {
    if (node.kind === 'pane') {
      if (!groupIds.has(node.groupId)) {
        throw new VaultSessionValidationError(
          `Layout references unknown pane group: ${node.groupId}`,
        )
      }
      layoutGroupCounts.set(node.groupId, (layoutGroupCounts.get(node.groupId) ?? 0) + 1)
      return
    }
    if (splitIds.has(node.id)) {
      throw new VaultSessionValidationError(`Duplicate pane split ID: ${node.id}`)
    }
    splitIds.add(node.id)
    if (
      !Number.isFinite(node.ratio) ||
      node.ratio < MIN_PANE_SPLIT_RATIO ||
      node.ratio > MAX_PANE_SPLIT_RATIO
    ) {
      throw new VaultSessionValidationError(`Pane split has an invalid ratio: ${node.id}`)
    }
    visitLayout(node.first)
    visitLayout(node.second)
  }
  visitLayout(layout)
  for (const groupId of groupIds) {
    if (layoutGroupCounts.get(groupId) !== 1) {
      throw new VaultSessionValidationError(
        `Pane group must appear exactly once in layout: ${groupId}`,
      )
    }
  }
}

function parseDocumentSessionRecord(input: unknown): Record<string, DocumentSession> | null {
  if (!isPathRecordInput(input)) return null
  const output: Record<string, DocumentSession> = {}
  for (const [path, value] of Object.entries(input)) {
    const parsed = v.safeParse(DocumentSessionSchema, value)
    if (!parsed.success) return null
    definePathRecordValue(output, path, parsed.output)
  }
  return output
}

// Only the read boundary may salvage damaged records. Writes and migrations
// still validate the complete envelope before committing anything.
export function recoverSessionDrafts(input: unknown, vaultId: string): VaultSessionEnvelope | null {
  if (
    !isPathRecordInput(input) ||
    input.vaultId !== vaultId ||
    ![0, 1, 2, VAULT_SESSION_VERSION].includes(input.version as number)
  )
    return null
  const drafts = parseCrashDraftRecord(input.drafts, true)
  if (!drafts || !Object.keys(drafts).length) return null
  try {
    return parseVaultSession({ ...input, drafts }, vaultId)
  } catch (error) {
    if (!(error instanceof VaultSessionValidationError)) throw error
    return { ...createEmptyVaultSession(vaultId), drafts }
  }
}

function parseCrashDraftRecord(input: unknown, salvage = false): Record<string, CrashDraft> | null {
  if (!isPathRecordInput(input)) return null
  const output: Record<string, CrashDraft> = {}
  for (const [path, value] of Object.entries(input)) {
    const parsed = v.safeParse(CrashDraftSchema, value)
    if (salvage && (!parsed.success || parsed.output.path !== path)) continue
    if (!parsed.success) return null
    definePathRecordValue(output, path, parsed.output)
  }
  return output
}

function isPathRecordInput(input: unknown): input is Record<string, unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false
  const prototype: unknown = Object.getPrototypeOf(input)
  return prototype === Object.prototype || prototype === null
}

function definePathRecordValue<T>(record: Record<string, T>, path: string, value: T): void {
  Object.defineProperty(record, path, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function createMigratedLayout(
  groups: readonly PaneGroup[],
  createSplitId: (index: number) => string,
): PaneLayoutNode {
  let layout: PaneLayoutNode = { kind: 'pane', groupId: groups[0].id }
  for (let index = 1; index < groups.length; index++) {
    layout = {
      kind: 'split',
      id: createSplitId(index - 1),
      orientation: 'horizontal',
      ratio: 0.5,
      first: layout,
      second: { kind: 'pane', groupId: groups[index].id },
    }
  }
  return layout
}

function cloneView(view: TabViewState): TabViewState {
  return { scrollTop: view.scrollTop, selection: { ...view.selection } }
}
