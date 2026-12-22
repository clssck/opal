/// <reference types="bun" />
import { modules, type ModuleId } from '@opal/core/modules'
import { TaskPlanner } from '@opal/core/planner'
import * as web from '@solidjs/web'
import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test, vi } from 'bun:test'
import * as host from './obsidian'

// Every test file that loads the plugin source must share this one host object.
void mock.module('obsidian', () => host)
const solid = { live: 0 }
const render = spyOn(web, 'render').mockImplementation(() => {
  solid.live++
  return () => {
    solid.live--
  }
})
// CodeMirror's view reads document.documentElement.style when it loads.
const page = Object.assign(new host.El(), { documentElement: { style: {} }, body: null })
vi.stubGlobal('document', page)
vi.stubGlobal('activeDocument', page)
vi.stubGlobal('window', globalThis)

afterAll(() => {
  render.mockRestore()
  vi.unstubAllGlobals()
})

// The plugin must load after the module mocks above, so a static import cannot work.
const { default: OpalPlugin } = await import('../src/main')

interface SavedData {
  modules: Record<string, boolean>
  writing: unknown
}

/** Let queued promise continuations, including chained settings writes, finish. */
async function settle() {
  for (let turn = 0; turn < 20_000; turn++) await Promise.resolve()
}

interface Leaf {
  setViewState(state: unknown): Promise<void>
}

function fixture() {
  const root = new host.TFolder('')
  const note = new host.TFile('Notes/Today.md')
  const opened: unknown[] = []
  const created: string[] = []
  const creates: Array<(file: host.TFile) => void> = []
  const layoutReady: Array<() => void> = []
  const windows = new Map<string, (win: { doc: EventTarget }) => void>()
  let optionUpdates = 0
  let toolbarPane: host.MarkdownView | null = null
  const leaf: Leaf = {
    setViewState: async (state) => {
      opened.push(state)
    },
  }
  const app = {
    vault: {
      on: () => ({}),
      offref: () => undefined,
      getFiles: () => [],
      getMarkdownFiles: () => [],
      getAllFolders: () => [root],
      getRoot: () => root,
      getFileByPath: () => null,
      getAbstractFileByPath: () => null,
      adapter: { exists: async () => false },
      create: (path: string) => {
        created.push(path)
        return new Promise<host.TFile>((resolve) => creates.push(resolve))
      },
    },
    workspace: {
      on: (name: string, handler: (win: { doc: EventTarget }) => void) => {
        if (name === 'window-open' || name === 'window-close') windows.set(name, handler)
        return {}
      },
      onLayoutReady: (callback: () => void) => layoutReady.push(callback),
      getLeavesOfType: () => [],
      detachLeavesOfType: () => undefined,
      getActiveFile: () => null,
      getActiveViewOfType: () => toolbarPane,
      updateOptions: () => {
        optionUpdates++
      },
      getLeaf: () => leaf,
      revealLeaf: async () => undefined,
      activeEditor: null,
    },
    metadataCache: { on: () => ({}), getCache: () => null },
    fileManager: { getNewFileParent: () => root },
  }
  return {
    app,
    note,
    opened,
    created,
    creates,
    layoutReady,
    windows,
    optionUpdates: () => optionUpdates,
    focusableToolbar() {
      const pane = new host.MarkdownView() as host.MarkdownView & Record<string, unknown>
      pane.getMode = () => 'source'
      pane.contentEl = { querySelector: () => ({ focus() {} }) }
      toolbarPane = pane
    },
  }
}

type Plugin = InstanceType<typeof OpalPlugin> & host.Plugin
const loaded: Plugin[] = []
afterEach(() => {
  for (const plugin of loaded.splice(0)) plugin.disable()
})

async function load(saved?: unknown) {
  const f = fixture()
  const plugin = new OpalPlugin(f.app as never, {} as never) as Plugin
  loaded.push(plugin)
  plugin.stored = saved
  await plugin.onload()
  for (const ready of f.layoutReady) ready()
  host.toggles.length = 0
  plugin.tab?.display()
  const controls = new Map(host.toggles.map((toggle) => [toggle.name, toggle]))
  const toggle = (id: ModuleId, value: boolean) => {
    const name = modules.find((module) => module.id === id)!.name
    controls.get(name)!.change(value)
  }
  return { f, plugin, toggle }
}

