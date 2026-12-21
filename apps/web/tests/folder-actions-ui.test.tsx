// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { type JSX, render } from '@solidjs/web'
import { type Component, createSignal, createStore, flush } from 'solid-js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/settings'
import type { FlatNode } from '../src/tree'
import type { TFile, TFolder } from '../src/types'

function markdown(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return {
    kind: 'file',
    path,
    name,
    basename: name.slice(0, -3),
    ext: 'md',
    stat: { size: 0, mtimeMs: 0 },
  }
}

const tree: TFolder = {
  kind: 'folder',
  path: '',
  name: 'Vault',
  children: [
    {
      kind: 'folder',
      path: 'Projects',
      name: 'Projects',
      children: [
        markdown('Projects/index.md'),
        markdown('Projects/Projects.md'),
        { kind: 'folder', path: 'Projects/Empty', name: 'Empty', children: [] },
        {
          kind: 'folder',
          path: 'Projects/Archive',
          name: 'Archive',
          children: [markdown('Projects/Archive/index.md'), markdown('Projects/Archive/Old.md')],
        },
        markdown('Projects/Field notes.md'),
      ],
    },
  ],
}
const [vaultTree, setVaultTree] = createSignal(tree)
const [state, setState] = createStore({
  status: 'ready',
  editorMutationFrozen: false,
  expanded: { Projects: true, 'Projects/Archive': false },
  flavor: 'mocha',
  settings: { ...DEFAULT_SETTINGS, modules: { ...DEFAULT_SETTINGS.modules } },
  ui: { planner: false },
})
const actions = {
  configureFolderTemplates: vi.fn(async () => undefined),
  getTaskPlanner: vi.fn(() => ({}) as object | null),
  setOverlay: vi.fn(),
  setSettingsOpen: vi.fn(),
  createFolderNote: vi.fn(async (_folder: string, _project?: boolean) => undefined),
  openCreator: vi.fn(),
  openFile: vi.fn(async (_path: string) => undefined),
  renameEntry: vi.fn(),
  requestProjectFolder: vi.fn(async (_folder: string) => undefined),
  requestTemplatedNote: vi.fn(async (_folder: string) => undefined),
  toggleFolder: vi.fn(),
}

let Explorer: Component
let Settings: Component
const cleanup: Array<() => void> = []

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    ...actions,
    activePath: () => null,
    deleteEntry: vi.fn(),
    forgetVaultOnThisDevice: vi.fn(),
    moveEntry: vi.fn(),
    notify: vi.fn(),
    openSnippetsFile: vi.fn(),
    parentPath: (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/'))),
    readNoteForExport: vi.fn(),
    resetSettings: vi.fn(),
    setFlavor: vi.fn(),
    setSetting: vi.fn(),
    setSettingsWindowBounds: vi.fn(),
    showVaultSelector: vi.fn(),
    state,
    switchToDemoVault: vi.fn(),
    vaultTree,
  }))
  // happy-dom has no layout; exercise the real tree and handlers with all rows visible.
  vi.doMock('../src/components/createExplorerVirtualizer', () => ({
    createExplorerVirtualizer: (rows: () => readonly FlatNode[]) => ({
      items: () =>
        rows().map((node, index) => ({ node, position: { index, start: index * 28, size: 28 } })),
      height: () => rows().length * 28,
      hasViewport: () => true,
      scrollToIndex: vi.fn(),
    }),
  }))
  // Load components after these non-hoisted mocks can capture the real Solid store.
  ;({ Explorer } = await import('../src/components/Explorer'))
  ;({ Settings } = await import('../src/components/Settings'))
})

beforeEach(() => {
  vi.clearAllMocks()
  setVaultTree(tree)
  setState((draft) => {
    draft.settings.modules.folders = true
    draft.settings.modules.tasks = true
    draft.editorMutationFrozen = false
    draft.expanded['Projects/Archive'] = false
  })
})

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
})

function mount(view: () => JSX.Element): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(view, root)
  cleanup.push(() => {
    dispose()
    root.remove()
  })
  flush()
  return root
}

