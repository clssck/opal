// @vitest-environment happy-dom

import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from '../src/App'

const workspace = vi.hoisted(() => {
  const closed = { palette: false, switcher: false, graph: false, search: false, planner: false }
  const state = {
    status: 'ready',
    ui: {
      ...closed,
      settings: false,
      left: false,
      right: false,
      drawer: null as 'left' | 'right' | null,
    },
    creator: null as { kind: string; folder: string } | null,
  }
  return {
    state,
    tab: { id: 'tab-1' } as { id: string } | null,
    actions: {
      activePath: () => 'Projects/current.md',
      parentPath: () => 'Projects',
      closeOverlays: () => {
        Object.assign(state.ui, closed)
        state.creator = null
      },
      setSettingsOpen: (open: boolean) => {
        state.ui.settings = open
      },
      toggleLeft: () => {
        if (state.ui.drawer === 'left') state.ui.drawer = null
        else state.ui.left = !state.ui.left
      },
      toggleRight: () => {
        if (state.ui.drawer === 'right') state.ui.drawer = null
        else state.ui.right = !state.ui.right
      },
      setOverlay: (key: keyof typeof closed, open: boolean) => {
        Object.assign(state.ui, closed, { [key]: open })
        state.creator = null
      },
      openCreator: (kind: string, folder: string) => {
        Object.assign(state.ui, closed)
        state.creator = { kind, folder }
      },
      closeTab: vi.fn(),
      cycleWorkspaceTab: vi.fn(),
      reopenClosedTab: vi.fn(),
      cycleMode: vi.fn(),
      flushPendingSave: vi.fn(),
      installUnsavedChangesGuard: () => () => {},
      openSnippetsFile: vi.fn(),
    },
  }
})

vi.mock('../src/store', () => ({
  ...workspace.actions,
  state: workspace.state,
  activeTab: () => workspace.tab,
}))
vi.mock('../src/plugins/builtins', () => ({ registerBuiltins: () => undefined }))
vi.mock('../src/components/StartScreen', () => ({ StartScreen: () => null }))
vi.mock('../src/prefetch', () => ({ AppShell: () => null }))

const { state, actions } = workspace
let root: HTMLElement
let editor: HTMLElement
let dispose: () => void

beforeEach(() => {
  vi.clearAllMocks()
  actions.closeOverlays()
  Object.assign(state.ui, { settings: false, left: false, right: false, drawer: null })
  workspace.tab = { id: 'tab-1' }
  root = document.createElement('main')
  editor = document.createElement('div')
  editor.contentEditable = 'true'
  document.body.append(root, editor)
  dispose = render(() => App({}), root)
  flush()
})

afterEach(() => {
  dispose()
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function press(
  key: string,
  init: KeyboardEventInit = {},
  target: EventTarget = editor,
  legacyIme = false,
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key, ...init })
  if (legacyIme) Object.defineProperty(event, 'keyCode', { value: 229 })
  target.dispatchEvent(event)
  return event
}

const switchKeys = [
  ['w', { metaKey: true }],
  ['n', { metaKey: true }],
  ['PageDown', { ctrlKey: true }],
  ['Tab', { ctrlKey: true, shiftKey: true }],
] as const

function expectNoWorkspaceShortcuts(target: EventTarget, composing = false, legacyIme = false) {
  for (const [key, modifiers] of switchKeys) {
    expect(
      press(key, { ...modifiers, isComposing: composing }, target, legacyIme).defaultPrevented,
    ).toBe(false)
  }
  expect(actions.closeTab).not.toHaveBeenCalled()
  expect(actions.cycleWorkspaceTab).not.toHaveBeenCalled()
  expect(state.creator).toBeNull()
}