const editor = {}
function allowed(plugin: Plugin, id: string, file: host.TFile | null) {
  const command = plugin.commands.get(id)!
  const run = command.checkCallback
    ? command.checkCallback(true)
    : command.editorCheckCallback!(true, editor, { file })
  return run === true
}

// Commands that can answer true in this host, by owning module.
const observable: Partial<Record<ModuleId, string[]>> = {
  canvas: ['create-canvas', 'open-canvas'],
  tasks: ['open-tasks', 'open-focus'],
  folders: [
    'new-project-folder',
    'new-note-from-template',
    'open-folder-note',
    'configure-templates',
    'rebuild-waypoints',
  ],
  toc: ['insert-toc'],
  toolbar: ['focus-editing-toolbar'],
}
// Editor-bound commands never answer true without a live pane. Disabled or not,
// they must never claim the action.
const editorBound: Partial<Record<ModuleId, string[]>> = {
  tables: ['table-source-mode', 'table-insert'],
  dataview: ['insert-dataview'],
  tasks: ['toggle-task-status', 'edit-task'],
  folders: ['update-waypoint', 'insert-template'],
}

function expectMatches(plugin: Plugin, note: host.TFile, enabled: Record<ModuleId, boolean>) {
  for (const [id, commands] of Object.entries(observable) as Array<[ModuleId, string[]]>) {
    for (const command of commands) {
      expect(allowed(plugin, command, note), `${command} while ${id}=${enabled[id]}`).toBe(
        enabled[id],
      )
    }
  }
  for (const [id, commands] of Object.entries(editorBound) as Array<[ModuleId, string[]]>) {
    for (const command of commands) {
      if (!plugin.commands.has(command)) continue
      expect(allowed(plugin, command, note), `${command} while ${id}`).toBe(false)
    }
  }
}

beforeEach(() => {
  host.notices.length = 0
  host.FuzzySuggestModal.instances.length = 0
  solid.live = 0
})

test('each module is independently disabled and restored, even through a random toggle storm', async () => {
  const { f, plugin, toggle } = await load()
  f.focusableToolbar()
  const state = Object.fromEntries(modules.map(({ id }) => [id, true])) as Record<ModuleId, boolean>
  expectMatches(plugin, f.note, state)
  for (const { id } of modules) {
    toggle(id, false)
    state[id] = false
    expectMatches(plugin, f.note, state)
    toggle(id, true)
    state[id] = true
    expectMatches(plugin, f.note, state)
  }

  let seed = 7
  const next = (limit: number) => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed % limit
  }
  for (let step = 0; step < 400; step++) {
    const { id } = modules[next(modules.length)]
    state[id] = !state[id]
    toggle(id, state[id])
    expectMatches(plugin, f.note, state)
  }
  await settle()
  const saved = plugin.saved.at(-1) as SavedData
  expect(saved.modules).toEqual(state)
})

test('a settings write failure does not stop later toggles from persisting', async () => {
  const { plugin, toggle } = await load({ writing: { wordCompletion: 'note' } })
  plugin.saveFailures = 1
  toggle('canvas', false)
  toggle('diagrams', false)
  await settle()
  expect(host.notices).toEqual(['Could not save your Opal settings.'])
  const saved = plugin.saved.at(-1) as SavedData
  expect(saved.modules).toMatchObject({ canvas: false, diagrams: false, toc: true })
  expect(saved.writing).toMatchObject({ wordCompletion: 'note' })
})

test('toolbar refreshes only when a toggle changes what the toolbar shows', async () => {
  const { f, toggle } = await load()
  const base = f.optionUpdates()
  for (const id of ['canvas', 'diagrams', 'dataview', 'tasks', 'folders', 'toc'] as const) {
    toggle(id, false)
    toggle(id, true)
  }
  expect(f.optionUpdates()).toBe(base)
  toggle('tables', false)
  expect(f.optionUpdates()).toBe(base + 1)
  toggle('toolbar', false)
  expect(f.optionUpdates()).toBe(base + 2)
  toggle('tables', true)
  expect(f.optionUpdates()).toBe(base + 2)
  toggle('toolbar', true)
  expect(f.optionUpdates()).toBe(base + 3)
})

