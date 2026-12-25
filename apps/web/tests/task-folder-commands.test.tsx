// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { EditorView } from '@codemirror/view'
import { render } from '@solidjs/web'
import { flush, Show } from 'solid-js'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { CommandPalette } from '../src/components/CommandPalette'
import { EditorPane } from '../src/components/EditorPane'
import { tabPanelDomId } from '../src/components/TabStrip'
import { getCommand, runCommand } from '../src/plugins/api'
import { registerBuiltins } from '../src/plugins/builtins'
import {
  activePath,
  getTaskPlanner,
  openFile,
  openVault,
  resetSettings,
  setMode,
  setOverlay,
  setSetting,
  showVaultSelector,
  state,
} from '../src/store'
import { HandleAdapter } from '../src/vault/handleAdapter'
import { MemoryFileSystem, type MemoryTree } from './fixtures/filesystem'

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

const note = [
  '- [ ] Water plants 🔁 every week 📅 2030-01-07',
  '```',
  '- [ ] fenced',
  '```',
  'plain line',
  '- [?] ignored',
].join('\n')
const path = 'Plans/Note.md'
const plans = { Plans: { 'Note.md': note } }

let fs: MemoryFileSystem
let dispose: (() => void) | undefined

async function open(files: MemoryTree, file: string) {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  fs = new MemoryFileSystem(files)
  await openVault(new HandleAdapter(fs.root, 'opfs', 'Test', 'commands'))
  await vi.waitFor(() => expect(state.discovery.phase).toBe('complete'))
  expect(await openFile(file)).toBe(true)
  // Only vault startup is held back; the editor and overlays need real frames.
  vi.unstubAllGlobals()
  flush()
}

beforeEach(() => {
  registerBuiltins()
})

afterEach(async () => {
  dispose?.()
  dispose = undefined
  document.body.replaceChildren()
  await showVaultSelector()
  resetSettings()
})

async function mountEditor(): Promise<EditorView> {
  dispose = render(
    () => (
      <>
        <div id={tabPanelDomId(state.activePaneId)}>
          <EditorPane group={state.activePaneId} />
        </div>
        <Show when={state.ui.palette}>
          <CommandPalette />
        </Show>
      </>
    ),
    document.body,
  )
  let view: EditorView | null = null
  await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>('.cm-editor')
    view = element && EditorView.findFromDOM(element)
    expect(view?.state.doc.length).toBeGreaterThan(0)
  })
  assert(view)
  return view
}

function caretOn(view: EditorView, text: string) {
  const at = view.state.doc.toString().indexOf(text) + text.length
  view.dispatch({ selection: { anchor: at } })
}

async function pick(name: string) {
  setOverlay('palette', true)
  flush()
  await vi.waitFor(() => expect(document.querySelector('[role="combobox"]')).not.toBeNull())
  const option = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((row) =>
    row.textContent?.includes(name),
  )
  assert(option, `palette offers ${name}`)
  option.click()
}

describe('task commands', () => {
  it('toggles the recurring task at the caret from the palette and returns to the editor', async () => {
    await open(plans, path)
    const view = await mountEditor()
    caretOn(view, 'Water plants')
    view.focus()
    await pick('Toggle task status at cursor')

    await vi.waitFor(() => expect(view.state.doc.toString()).toMatch(/- \[x\] Water plants .*✅/))
    expect(view.state.doc.toString()).toMatch(/- \[ \] Water plants .*📅 2030-01-14/)
    await vi.waitFor(() => expect(document.activeElement).toBe(view.contentDOM))
  })

  it('opens the planner editor for the caret task, keeping unsaved text', async () => {
    await open(plans, path)
    const view = await mountEditor()
    view.dispatch({ changes: { from: view.state.doc.length, insert: '\nunsaved line' } })
    caretOn(view, 'Water plants')
    await pick('Edit task at cursor')

    await vi.waitFor(() => expect(document.querySelector('dialog.op-dialog')).not.toBeNull())
    const dialog = document.querySelector<HTMLDialogElement>('dialog.op-dialog')
    assert(dialog)
    expect(document.querySelector('[role="combobox"]')).toBeNull()
    expect(dialog.textContent).toContain(`${path}:1`)
    const priority = dialog.querySelector<HTMLSelectElement>('select[name="priority"]')
    assert(priority)
    priority.value = 'high'
    dialog.querySelector('form')?.requestSubmit()

    await vi.waitFor(() => expect(view.state.doc.line(1).text).toContain('⏫'))
    expect(view.state.doc.toString()).toContain('unsaved line')
    // The dialog opened from the editor, so closing it leaves focus there.
    expect(document.activeElement).toBe(view.contentDOM)
  })

  it('is offered only for a toggleable task in an editable pane', async () => {
    await open(plans, path)
    const view = await mountEditor()
    const offered = () =>
      ['opal:edit-task', 'opal:toggle-task-status'].map((id) => getCommand(id)?.enabled?.())
    const planner = getTaskPlanner()
    assert(planner)
    planner.replaceSettings({
      statuses: [
        ...planner.settings.statuses,
        { marker: '?', name: 'Note', status: 'non-task', next: ' ' },
      ],
      filters: planner.settings.filters,
    })

    caretOn(view, 'Water plants')
    expect(offered()).toEqual([true, true])
    for (const text of ['fenced', 'plain line', 'ignored']) {
      caretOn(view, text)
      expect(offered()).toEqual([false, false])
    }
    await runCommand('opal:toggle-task-status')
    expect(view.state.doc.toString()).toBe(note)

    caretOn(view, 'Water plants')
    setSetting('modules', { ...state.settings.modules, tasks: false })
    flush()
    expect(offered()).toEqual([false, false])
    setSetting('modules', { ...state.settings.modules, tasks: true })
    setMode('read')
    flush()
    expect(offered()).toEqual([false, false])
  })
})

describe('current folder note command', () => {
  const name = 'Open or create the current folder note'

  it.each([
    [
      'creates a folder note named after the folder',
      { Plans: { 'a.md': 'a' } },
      'Plans/a.md',
      'Plans/Plans.md',
    ],
    ['creates index.md at the vault root', { 'a.md': 'a' }, 'a.md', 'index.md'],
  ])('%s', async (_case, files: MemoryTree, from, home) => {
    await open(files, from)
    await mountEditor()
    expect(fs.exists(home)).toBe(false)
    await pick(name)

    await vi.waitFor(() => expect(activePath()).toBe(home))
    expect(fs.text(home)).not.toBe('')
  })

  it('opens an existing index.md home without rewriting it', async () => {
    await open({ Plans: { 'a.md': 'a', 'index.md': 'home' } }, 'Plans/a.md')
    await mountEditor()
    await pick(name)

    await vi.waitFor(() => expect(activePath()).toBe('Plans/index.md'))
    expect(fs.text('Plans/index.md')).toBe('home')
    expect(fs.exists('Plans/Plans.md')).toBe(false)
  })

  it('is unavailable while the folders module is off', async () => {
    await open({ Plans: { 'a.md': 'a' } }, 'Plans/a.md')
    setSetting('modules', { ...state.settings.modules, folders: false })
    flush()
    expect(getCommand('opal:open-folder-note')?.enabled?.()).toBe(false)
    await runCommand('opal:open-folder-note')
    expect(fs.exists('Plans/Plans.md')).toBe(false)
  })
})
