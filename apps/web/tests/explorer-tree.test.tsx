// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { type Component, createSignal, createStore, flush } from 'solid-js'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/settings'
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

function folder(path: string, children: TFolder['children']): TFolder {
  return { kind: 'folder', path, name: path.slice(path.lastIndexOf('/') + 1), children }
}

const notes = Array.from({ length: 60 }, (_, i) => markdown(`Note ${i}.md`))
const tree = folder('', [
  folder('Projects', [
    markdown('Projects/index.md'),
    markdown('Projects/Projects.md'),
    markdown('Projects/Plan.md'),
  ]),
  ...notes,
])

const [vaultTree, setVaultTree] = createSignal<TFolder | null>(tree)
const [active, setActive] = createSignal<string | null>(null)
const [state, setState] = createStore({
  status: 'ready',
  editorMutationFrozen: false,
  expanded: { Projects: true },
  discovery: { phase: 'complete' },
  settings: { ...DEFAULT_SETTINGS },
  ui: { planner: false },
})

let Explorer: Component
const cleanup: Array<() => void> = []

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activePath: active,
    createFolderNote: vi.fn(),
    deleteEntry: vi.fn(),
    moveEntry: vi.fn(),
    notify: vi.fn(),
    openCreator: vi.fn(),
    openFile: vi.fn(async () => undefined),
    parentPath: (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/'))),
    readNoteForExport: vi.fn(),
    renameEntry: vi.fn(),
    requestProjectFolder: vi.fn(),
    requestTemplatedNote: vi.fn(),
    setOverlay: vi.fn(),
    state,
    toggleFolder: (path: 'Projects') =>
      setState((draft) => {
        draft.expanded[path] = !draft.expanded[path]
      }),
    vaultTree,
  }))
  // Dynamic: a static import would load the component before this non-hoisted
  // store mock can capture the test's signals.
  ;({ Explorer } = await import('../src/components/Explorer'))
})

beforeEach(() => {
  setVaultTree(tree)
  setActive(null)
  setState((draft) => {
    draft.expanded.Projects = true
    draft.discovery.phase = 'complete'
  })
  // happy-dom has no layout: give the scroll area ten rows so the real
  // virtualizer windows the tree.
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(280)
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(240)
})

afterEach(() => {
  for (const dispose of cleanup.splice(0)) dispose()
  vi.restoreAllMocks()
})

function mount(): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <Explorer />, root)
  cleanup.push(() => {
    dispose()
    root.remove()
  })
  flush()
  return root
}

const row = (root: HTMLElement, path: string) =>
  root.querySelector<HTMLElement>(`[role="treeitem"][data-path="${path}"]`)

const tabStops = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>('[role="treeitem"][tabindex="0"]'),
    (item) => item.dataset.path,
  )

const selected = (root: HTMLElement) =>
  Array.from(
    root.querySelectorAll<HTMLElement>('[aria-selected="true"]'),
    (item) => item.dataset.path,
  )

function press(target: HTMLElement, key: string): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  flush()
}

function scrollTo(root: HTMLElement, top: number): void {
  const list = root.querySelector<HTMLElement>('.explorer-list')!
  list.scrollTop = top
  list.dispatchEvent(new Event('scroll'))
  flush()
}

describe('Explorer tree', () => {
  it('describes each row’s level and position, not counting hidden folder notes', () => {
    const root = mount()
    const describeRow = (path: string) => {
      const item = row(root, path)!
      return ['aria-level', 'aria-posinset', 'aria-setsize', 'aria-expanded'].map((name) =>
        item.getAttribute(name),
      )
    }
    expect(describeRow('Projects')).toEqual(['1', '1', '61', 'true'])
    expect(describeRow('Projects/Plan.md')).toEqual(['2', '1', '1', null])
    expect(describeRow('Note 0.md')).toEqual(['1', '2', '61', null])
    expect(row(root, 'Projects')!.getAttribute('aria-label')).toBe('Projects')
  })

  it.each(['Projects/Projects.md', 'Projects/index.md'])(
    'marks the folder row for its hidden note %s',
    (path) => {
      setActive(path)
      const root = mount()
      expect(selected(root)).toEqual(['Projects'])
      expect(tabStops(root)).toEqual(['Projects'])
    },
  )

  it('selects nothing and enters at the first row without an open file', () => {
    const root = mount()
    expect(selected(root)).toEqual([])
    expect(tabStops(root)).toEqual(['Projects'])
  })

  it('keeps exactly one tab stop as the window moves past the active and focused rows', () => {
    setActive('Note 1.md')
    const root = mount()
    expect(tabStops(root)).toEqual(['Note 1.md'])

    scrollTo(root, 30 * 28)
    expect(row(root, 'Note 1.md')).toBeNull()
    expect(tabStops(root)).toEqual(['Note 28.md'])

    scrollTo(root, 0)
    const focused = row(root, 'Note 3.md')!
    focused.focus()
    flush()
    scrollTo(root, 30 * 28)
    expect(document.activeElement).toBe(focused)
    expect(tabStops(root)).toEqual(['Note 3.md'])
  })

  it('moves the tab stop with arrow keys and across the virtual window', () => {
    const root = mount()
    row(root, 'Projects')!.focus()
    press(row(root, 'Projects')!, 'End')
    scrollTo(root, root.querySelector<HTMLElement>('.explorer-list')!.scrollTop)
    expect(document.activeElement).toBe(row(root, 'Note 59.md'))
    expect(tabStops(root)).toEqual(['Note 59.md'])
    press(row(root, 'Note 59.md')!, 'ArrowUp')
    expect(tabStops(root)).toEqual(['Note 58.md'])
  })

  it('keeps focus and the tab stop on a folder collapsed from its chevron', () => {
    const root = mount()
    row(root, 'Projects')!.querySelector('button')!.click()
    flush()
    expect(row(root, 'Projects/Plan.md')).toBeNull()
    expect(row(root, 'Projects')!.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(row(root, 'Projects'))
    expect(tabStops(root)).toEqual(['Projects'])
  })

  it('leaves the rename input as the only tab stop on the renamed row', () => {
    const root = mount()
    const note = row(root, 'Note 0.md')!
    note.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    flush()
    expect(document.activeElement).toBe(note.querySelector('input'))
    expect(tabStops(root)).toEqual([])
    press(note.querySelector('input')!, 'Escape')
    expect(tabStops(root)).toEqual(['Note 0.md'])
  })

  it.each([
    ['complete', 'No files yet. Choose New note or New folder above to get started.'],
    ['scanning', 'Looking for files…'],
    ['failed', 'Files could not be loaded. Choose Retry in the vault scan notice.'],
  ])('explains an empty tree while discovery is %s', (phase, message) => {
    setState((draft) => {
      draft.discovery.phase = phase
    })
    setVaultTree(folder('', []))
    expect(mount().querySelector('.ex-empty')!.textContent).toBe(message)
  })

  it('asks for a vault when none is open', () => {
    setVaultTree(null)
    expect(mount().querySelector('.ex-empty')!.textContent).toBe(
      'Open a vault to see its files here.',
    )
  })
})