test('disabling Canvas closes the picker and blocks pending creation, which can resume', async () => {
  const { f, plugin, toggle } = await load()
  const ribbon = plugin.ribbons.find((item) => item.title === 'Open Opal canvas')!
  ribbon.click()
  const [picker] = host.FuzzySuggestModal.instances
  expect(picker.isOpen).toBe(true)
  ribbon.click()
  expect(host.FuzzySuggestModal.instances).toHaveLength(1)

  toggle('canvas', false)
  expect(picker.isOpen).toBe(false)
  expect(ribbon.el.shown).toBe(false)
  picker.onChooseItem(null)
  ribbon.click()
  plugin.commands.get('open-canvas')!.checkCallback!(false)
  await Promise.resolve()
  expect(f.created).toEqual([])
  expect(host.FuzzySuggestModal.instances).toHaveLength(1)

  toggle('canvas', true)
  expect(ribbon.el.shown).toBe(true)
  plugin.commands.get('create-canvas')!.checkCallback!(false)
  await Promise.resolve()
  expect(f.created).toEqual(['Untitled canvas.opalcanvas'])

  // A file already being created is not undone, but disabling stops it opening.
  toggle('canvas', false)
  f.creates[0](new host.TFile('Untitled canvas.opalcanvas'))
  await settle()
  expect(f.opened).toEqual([])
  expect(host.notices).toEqual([])
})

test('diagram blocks fall back to source and re-render only while they are mounted', async () => {
  const { plugin, toggle } = await load()
  const render = plugin.codeBlocks.get('opal-mermaid')!
  const mount = () => {
    const el = new host.El()
    const children: host.MarkdownRenderChild[] = []
    render('graph TD\nA-->B', el, {
      addChild: (child: host.MarkdownRenderChild) => children.push(child),
    })
    return { el, block: children[0] }
  }
  const first = mount()
  const second = mount()
  expect(solid.live).toBe(2)
  expect(first.el.classes.has('opal-diagram')).toBe(true)

  toggle('diagrams', false)
  expect(solid.live).toBe(0)
  expect(first.el.classes.has('opal-diagram')).toBe(false)
  expect(second.el.children.at(0)?.children.at(0)?.text).toBe('graph TD\nA-->B')

  second.block.unload()
  toggle('diagrams', true)
  expect(solid.live).toBe(1)
  expect(second.el.classes.has('opal-diagram')).toBe(false)

  toggle('diagrams', false)
  toggle('diagrams', true)
  toggle('canvas', false)
  expect(solid.live).toBe(1)
  plugin.onunload()
  expect(solid.live).toBe(0)
  expect(first.el.classes.has('opal-diagram')).toBe(false)
})

// The permissive host element lacks the queries a fence uses to restore focus.
class FenceEl extends host.El {
  contains() {
    return false
  }

  querySelectorAll() {
    return []
  }
}

function mountFence(
  plugin: Plugin,
  language: string,
  source: string,
  sourcePath = 'Notes/Today.md',
) {
  const el = new FenceEl()
  const children: host.MarkdownRenderChild[] = []
  plugin.codeBlocks.get(language)!(source, el, {
    sourcePath,
    addChild: (child: host.MarkdownRenderChild) => children.push(child),
  })
  return { el, block: children[0] }
}
const showsSource = (el: host.El, source: string) =>
  el.children.at(0)?.children.at(0)?.text === source