describe('Web global keyboard routing', () => {
  it.each(['isComposing', 'legacy 229'] as const)('leaves %s keys to the IME', (ime) => {
    actions.setSettingsOpen(true)
    const composing = ime === 'isComposing'
    expectNoWorkspaceShortcuts(editor, composing, !composing)
    const escape = press('Escape', { isComposing: composing }, editor, !composing)
    expect(escape.defaultPrevented).toBe(false)
    expect(state.ui.settings).toBe(true)
  })

  it('lets a focused editor consume bold and Escape before the app', () => {
    actions.setSettingsOpen(true)
    editor.addEventListener('keydown', (event) => event.preventDefault())
    press('b', { metaKey: true })
    press('Escape')
    expect(state.ui.left).toBe(false)
    expect(state.ui.settings).toBe(true)
  })

  it('leaves Escape and shortcuts to native template and task dialogs even with no focused control', () => {
    actions.setSettingsOpen(true)
    actions.setOverlay('planner', true)
    const dialog = document.createElement('dialog')
    dialog.open = true
    const input = document.createElement('input')
    dialog.append(input)
    root.append(dialog)
    input.focus()

    expectNoWorkspaceShortcuts(input)
    expect(press('Escape', {}, input).defaultPrevented).toBe(false)
    input.blur()
    expect(press('Escape', {}, window).defaultPrevented).toBe(false)
    expect(dialog.open).toBe(true)
    expect(state.ui.planner).toBe(true)
    expect(state.ui.settings).toBe(true)

    dialog.open = false
    expect(press('Tab', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(actions.cycleWorkspaceTab).toHaveBeenCalledExactlyOnceWith('next')
  })

  it.each(['input', 'textarea', 'select'])(
    'isolates a settings %s without making settings modal',
    (tag) => {
      actions.setSettingsOpen(true)
      const settings = document.createElement('section')
      settings.setAttribute('role', 'dialog')
      const field = document.createElement(tag)
      settings.append(field)
      root.append(settings)
      field.focus()
      expectNoWorkspaceShortcuts(field)

      expect(press('b', { metaKey: true }).defaultPrevented).toBe(true)
      expect(state.ui.left).toBe(true)
      expect(press('Tab', { ctrlKey: true }).defaultPrevented).toBe(true)
      expect(actions.cycleWorkspaceTab).toHaveBeenCalledExactlyOnceWith('next')
      expect(state.ui.settings).toBe(true)
    },
  )

  it.each(['palette', 'switcher', 'search', 'graph'] as const)(
    'isolates %s shortcuts and closes only that overlay on Escape',
    (overlay) => {
      actions.setSettingsOpen(true)
      actions.setOverlay(overlay, true)
      const input = document.createElement('input')
      root.append(input)
      expectNoWorkspaceShortcuts(input)

      expect(press('Escape', {}, input).defaultPrevented).toBe(true)
      expect(state.ui[overlay]).toBe(false)
      expect(state.ui.settings).toBe(true)
      expect(press('Escape', { repeat: true }).defaultPrevented).toBe(false)
      expect(state.ui.settings).toBe(true)
      expect(press('Escape').defaultPrevented).toBe(true)
      expect(state.ui.settings).toBe(false)
    },
  )

  it('dismisses creator, settings, and a narrow drawer in separate steps', () => {
    state.ui.drawer = 'left'
    actions.setSettingsOpen(true)
    actions.openCreator('note', 'Projects')

    press('Escape')
    expect(state.creator).toBeNull()
    expect(state.ui.settings).toBe(true)
    expect(state.ui.drawer).toBe('left')

    press('Escape')
    expect(state.ui.settings).toBe(false)
    expect(state.ui.drawer).toBe('left')

    press('Escape')
    expect(state.ui.drawer).toBeNull()
  })

  it('dismisses floating settings before the planner and leaves wide sidebars open', () => {
    actions.toggleRight()
    actions.setOverlay('planner', true)
    actions.setSettingsOpen(true)

    press('Escape')
    expect(state.ui.settings).toBe(false)
    expect(state.ui.planner).toBe(true)

    const planner = document.createElement('section')
    planner.className = 'opal-workspace-planner'
    const input = document.createElement('input')
    planner.append(input)
    root.append(planner)
    expectNoWorkspaceShortcuts(input)
    press('Escape', {}, input)
    expect(state.ui.planner).toBe(false)
    expect(press('Escape').defaultPrevented).toBe(false)
    expect(state.ui.right).toBe(true)
  })

  it('rejects unintended modifiers without changing forward or backward tab cycling', () => {
    for (const [key, modifiers] of [
      ['w', { metaKey: true, altKey: true }],
      ['w', { metaKey: true, ctrlKey: true }],
      ['n', { metaKey: true, ctrlKey: true }],
      ['PageUp', { metaKey: true, shiftKey: true }],
      ['PageDown', { ctrlKey: true, altKey: true }],
      ['Tab', { ctrlKey: true, altKey: true }],
      ['Tab', { metaKey: true }],
      ['Tab', { shiftKey: true }],
    ] as const) {
      expect(press(key, modifiers).defaultPrevented).toBe(false)
    }
    expect(actions.closeTab).not.toHaveBeenCalled()
    expect(actions.cycleWorkspaceTab).not.toHaveBeenCalled()
    expect(state.creator).toBeNull()

    expect(press('PageUp', { metaKey: true }).defaultPrevented).toBe(true)
    expect(press('PageDown', { ctrlKey: true, repeat: true }).defaultPrevented).toBe(true)
    expect(press('Tab', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(press('Tab', { ctrlKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    expect(actions.cycleWorkspaceTab.mock.calls).toEqual([
      ['previous'],
      ['next'],
      ['next'],
      ['previous'],
    ])
  })

  it('does not re-run close, create, or reopen when the shortcut is held', () => {
    expect(press('w', { metaKey: true }).defaultPrevented).toBe(true)
    expect(press('w', { metaKey: true, repeat: true }).defaultPrevented).toBe(true)
    workspace.tab = null
    expect(press('w', { metaKey: true, repeat: true }).defaultPrevented).toBe(true)
    expect(actions.closeTab).toHaveBeenCalledExactlyOnceWith('tab-1')

    expect(press('n', { ctrlKey: true, repeat: true }).defaultPrevented).toBe(true)
    expect(state.creator).toBeNull()
    expect(press('n', { ctrlKey: true }).defaultPrevented).toBe(true)
    expect(state.creator).toEqual({ kind: 'note', folder: 'Projects' })
    press('Escape')

    expect(press('t', { metaKey: true, shiftKey: true }).defaultPrevented).toBe(true)
    expect(press('t', { metaKey: true, shiftKey: true, repeat: true }).defaultPrevented).toBe(true)
    expect(actions.reopenClosedTab).toHaveBeenCalledTimes(1)
  })
})
