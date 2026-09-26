// @vitest-environment happy-dom

import { undo } from '@codemirror/commands'
import { StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { batch, type Component, createSignal } from 'solid-js'
import { createStore } from 'solid-js/store'
import { render } from 'solid-js/web'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DocumentSession, WorkspaceTab } from '../src/workspace/types'

const path = 'Long note.md'
const content = Array.from(
  { length: 40 },
  (_, index) => `## Heading ${index}\nParagraph ${index} with enough text to edit.`,
).join('\n\n')
const tab: WorkspaceTab = {
  id: 'tab-long-note',
  path,
  pinned: false,
  preview: false,
  lastActiveAt: 1,
  view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
}
const documentSession: DocumentSession = {
  path,
  content,
  revision: 1,
  savedRevision: 1,
  baseStat: null,
  conflict: null,
}
const [mockDocument, setMockDocument] = createSignal(documentSession)
const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  discovery: { phase: 'complete' as const },
  editorMutationFrozen: false,
  flavor: 'mocha' as const,
  mode: 'source' as const,
  session: {
    vaultId: 'editor-sync-test',
    workspace: {
      groups: [{ id: 'main', tabs: [tab], activeTabId: tab.id }],
      documents: { [path]: documentSession },
      activeGroupId: 'main',
      layout: { kind: 'pane' as const, groupId: 'main' },
    },
    drafts: {},
  },
})

const activeTab = (groupId: string): WorkspaceTab | null => {
  const group = mockState.session.workspace.groups.find((candidate) => candidate.id === groupId)
  return group?.tabs.find((candidate) => candidate.id === group.activeTabId) ?? null
}
const activeDocument = (groupId: string): DocumentSession | null =>
  activeTab(groupId) ? mockDocument() : null
let EditorPane: Component<{ group?: string }>
let acceptContentWrites = true

function publishDocument(documentPath: string, nextContent: string): void {
  const current = mockState.session.workspace.documents[documentPath]
  if (!current) return
  const nextSession = {
    ...mockState.session,
    workspace: {
      ...mockState.session.workspace,
      groups: mockState.session.workspace.groups.map((group) => ({
        ...group,
        tabs: group.tabs.map((candidate) => ({
          ...candidate,
          pinned: candidate.path === documentPath ? true : candidate.pinned,
          preview: candidate.path === documentPath ? false : candidate.preview,
          view: { ...candidate.view, selection: { ...candidate.view.selection } },
        })),
      })),
      documents: {
        ...mockState.session.workspace.documents,
        [documentPath]: {
          ...current,
          content: nextContent,
          revision: current.revision + 1,
        },
      },
    },
  }
  batch(() => {
    setMockState('session', nextSession)
    setMockDocument(nextSession.workspace.documents[documentPath])
    setMockState('activePaneId', nextSession.workspace.activeGroupId)
  })
}

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument,
    activePath: (groupId: string) => activeTab(groupId)?.path ?? null,
    activeTab,
    applyManualMerge: vi.fn(),
    commitCreatedFiles: vi.fn(),
    documentForPath: (documentPath: string) => (documentPath === path ? mockDocument() : null),
    getAdapter: () => null,
    overwriteConflict: vi.fn(),
    reloadFromDisk: vi.fn(),
    setDocContent: (documentPath: string, nextContent: string, expectedRevision: number) => {
      const current = mockState.session.workspace.documents[documentPath]
      if (!acceptContentWrites || !current || current.revision !== expectedRevision) return false
      publishDocument(documentPath, nextContent)
      return true
    },
    state: mockState,
    updateTabView: vi.fn(),
    useRecoveredDraft: vi.fn(),
    vaultTree: () => null,
  }))
  vi.doMock('../src/components/EditorToolbar', () => ({ EditorToolbar: () => null }))
  // Dynamic import is required so the non-hoisted store mock owns the component boundary.
  ;({ EditorPane } = await import('../src/components/EditorPane'))
})

beforeEach(() => {
  const nextDocument = { ...documentSession }
  batch(() => {
    setMockState('activePaneId', 'main')
    setMockState('session', {
      vaultId: 'editor-sync-test',
      workspace: {
        groups: [
          {
            id: 'main',
            tabs: [
              {
                ...tab,
                view: { scrollTop: 0, selection: { anchor: 0, head: 0 } },
              },
            ],
            activeTabId: tab.id,
          },
        ],
        documents: { [path]: nextDocument },
        activeGroupId: 'main',
        layout: { kind: 'pane', groupId: 'main' },
      },
      drafts: {},
    })
    setMockDocument(nextDocument)
  })
  acceptContentWrites = true
})

afterAll(() => {
  vi.doUnmock('../src/components/EditorToolbar')
  vi.doUnmock('../src/store')
})

describe('EditorPane content synchronization', () => {
  it('does not echo matching store content as a second document change', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <EditorPane group="main" />, root)

    await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
    const editorElement = root.querySelector<HTMLElement>('.cm-editor')
    expect(editorElement).not.toBeNull()
    const view = EditorView.findFromDOM(editorElement as HTMLElement)
    const original = view.state.doc.toString()
    const position = view.state.doc.line(50).to
    let documentChanges = 0
    view.dispatch({
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((update) => {
          if (update.docChanged) documentChanges += 1
        }),
      ),
    })

    acceptContentWrites = false
    view.dispatch({
      changes: { from: position, insert: 'x' },
      selection: { anchor: position + 1 },
      userEvent: 'input.type',
    })

    const typed = view.state.doc.toString()
    expect(typed).not.toBe(original)
    expect(mockState.session.workspace.documents[path].content).toBe(original)

    publishDocument(path, typed)
    const { promise: nextFrame, resolve: resolveNextFrame } = Promise.withResolvers<void>()
    requestAnimationFrame(() => resolveNextFrame())
    await nextFrame

    expect(documentChanges).toBe(1)
    expect(mockState.session.workspace.documents[path].content).toBe(typed)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(original)
    acceptContentWrites = true
    expect(documentChanges).toBe(2)

    dispose()
    root.remove()
  })

  it('applies external task updates as narrow changes and maps the selection', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <EditorPane group="main" />, root)

    await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
    const editorElement = root.querySelector<HTMLElement>('.cm-editor')
    expect(editorElement).not.toBeNull()
    const view = EditorView.findFromDOM(editorElement as HTMLElement)
    const insertion = '✅ '
    const changedText = 'Paragraph 20 '
    const changeFrom = content.indexOf(changedText) + changedText.length
    const selectionBefore = content.indexOf('Paragraph 30')
    const changedRanges: Array<{ fromA: number; toA: number; fromB: number; toB: number }> = []
    view.dispatch({
      selection: { anchor: selectionBefore },
      effects: StateEffect.appendConfig.of(
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return
          update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
            changedRanges.push({ fromA, toA, fromB, toB })
          })
        }),
      ),
    })

    const nextContent = `${content.slice(0, changeFrom)}${insertion}${content.slice(changeFrom)}`
    publishDocument(path, nextContent)
    await vi.waitFor(() => expect(view.state.doc.toString()).toBe(nextContent))

    expect(changedRanges).toEqual([
      {
        fromA: changeFrom,
        toA: changeFrom,
        fromB: changeFrom,
        toB: changeFrom + insertion.length,
      },
    ])
    expect(view.state.selection.main.anchor).toBe(selectionBefore + insertion.length)

    dispose()
    root.remove()
  })
})