function row(root: HTMLElement, path: string): HTMLElement {
  return root.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`)!
}

function openFolderMenu(root: HTMLElement, path: string): void {
  row(root, path).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
  flush()
}

function menuItem(root: HTMLElement, label: string): HTMLButtonElement | undefined {
  return Array.from(root.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')).find(
    (button) => button.textContent?.trim() === label,
  )
}

describe('Explorer folder actions', () => {
  it('selects the note basename on double-click and cancels without renaming on blur', () => {
    const root = mount(() => <Explorer />)
    const note = row(root, 'Projects/Field notes.md')
    note.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    flush()
    const input = note.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Field notes')
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, input.value.length])
    input.value = 'discard'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    flush()
    expect(document.activeElement).toBe(note)
    expect(note.querySelector('input')).toBeNull()
    expect(actions.renameEntry).not.toHaveBeenCalled()
  })

  it('preserves the typed draft through row updates and adds the extension on blur', () => {
    const root = mount(() => <Explorer />)
    const note = row(root, 'Projects/Field notes.md')
    note.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    flush()
    const input = note.querySelector<HTMLInputElement>('input')!
    input.value = 'Trip report'
    setState((draft) => {
      draft.expanded['Projects/Archive'] = true
    })
    flush()
    expect(row(root, 'Projects/Archive/Old.md')).not.toBeNull()
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Trip report')
    row(root, 'Projects').focus()
    flush()
    expect(actions.renameEntry).toHaveBeenCalledExactlyOnceWith(
      'Projects/Field notes.md',
      'Projects/Trip report.md',
    )
  })

  it('commits a context-menu rename exactly once when Enter also blurs the input', () => {
    const root = mount(() => <Explorer />)
    openFolderMenu(root, 'Projects/Empty')
    menuItem(root, 'Rename')!.click()
    flush()
    const folder = row(root, 'Projects/Empty')
    const input = folder.querySelector<HTMLInputElement>('input')!
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Empty')
    input.value = 'Research'
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    flush()
    expect(actions.renameEntry).toHaveBeenCalledExactlyOnceWith(
      'Projects/Empty',
      'Projects/Research',
    )
    expect(document.activeElement).toBe(folder)
  })

  it.each(['stay', 'move', 'collision'])(
    'handles focus when a rename settles: %s',
    async (intent) => {
      const root = mount(() => <Explorer />)
      const source = row(root, 'Projects')
      const destination = 'Renamed'
      const other = root.querySelector<HTMLButtonElement>('[aria-label="More file actions"]')!
      const pending = Promise.withResolvers<void>()
      actions.renameEntry.mockReturnValueOnce(pending.promise)
      openFolderMenu(root, 'Projects')
      menuItem(root, 'Rename')!.click()
      flush()
      const input = source.querySelector<HTMLInputElement>('input')!
      input.value = destination
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      flush()
      if (intent === 'move') other.focus()
      const renamed: TFolder = {
        kind: 'folder',
        name: destination,
        path: destination,
        children: [],
      }
      setVaultTree({
        ...tree,
        children: intent === 'collision' ? [...tree.children, renamed] : [renamed],
      })
      flush()
      const expected =
        intent === 'move' ? other : intent === 'collision' ? source : row(root, destination)
      expect(document.activeElement).toBe(expected)
      other.focus()
      pending.resolve()
      await pending.promise
      flush()
      expect(document.activeElement).toBe(other)
    },
  )

  it('creates projects at the root and from nested folders without replacing ordinary creation', () => {
    const root = mount(() => <Explorer />)
    const rootActions = root.querySelector<HTMLButtonElement>('[aria-label="More file actions"]')!
    rootActions.click()
    flush()
    expect(rootActions.getAttribute('aria-expanded')).toBe('true')
    menuItem(root, 'New project folder')!.click()
    flush()
    expect(actions.requestProjectFolder).toHaveBeenNthCalledWith(1, '')
    expect(rootActions.getAttribute('aria-expanded')).toBe('false')

    openFolderMenu(root, 'Projects/Empty')
    menuItem(root, 'New project folder')!.click()
    expect(actions.requestProjectFolder).toHaveBeenNthCalledWith(2, 'Projects/Empty')

    openFolderMenu(root, 'Projects/Empty')
    menuItem(root, 'New folder')!.click()
    expect(actions.openCreator).toHaveBeenCalledExactlyOnceWith('folder', 'Projects/Empty')
    expect(actions.requestProjectFolder).toHaveBeenCalledTimes(2)
  })

  it('routes templated notes and dashboards to their destination folder', () => {
    const root = mount(() => <Explorer />)
    root
      .querySelector('[role="tree"]')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    flush()
    menuItem(root, 'New note from template')!.click()

    openFolderMenu(root, 'Projects/Empty')
    menuItem(root, 'New note from template')!.click()
    expect(actions.requestTemplatedNote).toHaveBeenNthCalledWith(1, '')
    expect(actions.requestTemplatedNote).toHaveBeenNthCalledWith(2, 'Projects/Empty')

    openFolderMenu(root, 'Projects/Empty')
    menuItem(root, 'Create project dashboard')!.click()
    expect(actions.createFolderNote).toHaveBeenCalledExactlyOnceWith('Projects/Empty', true)
  })

  it('opens the same-named home or index fallback and never offers to replace it', () => {
    const root = mount(() => <Explorer />)
    row(root, 'Projects').click()
    row(root, 'Projects/Archive').click()
    expect(actions.openFile).toHaveBeenNthCalledWith(1, 'Projects/Projects.md')
    expect(actions.openFile).toHaveBeenNthCalledWith(2, 'Projects/Archive/index.md')
    expect(actions.toggleFolder).not.toHaveBeenCalled()

    for (const path of ['Projects', 'Projects/Archive']) {
      openFolderMenu(root, path)
      expect(menuItem(root, 'Export PDF (paginated)')).toBeDefined()
      expect(menuItem(root, 'Create project dashboard')).toBeUndefined()
      expect(menuItem(root, 'Create folder note')).toBeUndefined()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      flush()
    }
  })

  it('keeps opening existing folder notes and ordinary note creation with the module off', () => {
    setState((draft) => {
      draft.settings.modules.folders = false
    })
    const root = mount(() => <Explorer />)
    expect(root.querySelector('[aria-label="More file actions"]')).toBeNull()
    row(root, 'Projects').click()
    expect(actions.openFile).toHaveBeenCalledExactlyOnceWith('Projects/Projects.md')
    openFolderMenu(root, 'Projects/Empty')
    for (const label of [
      'New project folder',
      'New note from template',
      'Create project dashboard',
      'Create folder note',
    ]) {
      expect(menuItem(root, label)).toBeUndefined()
    }
    menuItem(root, 'New note')!.click()
    expect(actions.openCreator).toHaveBeenCalledExactlyOnceWith('note', 'Projects/Empty')
  })
})

it('opens the dashboard from Settings only when the planner is available', () => {
  const root = mount(() => <Settings />)
  const dashboard = () =>
    Array.from(root.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === 'Open dashboard',
    )
  dashboard()!.click()
  expect(actions.setSettingsOpen).toHaveBeenCalledWith(false)
  expect(actions.setOverlay).toHaveBeenCalledExactlyOnceWith('planner', true)
  setState((draft) => {
    draft.settings.modules.tasks = false
  })
  flush()
  expect(dashboard()).toBeUndefined()
  actions.getTaskPlanner.mockReturnValueOnce(null)
  setState((draft) => {
    draft.settings.modules.tasks = true
  })
  flush()
  expect(dashboard()?.disabled).toBe(true)
})

it('focuses Settings and returns focus only when the user has not moved elsewhere', () => {
  const editor = document.createElement('textarea')
  const other = document.createElement('button')
  document.body.append(editor, other)
  cleanup.push(
    () => editor.remove(),
    () => other.remove(),
  )
  editor.focus()
  const root = mount(() => <Settings />)
  expect(document.activeElement).toBe(root.querySelector('[aria-label="Close settings"]'))
  cleanup.pop()!()
  expect(document.activeElement).toBe(editor)
  mount(() => <Settings />)
  other.focus()
  cleanup.pop()!()
  expect(document.activeElement).toBe(other)
})

it('opens vault template configuration from Settings only while the module is enabled', () => {
  const root = mount(() => <Settings />)
  const button = () =>
    Array.from(root.querySelectorAll('button')).find(
      (item) => item.textContent?.trim() === 'Configure folder templates…',
    )
  button()!.click()
  expect(actions.configureFolderTemplates).toHaveBeenCalledOnce()

  setState((draft) => {
    draft.editorMutationFrozen = true
  })
  flush()
  expect(button()?.disabled).toBe(true)
  setState((draft) => {
    draft.settings.modules.folders = false
  })
  flush()
  expect(button()).toBeUndefined()
})
