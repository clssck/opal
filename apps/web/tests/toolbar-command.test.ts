// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tabPanelDomId } from '../src/components/TabStrip'
import { overlayFocusTracker } from '../src/components/ui/overlayFocus'
import { getCommand, runCommand } from '../src/plugins/api'
import { registerBuiltins } from '../src/plugins/builtins'

const active = vi.hoisted(() => ({
  state: {
    status: 'ready',
    activePaneId: 'target',
    editorMutationFrozen: false,
    mode: 'live',
    settings: { modules: { toolbar: true } },
    ui: { planner: false },
  },
}))

vi.mock('../src/store', () => ({
  state: active.state,
  activePath: () => 'Note.md',
  notify: vi.fn(),
  insertTemplate: vi.fn(),
  configureFolderTemplates: vi.fn(),
  rebuildWaypointMembership: vi.fn(),
}))

const id = 'opal:focus-editing-toolbar'
let fixture: HTMLDivElement

function pane(paneId: string, labels: string[], tabbable = 0) {
  const panel = document.createElement('div')
  panel.id = tabPanelDomId(paneId)
  const editor = document.createElement('div')
  editor.className = 'editor'
  const toolbar = document.createElement('div')
  toolbar.className = 'editor-toolbar'
  const buttons = labels.map((label, index) => {
    const button = document.createElement('button')
    button.setAttribute('aria-label', label)
    button.tabIndex = index === tabbable ? 0 : -1
    toolbar.append(button)
    return button
  })
  editor.append(toolbar)
  panel.append(editor)
  fixture.append(panel)
  return buttons
}

beforeEach(() => {
  active.state.status = 'ready'
  active.state.activePaneId = 'target'
  active.state.editorMutationFrozen = false
  active.state.settings.modules.toolbar = true
  active.state.ui.planner = false
  fixture = document.createElement('div')
  document.body.append(fixture)
  registerBuiltins()
})

afterEach(() => {
  fixture.remove()
  vi.useRealTimers()
})

describe('Focus editing toolbar', () => {
  it('focuses the active pane tab stop and hands palette focus over to it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const [, other] = pane('other', ['Heading 1', 'Bold'], 1)
    const [, tabStop] = pane('target', ['Heading 1', 'Bold'], 1)
    const palette = document.createElement('input')
    fixture.append(palette)
    other.focus()
    overlayFocusTracker.enter()
    palette.focus()
    overlayFocusTracker.exit()

    expect(getCommand(id)?.name).toBe('Focus editing toolbar')
    await runCommand(id)
    vi.advanceTimersByTime(0)

    expect(document.activeElement).toBe(tabStop)
  })

  it('stays usable while edits are frozen, because zoom still works', async () => {
    active.state.editorMutationFrozen = true
    const [format, zoom] = pane('target', ['Heading 1', 'Decrease font size'], 1)
    format.disabled = true
    expect(getCommand(id)?.enabled?.()).toBe(true)
    await runCommand(id)
    expect(document.activeElement).toBe(zoom)
    zoom.disabled = true
    expect(getCommand(id)?.enabled?.()).toBe(false)
  })

  it.each([
    [
      'disabled toolbar module',
      () => {
        active.state.settings.modules.toolbar = false
      },
    ],
    [
      'planner',
      () => {
        active.state.ui.planner = true
      },
    ],
    [
      'vault not ready',
      () => {
        active.state.status = 'loading'
      },
    ],
    [
      'another pane without a toolbar',
      () => {
        active.state.activePaneId = 'missing'
      },
    ],
  ] as const)('is unavailable with %s and does not move focus', async (_label, block) => {
    const [button] = pane('target', ['Heading 1'])
    const outside = document.createElement('input')
    fixture.append(outside)
    outside.focus()
    expect(getCommand(id)?.enabled?.()).toBe(true)
    block()
    expect(getCommand(id)?.enabled?.()).toBe(false)
    await runCommand(id)
    expect(document.activeElement).toBe(outside)
    expect(document.activeElement).not.toBe(button)
  })
})