test('opal-tasks stays native beside the Tasks plugin while tasks yields, and both follow the module', async () => {
  const { f, plugin, toggle } = await load()
  const queries = { live: 0 }
  const query = spyOn(TaskPlanner.prototype, 'query').mockImplementation(() => {
    queries.live++
    return () => {
      queries.live--
    }
  })
  const source = 'not done\ndue today'
  const native = mountFence(plugin, 'tasks', source)
  const explicit = mountFence(plugin, 'opal-tasks', source)
  expect(showsSource(native.el, source)).toBe(false)
  expect(showsSource(explicit.el, source)).toBe(false)
  expect(queries.live).toBe(2)

  toggle('tasks', false)
  expect(queries.live).toBe(0)
  expect(showsSource(native.el, source)).toBe(true)
  expect(showsSource(explicit.el, source)).toBe(true)
  toggle('tasks', true)
  expect(showsSource(explicit.el, source)).toBe(false)

  // Blocks opened while the original Tasks plugin is installed.
  ;(f.app as Record<string, unknown>).plugins = {
    enabledPlugins: new Set(['obsidian-tasks-plugin']),
  }
  const yielded = mountFence(plugin, 'tasks', source)
  const alongside = mountFence(plugin, 'opal-tasks', source)
  expect(showsSource(yielded.el, source)).toBe(true)
  expect(showsSource(alongside.el, source)).toBe(false)
  expect(queries.live).toBe(3)
  toggle('tasks', false)
  expect(showsSource(alongside.el, source)).toBe(true)
  toggle('tasks', true)
  expect(showsSource(alongside.el, source)).toBe(false)
  expect(showsSource(yielded.el, source)).toBe(true)

  // Unloading a block disposes its query and stops it following the module.
  // The first `tasks` fence also yielded when the toggle refreshed it.
  alongside.block.unload()
  expect(queries.live).toBe(1)
  toggle('tasks', false)
  expect(showsSource(alongside.el, source)).toBe(false)
  query.mockRestore()
})

test('Dataview releases mounted render children even when disabled before plugin unload', async () => {
  const { plugin, toggle } = await load()
  toggle('dataview', false)
  const closed = mountFence(plugin, 'dataview', 'LIST')
  const open = mountFence(plugin, 'opal-dataview', 'TABLE file.name')
  const released: string[] = []
  closed.block.register(() => released.push('closed'))
  open.block.register(() => released.push('open'))
  closed.block.unload()
  expect(released).toEqual(['closed'])
  plugin.onunload()
  plugin.disable()
  expect(released).toEqual(['closed', 'open'])
  expect(showsSource(open.el, 'TABLE file.name')).toBe(true)
})

test('folder click listeners are released per popout and on plugin unload', async () => {
  const { f, plugin, toggle } = await load()
  const popout = () => {
    const doc = new EventTarget()
    const listeners = new Set<EventListenerOrEventListenerObject>()
    doc.addEventListener = (_, handler) => {
      if (handler) listeners.add(handler)
    }
    doc.removeEventListener = (_, handler) => {
      if (handler) listeners.delete(handler)
    }
    f.windows.get('window-open')!({ doc })
    return { doc, listeners }
  }
  const first = popout()
  const second = popout()
  expect(first.listeners.size).toBe(1)
  toggle('folders', false)
  f.windows.get('window-close')!(first)
  toggle('folders', true)
  expect(first.listeners.size).toBe(0)
  expect(second.listeners.size).toBe(1)
  plugin.onunload()
  plugin.disable()
  expect(second.listeners.size).toBe(0)
})

test('toc fences are registered and fall back to source with the module', async () => {
  const { plugin, toggle } = await load()
  expect(plugin.codeBlocks.has('toc')).toBe(true)
  const { el, block } = mountFence(plugin, 'toc', 'toc')
  expect(showsSource(el, 'toc')).toBe(false)
  toggle('toc', false)
  expect(showsSource(el, 'toc')).toBe(true)
  toggle('toc', true)
  expect(showsSource(el, 'toc')).toBe(false)
  block.unload()
  toggle('toc', false)
  expect(showsSource(el, 'toc')).toBe(false)
})

test('plugin unload closes the picker and keeps a disabled-by-unload plugin inert', async () => {
  const { f, plugin } = await load()
  plugin.ribbons.find((item) => item.title === 'Open Opal canvas')!.click()
  const [picker] = host.FuzzySuggestModal.instances
  plugin.onunload()
  plugin.disable()
  expect(picker.isOpen).toBe(false)
  expect(allowed(plugin, 'open-tasks', f.note)).toBe(false)
  expect(allowed(plugin, 'open-focus', f.note)).toBe(false)
  expect(allowed(plugin, 'new-project-folder', f.note)).toBe(false)
  expect(allowed(plugin, 'insert-toc', f.note)).toBe(false)
})
