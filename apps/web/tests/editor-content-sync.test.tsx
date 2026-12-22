// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { undo } from '@codemirror/commands'
import { EditorState, StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { render } from '@solidjs/web'
import { type Component, createSignal, createStore, flush, Loading } from 'solid-js'
import { afterAll, assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
const documents: Record<string, DocumentSession> = { [path]: documentSession }
const [mockDocument, setMockDocument] = createSignal(documentSession)
const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  discovery: { phase: 'complete' as const },
  editorMutationFrozen: false,
  flavor: 'mocha' as const,
  mode: 'source' as const,
  settings: { fontSize: 15, modules: { tables: true, toolbar: true } },
  session: {
    vaultId: 'editor-sync-test',
    workspace: {
      groups: [{ id: 'main', tabs: [tab], activeTabId: tab.id }],
      documents,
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
let PaneLayout: Component<{ narrow: () => boolean }>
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
  setMockState((draft) => {
    draft.session = nextSession
    draft.activePaneId = nextSession.workspace.activeGroupId
  })
  setMockDocument(nextSession.workspace.documents[documentPath])
}

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument,
    paneTabs: () => mockState.session.workspace.groups[0].tabs,
    activePath: (groupId: string) => activeTab(groupId)?.path ?? null,
    activeTab,
    applyManualMerge: vi.fn(),
    commitCreatedFiles: vi.fn(),
    documentForPath: (documentPath: string) => (documentPath === path ? mockDocument() : null),
    getAdapter: () => null,
    notify: vi.fn(),
    openTablePalette: vi.fn(),
    overwriteConflict: vi.fn(),
    reloadFromDisk: vi.fn(),
    setDocContent: (documentPath: string, nextContent: string, expectedRevision: number) => {
      const current = mockState.session.workspace.documents[documentPath]
      if (!acceptContentWrites || !current || current.revision !== expectedRevision) return false
      publishDocument(documentPath, nextContent)
      return true
    },
    setSetting: (key: 'fontSize', value: number) => {
      setMockState((draft) => {
        draft.settings[key] = value
      })
    },
    state: mockState,
    updateTabView: vi.fn(),
    useRecoveredDraft: vi.fn(),
    vaultTree: () => null,
  }))
  // Dynamic import is required so the non-hoisted store mock owns the component boundary.
  ;({ EditorPane } = await import('../src/components/EditorPane'))
  ;({ PaneLayout } = await import('../src/components/PaneLayout'))
})

beforeEach(() => {
  const nextDocument = { ...documentSession }
  setMockState((draft) => {
    draft.activePaneId = 'main'
    draft.settings.modules.toolbar = true
    draft.settings.fontSize = 15
    draft.session = {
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
    }
  })
  setMockDocument(nextDocument)
  flush()
  acceptContentWrites = true
})

afterAll(() => {
  vi.doUnmock('../src/store')
})

it('keeps focus and undo history in the same editor across narrow and wide layouts', async () => {
  const [narrow, setNarrow] = createSignal(false)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(
    () => (
      <Loading fallback={null}>
        <PaneLayout narrow={narrow} />
      </Loading>
    ),
    root,
  )
  try {
    await vi.waitFor(() => expect(root.querySelector('.cm-content')).not.toBeNull())
    const editor = root.querySelector<HTMLElement>('.cm-content')!
    const view = EditorView.findFromDOM(editor)!
    view.dispatch({ changes: { from: 0, insert: 'Keep this edit' }, selection: { anchor: 4 } })
    flush()
    editor.focus()
    for (const compact of [true, false]) {
      setNarrow(compact)
      flush()
      expect(root.querySelector('.opal-panes')?.classList.contains('is-narrow')).toBe(compact)
      expect(document.activeElement).toBe(editor)
      expect(view.state.selection.main.anchor).toBe(4)
    }
    editor.blur()
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(content)
  } finally {
    dispose()
    root.remove()
  }
})

