import { describe, expect, it } from 'vitest'
import {
  activateTab,
  closePane,
  closeTab,
  cycleTab,
  deletePath,
  limitTabs,
  moveTab,
  openTab,
  pinTab,
  removeDraft,
  renamePath,
  resizeSplit,
  setActiveGroup,
  splitPane,
  updateTabView,
  upsertDraft,
} from '../src/workspace/transitions'
import {
  type CrashDraft,
  createEmptyVaultSession,
  type DocumentSession,
  type VaultSessionEnvelope,
} from '../src/workspace/types'

function withTwoGroups(): VaultSessionEnvelope {
  const session = createEmptyVaultSession('vault-a')
  session.workspace.groups.push({ id: 'right', tabs: [], activeTabId: null })
  session.workspace.layout = {
    kind: 'split',
    id: 'initial-split',
    orientation: 'horizontal',
    ratio: 0.5,
    first: { kind: 'pane', groupId: 'main' },
    second: { kind: 'pane', groupId: 'right' },
  }
  return session
}

function open(
  session: VaultSessionEnvelope,
  groupId: string,
  id: string,
  path: string,
  activatedAt: number,
): VaultSessionEnvelope {
  return openTab(session, groupId, { id, path, activatedAt })
}

describe('workspace tab transitions', () => {
  it('shares one path-keyed document between duplicate-path tabs in different groups', () => {
    let session = withTwoGroups()
    session = openTab(session, 'main', {
      id: 'left-note',
      path: 'note.md',
      activatedAt: 1,
      document: {
        path: 'note.md',
        content: 'shared',
        revision: 3,
        savedRevision: 2,
        baseStat: null,
        conflict: null,
      },
    })
    session = openTab(session, 'right', {
      id: 'right-note',
      path: 'note.md',
      activatedAt: 2,
      document: {
        path: 'note.md',
        content: 'must not replace',
        revision: 4,
        savedRevision: 2,
        baseStat: null,
        conflict: null,
      },
    })

    expect(session.workspace.groups.map((group) => group.tabs[0].id)).toEqual([
      'left-note',
      'right-note',
    ])
    expect(Object.keys(session.workspace.documents)).toEqual(['note.md'])
    expect(session.workspace.documents['note.md'].content).toBe('shared')
  })

  it('deeply isolates document and draft metadata across pure transitions', () => {
    const documentStat = { size: 10, mtimeMs: 20 }
    const diskStat = { size: 30, mtimeMs: 40 }
    const draftStat = { size: 10, mtimeMs: 20 }
    const document: DocumentSession = {
      path: 'note.md',
      content: 'content',
      revision: 2,
      savedRevision: 1,
      baseStat: documentStat,
      conflict: { kind: 'external-change', diskContent: 'disk', diskStat },
    }
    const draft: CrashDraft = {
      path: 'note.md',
      content: 'draft',
      revision: 2,
      updatedAt: 50,
      baseStat: draftStat,
    }
    let original = openTab(createEmptyVaultSession('vault-a'), 'main', {
      id: 'note',
      path: 'note.md',
      activatedAt: 1,
      document,
    })
    original = upsertDraft(original, draft)
    original.preferences.expandedFolders = ['Area']
    original.preferences.sidebar.leftWidth = 240

    documentStat.size = 999
    diskStat.mtimeMs = 999
    draftStat.size = 999
    expect(original.workspace.documents['note.md'].baseStat?.size).toBe(10)
    expect(original.workspace.documents['note.md'].conflict?.diskStat?.mtimeMs).toBe(40)
    expect(original.drafts['note.md'].baseStat?.size).toBe(10)

    const next = activateTab(original, 'main', 'note', 2)
    const nextDocument = next.workspace.documents['note.md']
    const nextDraft = next.drafts['note.md']
    if (!nextDocument.baseStat || !nextDocument.conflict?.diskStat || !nextDraft.baseStat) {
      throw new Error('cloned fixture lost its stats')
    }
    nextDocument.baseStat.size = 777
    nextDocument.conflict.diskStat.mtimeMs = 777
    nextDraft.baseStat.size = 777
    next.preferences.expandedFolders.push('Area/Child')
    next.preferences.sidebar.leftWidth = 400
    expect(original.workspace.documents['note.md'].baseStat?.size).toBe(10)
    expect(original.workspace.documents['note.md'].conflict?.diskStat?.mtimeMs).toBe(40)
    expect(original.drafts['note.md'].baseStat?.size).toBe(10)
    expect(original.preferences.expandedFolders).toEqual(['Area'])
    expect(original.preferences.sidebar.leftWidth).toBe(240)
  })

  it('preserves independent active-tab invariants while activating, closing, moving and cycling', () => {
    let session = withTwoGroups()
    session = open(session, 'main', 'a', 'a.md', 1)
    session = open(session, 'main', 'b', 'b.md', 2)
    session = open(session, 'right', 'c', 'c.md', 3)
    session = activateTab(session, 'main', 'a', 4)
    expect(session.workspace.groups.map((group) => group.activeTabId)).toEqual(['a', 'c'])

    session = closeTab(session, 'main', 'a', 'right')
    expect(session.workspace.groups.map((group) => group.activeTabId)).toEqual(['b', 'c'])

    session = moveTab(session, 'main', 'b', 'right', 0)
    expect(session.workspace.groups[0]).toMatchObject({ tabs: [], activeTabId: null })
    expect(session.workspace.groups[1].tabs.map((tab) => tab.id)).toEqual(['b', 'c'])
    expect(session.workspace.groups[1].activeTabId).toBe('b')

    session = cycleTab(session, 'right', 'previous', 9)
    expect(session.workspace.groups[1].activeTabId).toBe('c')
    expect(session.workspace.groups[1].tabs[1].lastActiveAt).toBe(9)
  })

  it('rejects a cross-group move that would violate per-group path uniqueness', () => {
    let session = withTwoGroups()
    session = open(session, 'main', 'left-note', 'note.md', 1)
    session = open(session, 'right', 'right-note', 'note.md', 2)

    expect(() => moveTab(session, 'main', 'left-note', 'right', 0)).toThrow(
      'already contains this path',
    )
    expect(session.workspace.groups.map((group) => group.activeTabId)).toEqual([
      'left-note',
      'right-note',
    ])
  })

  it('pins preview tabs and persists per-tab navigation independently', () => {
    let session = createEmptyVaultSession('vault-a')
    session = openTab(session, 'main', {
      id: 'preview',
      path: 'one.md',
      activatedAt: 1,
      preview: true,
    })
    session = updateTabView(session, 'main', 'preview', {
      scrollTop: 450,
      selection: { anchor: 12, head: 18 },
    })
    session = pinTab(session, 'main', 'preview')

    expect(session.workspace.groups[0].tabs[0]).toMatchObject({
      id: 'preview',
      pinned: true,
      preview: false,
      view: { scrollTop: 450, selection: { anchor: 12, head: 18 } },
    })

    const reused = openTab(session, 'main', {
      id: 'unused-new-id',
      path: 'two.md',
      activatedAt: 2,
      preview: true,
      reusePreview: true,
    })
    expect(reused.workspace.groups[0].tabs.map((tab) => tab.id)).toEqual([
      'preview',
      'unused-new-id',
    ])
  })

  it('releases clean documents stranded by preview reuse but keeps dirty and shared ones', () => {
    const doc = (path: string, revision = 0): DocumentSession => ({
      path,
      content: path,
      revision,
      savedRevision: 0,
      baseStat: null,
      conflict: null,
    })
    let session = withTwoGroups()
    session = openTab(session, 'main', {
      id: 'preview',
      path: 'one.md',
      activatedAt: 1,
      preview: true,
      reusePreview: true,
      document: doc('one.md'),
    })
    session = openTab(session, 'right', { id: 'shared', path: 'two.md', activatedAt: 2 })
    for (const [i, path] of ['two.md', 'three.md'].entries()) {
      session = openTab(session, 'main', {
        id: `ignored-${i}`,
        path,
        activatedAt: 3 + i,
        preview: true,
        reusePreview: true,
        document: doc(path),
      })
    }
    expect(Object.keys(session.workspace.documents).sort()).toEqual(['three.md', 'two.md'])
    expect(session.workspace.groups[0].tabs.map((tab) => tab.path)).toEqual(['three.md'])

    session.workspace.documents['three.md'].revision = 1
    session = openTab(session, 'main', {
      id: 'ignored-4',
      path: 'four.md',
      activatedAt: 5,
      preview: true,
      reusePreview: true,
      document: doc('four.md'),
    })
    expect(Object.keys(session.workspace.documents).sort()).toEqual([
      'four.md',
      'three.md',
      'two.md',
    ])
  })

  it('renames and deletes path trees across every group, documents, and drafts', () => {
    let session = withTwoGroups()
    session = open(session, 'main', 'a', 'folder/a.md', 1)
    session = open(session, 'main', 'keep', 'keep.md', 2)
    session = open(session, 'right', 'b', 'folder/deep/b.md', 3)
    session = upsertDraft(session, {
      path: 'folder/a.md',
      content: 'draft',
      revision: 2,
      updatedAt: 10,
      baseStat: null,
    })

    session = renamePath(session, 'folder', 'renamed')
    expect(session.workspace.groups.flatMap((group) => group.tabs.map((tab) => tab.path))).toEqual([
      'renamed/a.md',
      'keep.md',
      'renamed/deep/b.md',
    ])
    expect(Object.keys(session.workspace.documents).sort()).toEqual([
      'keep.md',
      'renamed/a.md',
      'renamed/deep/b.md',
    ])
    expect(session.drafts['renamed/a.md'].path).toBe('renamed/a.md')

    session = deletePath(session, 'renamed', 'right')
    expect(session.workspace.groups[0]).toMatchObject({ activeTabId: 'keep' })
    expect(session.workspace.groups[0].tabs.map((tab) => tab.id)).toEqual(['keep'])
    expect(session.workspace.groups[1]).toMatchObject({ activeTabId: null, tabs: [] })
    expect(Object.keys(session.workspace.documents)).toEqual(['keep.md'])
    expect(session.drafts).toEqual({})
  })

  it('rejects a rename collision without mutating live document state', () => {
    let session = createEmptyVaultSession('vault-a')
    session = open(session, 'main', 'source', 'folder/note.md', 1)
    session = open(session, 'main', 'destination', 'renamed/note.md', 2)
    const originalDocuments = structuredClone(session.workspace.documents)

    expect(() => renamePath(session, 'folder', 'renamed')).toThrow('would collide')
    expect(session.workspace.documents).toEqual(originalDocuments)
    expect(session.workspace.groups[0].tabs.map((tab) => tab.path)).toEqual([
      'folder/note.md',
      'renamed/note.md',
    ])
  })

  it('treats reserved object names as ordinary document and draft paths', () => {
    let session = createEmptyVaultSession('vault-a')
    session = open(session, 'main', 'constructor-name', 'toString', 1)
    session = open(session, 'main', 'plain', 'plain.md', 2)
    session = upsertDraft(session, {
      path: 'plain.md',
      content: 'draft',
      revision: 1,
      updatedAt: 1,
      baseStat: null,
    })
    session = renamePath(session, 'plain.md', '__proto__')

    expect(Object.hasOwn(session.workspace.documents, 'toString')).toBe(true)
    expect(
      Object.getOwnPropertyDescriptor(session.workspace.documents, 'toString')?.value,
    ).toMatchObject({ path: 'toString' })
    expect(Object.hasOwn(session.workspace.documents, '__proto__')).toBe(true)
    expect(
      Object.getOwnPropertyDescriptor(session.workspace.documents, '__proto__')?.value,
    ).toMatchObject({ path: '__proto__' })
    expect(Object.hasOwn(session.drafts, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(session.drafts, '__proto__')?.value).toMatchObject({
      content: 'draft',
    })
    expect(Object.getPrototypeOf(session.workspace.documents)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(session.drafts)).toBe(Object.prototype)
  })

  it('prunes only clean unreferenced documents after close and limit eviction', () => {
    let session = withTwoGroups()
    session = open(session, 'main', 'shared-main', 'shared.md', 1)
    session = open(session, 'right', 'shared-right', 'shared.md', 2)

    session = closeTab(session, 'main', 'shared-main', 'right')
    expect(session.workspace.documents['shared.md']).toBeDefined()
    session = closeTab(session, 'right', 'shared-right', 'right')
    expect(session.workspace.documents['shared.md']).toBeUndefined()

    session = open(session, 'main', 'dirty', 'dirty.md', 3)
    session.workspace.documents['dirty.md'].content = 'unsaved'
    session.workspace.documents['dirty.md'].revision = 1
    session = closeTab(session, 'main', 'dirty', 'right')
    expect(session.workspace.documents['dirty.md']).toMatchObject({ revision: 1, savedRevision: 0 })

    session = open(session, 'main', 'conflicted', 'conflicted.md', 4)
    session.workspace.documents['conflicted.md'].conflict = {
      kind: 'external-change',
      diskContent: 'external',
      diskStat: null,
    }
    session = closeTab(session, 'main', 'conflicted', 'right')
    expect(session.workspace.documents['conflicted.md'].conflict?.kind).toBe('external-change')

    session = open(session, 'main', 'old-clean', 'old-clean.md', 5)
    session = open(session, 'main', 'limit-shared-main', 'limit-shared.md', 6)
    session = open(session, 'right', 'limit-shared-right', 'limit-shared.md', 7)
    session = open(session, 'main', 'active-clean', 'active-clean.md', 8)
    session = limitTabs(session, 'main', { enabled: true, limit: 1 })

    expect(session.workspace.groups[0].tabs.map((tab) => tab.path)).toEqual(['active-clean.md'])
    expect(session.workspace.documents['old-clean.md']).toBeUndefined()
    expect(session.workspace.documents['active-clean.md']).toBeDefined()
    expect(session.workspace.documents['limit-shared.md']).toBeDefined()
    expect(session.workspace.documents['dirty.md']).toBeDefined()
    expect(session.workspace.documents['conflicted.md']).toBeDefined()
  })

  it('enforces limits without evicting active, pinned, or dirty tabs', () => {
    let session = createEmptyVaultSession('vault-a')
    session = open(session, 'main', 'z', 'z.md', 1)
    session = open(session, 'main', 'b', 'b.md', 1)
    session = open(session, 'main', 'a', 'a.md', 1)
    session = pinTab(session, 'main', 'z')
    session = activateTab(session, 'main', 'b', 2)
    session.workspace.documents['a.md'].content = 'unsaved'
    session.workspace.documents['a.md'].revision = 1

    session = limitTabs(session, 'main', { enabled: true, limit: 2 })
    expect(session.workspace.groups[0].tabs.map((tab) => tab.id)).toEqual(['z', 'b', 'a'])
    expect(session.workspace.groups[0].activeTabId).toBe('b')
  })
})

describe('split pane transitions', () => {
  it('splits with caller-supplied IDs, clones tab navigation, and shares documents', () => {
    let session = openTab(createEmptyVaultSession('vault-a'), 'main', {
      id: 'source-tab',
      path: 'note.md',
      activatedAt: 1,
      view: { scrollTop: 120, selection: { anchor: 3, head: 7 } },
    })
    const unsplit = session
    session = splitPane(session, 'main', {
      splitId: 'split-1',
      newGroupId: 'right',
      orientation: 'vertical',
      ratio: 0.4,
      tabIds: ['cloned-tab'],
    })

    expect(unsplit.workspace.groups).toHaveLength(1)
    expect(session.workspace.activeGroupId).toBe('right')
    expect(session.workspace.groups[1]).toMatchObject({
      id: 'right',
      activeTabId: 'cloned-tab',
      tabs: [{ id: 'cloned-tab', path: 'note.md' }],
    })
    expect(Object.keys(session.workspace.documents)).toEqual(['note.md'])
    session.workspace.groups[1].tabs[0].view.selection.anchor = 99
    expect(session.workspace.groups[0].tabs[0].view.selection.anchor).toBe(3)

    const activated = setActiveGroup(session, 'main')
    const resized = resizeSplit(activated, 'split-1', 0.7)
    expect(resized.workspace.activeGroupId).toBe('main')
    expect(resized.workspace.layout).toMatchObject({ id: 'split-1', ratio: 0.7 })
    expect(() =>
      splitPane(resized, 'main', {
        splitId: 'split-2',
        newGroupId: 'third',
        orientation: 'horizontal',
        ratio: 0.5,
        tabIds: ['cloned-tab'],
      }),
    ).toThrow('Duplicate tab ID')
  })

  it('closes a pane while retaining referenced, dirty, or conflicted documents', () => {
    let session = open(createEmptyVaultSession('vault-a'), 'main', 'shared-tab', 'shared.md', 1)
    session = splitPane(session, 'main', {
      splitId: 'split-1',
      newGroupId: 'right',
      orientation: 'horizontal',
      ratio: 0.5,
      tabIds: ['shared-clone'],
    })
    session = open(session, 'right', 'clean-tab', 'clean.md', 2)
    session = openTab(session, 'right', {
      id: 'dirty-tab',
      path: 'dirty.md',
      activatedAt: 3,
      document: {
        path: 'dirty.md',
        content: 'unsaved',
        revision: 2,
        savedRevision: 1,
        baseStat: null,
        conflict: null,
      },
    })
    session = openTab(session, 'right', {
      id: 'conflict-tab',
      path: 'conflict.md',
      activatedAt: 4,
      document: {
        path: 'conflict.md',
        content: 'saved',
        revision: 1,
        savedRevision: 1,
        baseStat: null,
        conflict: {
          kind: 'external-change',
          diskContent: 'changed on disk',
          diskStat: { size: 15, mtimeMs: 20 },
        },
      },
    })

    session = closePane(session, 'right')

    expect(session.workspace.groups.map((group) => group.id)).toEqual(['main'])
    expect(session.workspace.activeGroupId).toBe('main')
    expect(session.workspace.layout).toEqual({ kind: 'pane', groupId: 'main' })
    expect(Object.keys(session.workspace.documents).sort()).toEqual([
      'conflict.md',
      'dirty.md',
      'shared.md',
    ])
    expect(() => closePane(session, 'main')).toThrow('last pane')
  })
})

describe('crash draft transitions', () => {
  it('ignores stale upserts and makes removal revision-safe', () => {
    let session = createEmptyVaultSession('vault-a')
    session = upsertDraft(session, {
      path: 'note.md',
      content: 'revision two',
      revision: 2,
      updatedAt: 20,
      baseStat: null,
    })
    session = upsertDraft(session, {
      path: 'note.md',
      content: 'stale revision one',
      revision: 1,
      updatedAt: 30,
      baseStat: null,
    })
    session = removeDraft(session, 'note.md', 1)
    expect(session.drafts['note.md'].content).toBe('revision two')

    session = removeDraft(session, 'note.md', 2)
    expect(session.drafts).toEqual({})

    session = upsertDraft(session, {
      path: 'note.md',
      content: 'stale revision one',
      revision: 1,
      updatedAt: 35,
      baseStat: null,
    })

    session.workspace.documents['note.md'] = {
      path: 'note.md',
      content: 'revision two',
      revision: 2,
      savedRevision: 2,
      baseStat: null,
      conflict: null,
    }
    session = removeDraft(session, 'note.md', 2)
    expect(session.drafts).toEqual({})
    session = upsertDraft(session, {
      path: 'note.md',
      content: 'delayed revision two backup',
      revision: 2,
      updatedAt: 40,
      baseStat: null,
    })
    expect(session.drafts).toEqual({})
  })
})
