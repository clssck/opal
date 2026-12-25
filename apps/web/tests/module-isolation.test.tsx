// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { EditorView } from '@codemirror/view'
import { modules, type ModuleId } from '@opal/core/modules'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Settings } from '../src/components/Settings'
import { tabPanelDomId } from '../src/components/TabStrip'
import { getCommand, registerPlugin, runCommand } from '../src/plugins/api'
import { registerBuiltins } from '../src/plugins/builtins'
import { dataviewPlugin } from '../src/plugins/editor'
import { tablesPlugin } from '../src/plugins/tables'
import {
  getTaskPlanner,
  openFile,
  openVault,
  resetSettings,
  setTaskMarkerAt,
  showVaultSelector,
  state,
} from '../src/store'
import { HandleAdapter } from '../src/vault/handleAdapter'
import { MemoryFileSystem } from './fixtures/filesystem'

vi.mock('../src/workspace/persist', () => ({
  loadVaultSession: async () => null,
  saveVaultSession: async () => undefined,
}))
vi.mock('../src/vault/ownership', () => ({
  createVaultOwnership: (
    _vaultId: string,
    hooks: { onAcquire(signal: AbortSignal): Promise<void>; onChange?(active: boolean): void },
  ) => {
    let active = false
    let acquiring: Promise<void> | undefined
    return {
      start: vi.fn(),
      whenActive: () => {
        if (active) return Promise.resolve()
        acquiring ??= hooks.onAcquire(new AbortController().signal).then(() => {
          active = true
          hooks.onChange?.(true)
        })
        return acquiring
      },
      isActive: () => active,
      holdsLock: () => true,
      dispose: vi.fn(),
    }
  },
}))

let fs: MemoryFileSystem
let dispose: (() => void) | undefined
const task = '- [ ] Review'
const path = 'Review.md'

beforeEach(async () => {
  // Hold post-paint worker startup; these edits target the vault, not the index.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  fs = new MemoryFileSystem({ [path]: task })
  await openVault(new HandleAdapter(fs.root, 'opfs', 'Test', 'modules'))
  expect(state.gateError).toBeNull()
  await vi.waitFor(() => expect(state.discovery.phase).toBe('complete'))
  flush()
  expect([state.status, state.settings.modules.tasks, state.vaultName]).toEqual([
    'ready',
    true,
    'Test',
  ])
  expect(getTaskPlanner()).not.toBeNull()
  registerBuiltins()
  registerPlugin(dataviewPlugin)
  registerPlugin(tablesPlugin)
  dispose = render(() => <Settings />, document.body)
  flush()
})

afterEach(async () => {
  dispose?.()
  await showVaultSelector()
  resetSettings()
  vi.unstubAllGlobals()
})

// Discovery opens the vault's only note, so task edits land in its open document.
const text = () => state.session?.workspace.documents[path]?.content ?? fs.text(path)

function toggle(id: ModuleId) {
  const input = document.querySelector<HTMLInputElement>(`[aria-labelledby="module-${id}-name"]`)!
  input.click()
  flush()
}

it('keeps an in-flight task edit alive across unrelated changes and reset', async () => {
  const planner = getTaskPlanner()
  const edit = setTaskMarkerAt(path, 0, 'x', task)
  for (const { id } of modules) {
    if (id === 'tasks') continue
    toggle(id)
    expect(state.settings.modules[id]).toBe(false)
    expect(getTaskPlanner()).toBe(planner)
  }
  resetSettings()
  await edit
  expect(state.notice).toBeNull()
  expect(text()).toMatch(/^- \[x\] Review/)
})

it('cancels a pending edit across Tasks off/on and blocks new planner actions while off', async () => {
  await runCommand('opal:planner')
  expect(state.ui.planner).toBe(true)
  const stale = setTaskMarkerAt(path, 0, 'x', task)
  toggle('tasks')
  expect(state.ui.planner).toBe(false)
  await runCommand('opal:planner')
  await setTaskMarkerAt(path, 0, 'x', task)
  expect(state.ui.planner).toBe(false)
  await runCommand('opal:new-canvas')
  expect(state.creator?.kind).toBe('canvas')
  toggle('canvas')
  expect(state.creator).toBeNull()
  await runCommand('opal:new-canvas')
  expect(state.creator).toBeNull()
  toggle('tasks')
  await stale
  expect(text()).toBe(task)
  await setTaskMarkerAt(path, 0, 'x', task)
  expect(state.notice).toBeNull()
  expect(text()).toMatch(/^- \[x\] Review/)
  await runCommand('opal:planner')
  expect(state.ui.planner).toBe(true)
  expect(getCommand('opal:new-canvas')?.enabled?.()).toBe(false)
})

it.each([
  ['tables', 'opal:table-insert'],
  ['dataview', 'opal:insert-dataview'],
  ['toc', 'opal:insert-toc'],
] as const)(
  'gates %s commands against the live setting in a mounted editor',
  async (id, command) => {
    await openFile(path)
    const panel = document.createElement('div')
    panel.id = tabPanelDomId(state.activePaneId)
    const parent = document.createElement('div')
    parent.className = 'editor-cm'
    panel.append(parent)
    document.body.append(panel)
    const doc = '\n# Review'
    const view = new EditorView({ parent, doc })
    try {
      const action = getCommand(command)!
      expect(action.enabled?.()).toBe(true)
      toggle(id)
      expect(action.enabled?.()).toBe(false)
      await runCommand(command)
      expect(view.state.doc.toString()).toBe(doc)
      toggle('toolbar')
      toggle(id)
      await runCommand(command)
      expect(view.state.doc.toString()).not.toBe(doc)
    } finally {
      view.destroy()
      panel.remove()
    }
  },
)