describe('EditorPane formatting toolbar', () => {
  it('updates pressed state from the selection and remains tabbable when edits are disabled', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <EditorPane group='main' />, root)
    const button = (label: string) => {
      const match = root.querySelector<HTMLButtonElement>(
        `[role="toolbar"] button[aria-label="${label}"]`,
      )
      assert(match)
      return match
    }

    try {
      await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
      const editor = root.querySelector<HTMLElement>('.cm-editor')
      assert(editor)
      const view = EditorView.findFromDOM(editor)
      assert(view)
      expect(button('Heading 2').getAttribute('aria-pressed')).toBe('true')

      const anchor = content.indexOf('Paragraph')
      view.dispatch({ selection: { anchor, head: anchor + 'Paragraph'.length } })
      flush()
      expect(button('Heading 2').getAttribute('aria-pressed')).toBe('false')
      const bold = button('Bold')
      const mouseDown = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
      bold.dispatchEvent(mouseDown)
      expect(mouseDown.defaultPrevented).toBe(true)
      bold.click()
      flush()
      expect(bold.getAttribute('aria-pressed')).toBe('true')
      expect(
        view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to),
      ).toBe('Paragraph')

      setMockState((draft) => {
        draft.settings.modules.toolbar = false
      })
      flush()
      expect(root.querySelector('[role="toolbar"]')).toBeNull()
      setMockState((draft) => {
        draft.settings.modules.toolbar = true
      })
      flush()
      expect(button('Bold').getAttribute('aria-pressed')).toBe('true')

      view.contentDOM.blur()
      view.dispatch({ effects: StateEffect.appendConfig.of(EditorState.readOnly.of(true)) })
      flush()
      expect(button('Bold').disabled).toBe(true)
      const zoomOut = button('Decrease font size')
      const zoomIn = button('Increase font size')
      expect(zoomOut.tabIndex).toBe(0)
      zoomOut.focus()
      zoomOut.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      flush()
      expect(document.activeElement).toBe(zoomIn)
      expect(zoomIn.tabIndex).toBe(0)
      expect(zoomOut.tabIndex).toBe(-1)
      zoomIn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(document.activeElement).toBe(view.contentDOM)
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe('EditorPane toolbar keyboard and zoom', () => {
  it('maps vertical arrows, ignores modified keys, resets and bounds zoom', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <EditorPane group='main' />, root)
    const button = (label: string) => {
      const match = root.querySelector<HTMLButtonElement>(
        `[role="toolbar"] button[aria-label="${label}"]`,
      )
      assert(match)
      return match
    }
    // Roving focus moves synchronously; do not flush between keys, so tooltip churn cannot interfere.
    const press = (target: HTMLElement, key: string, init: KeyboardEventInit = {}) =>
      target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...init }))

    try {
      await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
      const first = button('Heading 1')
      const second = button('Heading 2')
      const reset = button('Reset font size')
      const zoomOut = button('Decrease font size')
      const zoomIn = button('Increase font size')
      expect(reset.textContent).toBe('15')
      await vi.waitFor(() => {
        flush()
        expect(first.disabled).toBe(false)
      })

      first.focus()
      press(first, 'ArrowDown')
      expect(document.activeElement).toBe(second)
      press(second, 'ArrowUp')
      expect(document.activeElement).toBe(first)
      press(first, 'ArrowUp')
      expect(document.activeElement).toBe(zoomIn)
      press(zoomIn, 'ArrowLeft', { shiftKey: true })
      expect(document.activeElement).toBe(zoomIn)
      press(zoomIn, 'ArrowLeft', { metaKey: true })
      expect(document.activeElement).toBe(zoomIn)

      zoomIn.click()
      flush()
      expect(mockState.settings.fontSize).toBe(16)
      reset.click()
      flush()
      expect(mockState.settings.fontSize).toBe(15)

      setMockState((draft) => {
        draft.settings.fontSize = 27
      })
      flush()
      zoomIn.focus()
      zoomIn.click()
      flush()
      expect(mockState.settings.fontSize).toBe(28)
      expect(zoomIn.disabled).toBe(true)
      expect(document.activeElement).toBe(reset)

      setMockState((draft) => {
        draft.settings.fontSize = 12
      })
      flush()
      zoomOut.focus()
      zoomOut.click()
      flush()
      expect(mockState.settings.fontSize).toBe(11)
      expect(zoomOut.disabled).toBe(true)
      expect(document.activeElement).toBe(reset)
    } finally {
      dispose()
      root.remove()
    }
  })
})

describe('EditorPane content synchronization', () => {
  it('does not echo matching store content as a second document change', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <EditorPane group='main' />, root)

    await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
    const editorElement = root.querySelector<HTMLElement>('.cm-editor')
    assert(editorElement)
    const view = EditorView.findFromDOM(editorElement)
    assert(view)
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
    flush()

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
    const dispose = render(() => <EditorPane group='main' />, root)

    await vi.waitFor(() => expect(root.querySelector('.cm-editor')).not.toBeNull())
    const editorElement = root.querySelector<HTMLElement>('.cm-editor')
    assert(editorElement)
    const view = EditorView.findFromDOM(editorElement)
    assert(view)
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
    flush()
    expect(view.state.doc.toString()).toBe(nextContent)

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
