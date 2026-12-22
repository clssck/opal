import { describe, expect, it } from 'vitest'
import {
  createEmptyVaultSession,
  MAIN_PANE_GROUP_ID,
  parseVaultSession,
  VaultSessionValidationError,
} from '../src/workspace/types'

describe('vault session boundary', () => {
  it('creates the default main pane group', () => {
    const session = createEmptyVaultSession('vault-a')

    expect(session).toEqual({
      version: 3,
      vaultId: 'vault-a',
      workspace: {
        groups: [{ id: MAIN_PANE_GROUP_ID, tabs: [], activeTabId: null }],
        documents: {},
        activeGroupId: MAIN_PANE_GROUP_ID,
        layout: { kind: 'pane', groupId: MAIN_PANE_GROUP_ID },
      },
      drafts: {},
      preferences: {
        expandedFolders: [],
        sidebar: {
          leftOpen: true,
          rightOpen: false,
          leftWidth: 280,
          rightWidth: 320,
        },
        viewMode: 'live',
      },
    })
  })

  it('keeps saved planner filters when an old or corrupted status graph is repaired', () => {
    const session = createEmptyVaultSession('vault-a')
    const restored = parseVaultSession(
      {
        ...session,
        preferences: {
          ...session.preferences,
          planner: {
            statuses: [{ marker: '!', next: '?', name: 'Blocked', status: 'on-hold' }],
            filters: [
              { name: 'Review', query: 'tag includes #review', view: 'calendar' },
              { name: 'Invalid view', query: '', view: 'unexpected' },
            ],
          },
        },
      },
      'vault-a',
    )
    expect(restored.preferences.planner?.statuses.map(({ marker }) => marker)).toEqual([
      ' ',
      'x',
      '/',
      '-',
    ])
    expect(restored.preferences.planner?.filters).toEqual([
      { name: 'Review', query: 'tag includes #review', view: 'calendar' },
    ])
    expect(restored.preferences.sidebar).toEqual(session.preferences.sidebar)
  })

  it('migrates the legacy single-group session into the main pane group', () => {
    const migrated = parseVaultSession(
      {
        version: 0,
        vaultId: 'vault-a',
        tabs: [
          { path: 'one.md', preview: true, lastActiveAt: 4 },
          {
            path: 'two.md',
            pinned: true,
            view: { scrollTop: 120, selection: { anchor: 7, head: 9 } },
          },
        ],
        activePath: 'two.md',
      },
      'vault-a',
      (path) => `id:${path}`,
    )

    expect(migrated.workspace.groups).toEqual([
      {
        id: MAIN_PANE_GROUP_ID,
        activeTabId: 'id:two.md',
        tabs: [
          {
            id: 'id:one.md',
            path: 'one.md',
            pinned: false,
            preview: true,
            lastActiveAt: 4,
            view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
          },
          {
            id: 'id:two.md',
            path: 'two.md',
            pinned: true,
            preview: false,
            lastActiveAt: 1,
            view: { scrollTop: 120, selection: { anchor: 7, head: 9 } },
          },
        ],
      },
    ])
  })

  it('repairs legacy active and preview invariants deterministically', () => {
    const migrated = parseVaultSession(
      {
        version: 0,
        vaultId: 'vault-a',
        tabs: [
          { path: 'older.md', lastActiveAt: 1 },
          { path: 'newer.md', lastActiveAt: 2, pinned: true, preview: true },
        ],
        activePath: null,
      },
      'vault-a',
      (path) => path,
    )

    expect(migrated.workspace.groups[0].activeTabId).toBe('newer.md')
    expect(migrated.workspace.groups[0].tabs[1]).toMatchObject({ pinned: true, preview: false })
    expect(Object.keys(migrated.workspace.documents).sort()).toEqual(['newer.md', 'older.md'])
  })

  it('migrates V2 sessions with deterministic per-vault preference defaults', () => {
    const legacy = createEmptyVaultSession('vault-a')
    const migrated = parseVaultSession(
      {
        version: 2,
        vaultId: legacy.vaultId,
        workspace: legacy.workspace,
        drafts: legacy.drafts,
      },
      'vault-a',
    )

    expect(migrated.version).toBe(3)
    expect(migrated.preferences).toEqual({
      expandedFolders: [],
      sidebar: {
        leftOpen: true,
        rightOpen: false,
        leftWidth: 280,
        rightWidth: 320,
      },
      viewMode: 'live',
    })
  })

  it('migrates a multi-group V1 workspace into a deterministic current layout', () => {
    const migrated = parseVaultSession(
      {
        version: 1,
        vaultId: 'vault-a',
        workspace: {
          groups: [
            { id: 'left', tabs: [], activeTabId: null },
            { id: 'right', tabs: [], activeTabId: null },
          ],
          documents: {},
        },
        drafts: {},
      },
      'vault-a',
      undefined,
      (index) => `legacy-split-${index}`,
    )

    expect(migrated.version).toBe(3)
    expect(migrated.workspace.activeGroupId).toBe('left')
    expect(migrated.workspace.layout).toEqual({
      kind: 'split',
      id: 'legacy-split-0',
      orientation: 'horizontal',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'left' },
      second: { kind: 'pane', groupId: 'right' },
    })
  })

  it('defaults metadata added to V1 when restoring an older V1 envelope', () => {
    const restored = parseVaultSession(
      {
        version: 1,
        vaultId: 'vault-a',
        workspace: {
          groups: [
            {
              id: 'main',
              activeTabId: 'note',
              tabs: [
                {
                  id: 'note',
                  path: 'note.md',
                  pinned: false,
                  preview: false,
                  lastActiveAt: 1,
                  view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
                },
              ],
            },
          ],
          documents: {
            'note.md': {
              path: 'note.md',
              content: 'content',
              revision: 2,
              savedRevision: 1,
            },
          },
        },
        drafts: {
          'note.md': {
            path: 'note.md',
            content: 'draft',
            revision: 2,
            updatedAt: 4,
          },
        },
      },
      'vault-a',
    )

    expect(restored.workspace.documents['note.md']).toMatchObject({
      baseStat: null,
      conflict: null,
    })
    expect(restored.drafts['note.md'].baseStat).toBeNull()
  })

  it('rejects invalid active groups and non-bijective or malformed pane layouts', () => {
    const invalidActive = createEmptyVaultSession('vault-a')
    invalidActive.workspace.activeGroupId = 'missing'

    const missingGroup = createEmptyVaultSession('vault-a')
    missingGroup.workspace.groups.push({ id: 'right', tabs: [], activeTabId: null })

    const duplicateLeaf = createEmptyVaultSession('vault-a')
    duplicateLeaf.workspace.layout = {
      kind: 'split',
      id: 'duplicate-leaf',
      orientation: 'horizontal',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'main' },
      second: { kind: 'pane', groupId: 'main' },
    }

    const invalidRatio = createEmptyVaultSession('vault-a')
    invalidRatio.workspace.groups.push({ id: 'right', tabs: [], activeTabId: null })
    invalidRatio.workspace.layout = {
      kind: 'split',
      id: 'ratio',
      orientation: 'vertical',
      ratio: 0.95,
      first: { kind: 'pane', groupId: 'main' },
      second: { kind: 'pane', groupId: 'right' },
    }

    const duplicateSplitId = createEmptyVaultSession('vault-a')
    duplicateSplitId.workspace.groups.push(
      { id: 'right', tabs: [], activeTabId: null },
      { id: 'third', tabs: [], activeTabId: null },
    )
    duplicateSplitId.workspace.layout = {
      kind: 'split',
      id: 'same',
      orientation: 'horizontal',
      ratio: 0.5,
      first: {
        kind: 'split',
        id: 'same',
        orientation: 'vertical',
        ratio: 0.5,
        first: { kind: 'pane', groupId: 'main' },
        second: { kind: 'pane', groupId: 'right' },
      },
      second: { kind: 'pane', groupId: 'third' },
    }

    for (const session of [
      invalidActive,
      missingGroup,
      duplicateLeaf,
      invalidRatio,
      duplicateSplitId,
    ]) {
      expect(() => parseVaultSession(session, 'vault-a')).toThrow(VaultSessionValidationError)
    }
  })

  it('rejects impossible pinned-preview state at the current-version boundary', () => {
    const session = createEmptyVaultSession('vault-a')
    session.workspace.documents['note.md'] = {
      path: 'note.md',
      content: '',
      revision: 0,
      savedRevision: 0,
      baseStat: null,
      conflict: null,
    }
    session.workspace.groups[0] = {
      id: 'main',
      activeTabId: 'tab',
      tabs: [
        {
          id: 'tab',
          path: 'note.md',
          pinned: true,
          preview: true,
          lastActiveAt: 0,
          view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
        },
      ],
    }

    expect(() => parseVaultSession(session, 'vault-a')).toThrow('Pinned tab cannot be a preview')
  })

  it('rejects malformed or non-canonical current preference envelopes', () => {
    const unsorted = createEmptyVaultSession('vault-a')
    unsorted.preferences.expandedFolders = ['z', 'a']
    expect(() => parseVaultSession(unsorted, 'vault-a')).toThrow(
      'Expanded folders must be unique and sorted',
    )

    const invalidWidth = createEmptyVaultSession('vault-a')
    invalidWidth.preferences.sidebar.leftWidth = 999
    expect(() => parseVaultSession(invalidWidth, 'vault-a')).toThrow(VaultSessionValidationError)

    const missingPreferences = createEmptyVaultSession('vault-a') as unknown as Record<
      string,
      unknown
    >
    delete missingPreferences.preferences
    expect(() => parseVaultSession(missingPreferences, 'vault-a')).toThrow(
      VaultSessionValidationError,
    )
  })

  it('preserves reserved path keys through Valibot boundary validation', () => {
    const session = createEmptyVaultSession('vault-a')
    session.workspace.documents = Object.fromEntries([
      [
        'toString',
        {
          path: 'toString',
          content: 'one',
          revision: 1,
          savedRevision: 1,
          baseStat: null,
          conflict: null,
        },
      ],
      [
        '__proto__',
        {
          path: '__proto__',
          content: 'two',
          revision: 1,
          savedRevision: 0,
          baseStat: null,
          conflict: null,
        },
      ],
    ])
    session.workspace.groups[0] = {
      id: 'main',
      activeTabId: 'prototype',
      tabs: [
        {
          id: 'stringifier',
          path: 'toString',
          pinned: false,
          preview: false,
          lastActiveAt: 1,
          view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
        },
        {
          id: 'prototype',
          path: '__proto__',
          pinned: false,
          preview: false,
          lastActiveAt: 2,
          view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
        },
      ],
    }
    session.drafts = Object.fromEntries([
      [
        '__proto__',
        {
          path: '__proto__',
          content: 'draft',
          revision: 2,
          updatedAt: 2,
          baseStat: null,
        },
      ],
    ])

    const parsed = parseVaultSession(session, 'vault-a')
    expect(Object.hasOwn(parsed.workspace.documents, 'toString')).toBe(true)
    expect(Object.hasOwn(parsed.workspace.documents, '__proto__')).toBe(true)
    expect(
      Object.getOwnPropertyDescriptor(parsed.workspace.documents, '__proto__')?.value,
    ).toMatchObject({ content: 'two' })
    expect(Object.hasOwn(parsed.drafts, '__proto__')).toBe(true)
    expect(Object.getOwnPropertyDescriptor(parsed.drafts, '__proto__')?.value).toMatchObject({
      content: 'draft',
    })
    expect(Object.getPrototypeOf(parsed.workspace.documents)).toBe(Object.prototype)
    expect(Object.getPrototypeOf(parsed.drafts)).toBe(Object.prototype)
  })

  it.each([
    null,
    { version: 1, vaultId: 'vault-a' },
    {
      version: 1,
      vaultId: 'vault-a',
      workspace: { groups: [], documents: {} },
      drafts: {},
    },
    {
      version: 1,
      vaultId: 'vault-a',
      workspace: {
        groups: [
          {
            id: 'main',
            activeTabId: 'missing',
            tabs: [],
          },
        ],
        documents: {},
      },
      drafts: {},
    },
    {
      version: 1,
      vaultId: 'vault-a',
      workspace: {
        groups: [{ id: 'main', activeTabId: null, tabs: [] }],
        documents: new Map(),
      },
      drafts: {},
    },
    {
      version: 1,
      vaultId: 'vault-a',
      workspace: {
        groups: [{ id: 'main', activeTabId: null, tabs: [] }],
        documents: {
          'bad.md': {
            path: 'bad.md',
            content: '',
            revision: 0,
            savedRevision: 0,
            baseStat: { size: -1, mtimeMs: 0 },
          },
        },
      },
      drafts: {},
    },
    {
      version: 1,
      vaultId: 'vault-a',
      workspace: {
        groups: [{ id: 'main', activeTabId: null, tabs: [] }],
        documents: {},
      },
      drafts: new Date(),
    },
  ])('rejects malformed or invariant-breaking data: %#', (input) => {
    expect(() => parseVaultSession(input, 'vault-a')).toThrow(VaultSessionValidationError)
  })

  it('rejects a valid envelope read through another vault boundary', () => {
    const session = createEmptyVaultSession('vault-a')
    expect(() => parseVaultSession(session, 'vault-b')).toThrow('different vault')
  })
})
