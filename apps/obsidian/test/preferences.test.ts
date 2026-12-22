/// <reference types="bun" />
import { readPlannerSettings, type PlannerSettings } from '@opal/core/planner'
import { PREFERENCES_PATH, serializePreferences } from '@opal/core/preferences'
import { readTemplateSettings } from '@opal/core/templates'
import * as web from '@solidjs/web'
import { afterAll, beforeEach, expect, mock, spyOn, test, vi } from 'bun:test'
import * as host from './obsidian'

// Every test file that loads the plugin source must share this one host object.
void mock.module('obsidian', () => host)
const render = spyOn(web, 'render').mockImplementation(() => () => undefined)
const page = Object.assign(new host.El(), { documentElement: { style: {} }, body: null })
vi.stubGlobal('document', page)
vi.stubGlobal('activeDocument', page)
vi.stubGlobal('window', globalThis)

// Obsidian's settings stub drops its buttons; remember them by label.
const buttons = new Map<string, host.ButtonComponent>()
const label = spyOn(host.ButtonComponent.prototype, 'setButtonText').mockImplementation(function (
  this: host.ButtonComponent,
  text?: string,
) {
  buttons.set(String(text), this)
  return this
} as never)

afterAll(() => {
  render.mockRestore()
  label.mockRestore()
  vi.unstubAllGlobals()
})

// The plugin must load after the module mocks above, so a static import cannot work.
const { default: OpalPlugin } = await import('../src/main')

async function settle() {
  for (let turn = 0; turn < 20_000; turn++) await Promise.resolve()
}

function local() {
  const planner = readPlannerSettings(undefined)
  planner.statuses.push({ marker: '?', name: 'Local wait', status: 'on-hold', next: 'x' })
  planner.filters.push({ name: 'Local', query: 'not done', view: 'all' })
  return {
    modules: { tasks: true, folders: true },
    writing: { wordCompletion: 'note' },
    tasks: { ...planner, globalQuery: 'path does not include Templates/' },
    templates: { folder: 'Local', rules: [{ folder: 'Journal', template: 'Local/Day.md' }] },
  }
}

function shared(): { planner: PlannerSettings; source: string } {
  const planner = readPlannerSettings(undefined)
  planner.statuses.push({ marker: '!', name: 'Shipped', status: 'done', next: ' ' })
  planner.filters.push({ name: 'Ship', query: 'not done\ndue before tomorrow', view: 'upcoming' })
  const templates = readTemplateSettings({
    folder: 'Kits',
    rules: [{ folder: 'Books', template: 'Kits/Book.md' }],
  })
  return { planner, source: serializePreferences(planner, templates, null) }
}

function fixture(files: Map<string, string>) {
  const root = new host.TFolder('')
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
      adapter: {
        exists: async (path: string) => files.has(path),
        read: async (path: string) => files.get(path)!,
        process: async (path: string, update: (data: string) => string) => {
          const next = update(files.get(path)!)
          files.set(path, next)
          return next
        },
      },
      create: async (path: string, data: string) => {
        if (files.has(path)) throw new Error('File already exists.')
        files.set(path, data)
      },
    },
    workspace: {
      on: () => ({}),
      onLayoutReady: () => undefined,
      getLeavesOfType: () => [],
      detachLeavesOfType: () => undefined,
      getActiveFile: () => null,
      getActiveViewOfType: () => null,
      updateOptions: () => undefined,
      getLeaf: () => ({}),
      revealLeaf: async () => undefined,
      activeEditor: null,
    },
    metadataCache: { on: () => ({}), getCache: () => null },
    fileManager: { getNewFileParent: () => root },
  }
  return app
}

type Plugin = InstanceType<typeof OpalPlugin> & host.Plugin
interface SavedData {
  modules: unknown
  writing: unknown
  tasks: PlannerSettings
  templates: { folder: string; rules: unknown[] }
}

const files = new Map<string, string>()
async function load() {
  const plugin = new OpalPlugin(fixture(files) as never, {} as never) as Plugin
  plugin.stored = local()
  await plugin.onload()
  return plugin
}
const yes = async () => true

beforeEach(() => {
  files.clear()
  buttons.clear()
  host.notices.length = 0
})

test('saves only portable settings and never overwrites a file Opal did not write', async () => {
  const plugin = await load()
  await plugin.savePortablePreferences()
  const written = JSON.parse(files.get(PREFERENCES_PATH)!)
  expect(Object.keys(written)).toEqual(['version', 'planner', 'templates'])
  expect(written.planner.statuses.map((row: { name: string }) => row.name)).toContain('Local wait')
  expect(written.templates).toEqual(local().templates)
  expect(files.get(PREFERENCES_PATH)).not.toContain('globalQuery')

  // A second save replaces our own file.
  await plugin.savePortablePreferences()
  expect(JSON.parse(files.get(PREFERENCES_PATH)!)).toEqual(written)

  for (const foreign of ['Meeting notes, not settings', '{"theme":"dark"}', '']) {
    files.set(PREFERENCES_PATH, foreign)
    await expect(plugin.savePortablePreferences()).rejects.toThrow()
    expect(files.get(PREFERENCES_PATH)).toBe(foreign)
  }
})

test('loads a confirmed file, refreshes live settings, and keeps unrelated data', async () => {
  const plugin = await load()
  const { planner, source } = shared()
  files.set(PREFERENCES_PATH, source)
  const before = plugin.saved.length
  const message = await plugin.loadPortablePreferences(yes)
  expect(message).toBe(
    `Loaded ${planner.statuses.length} statuses, 1 saved filter and 1 template rule from ${PREFERENCES_PATH}.`,
  )
  const saved = plugin.saved.at(-1) as SavedData
  expect(plugin.saved.length).toBeGreaterThan(before)
  expect(saved.tasks.statuses).toEqual(planner.statuses)
  expect(saved.tasks.filters).toEqual(planner.filters)
  expect(saved.tasks.globalQuery).toBe('path does not include Templates/')
  expect(saved.templates).toEqual({
    folder: 'Kits',
    rules: [{ folder: 'Books', template: 'Kits/Book.md' }],
  })
  expect(saved.modules).toMatchObject({ tasks: true, folders: true })
  expect(saved.writing).toMatchObject({ wordCompletion: 'note' })
})

test('does not touch settings when declined, invalid, unsafe or missing', async () => {
  const plugin = await load()
  const original = structuredClone(plugin.saved)
  const confirm = mock(yes)
  await expect(plugin.loadPortablePreferences(confirm)).rejects.toThrow('not found')

  const { source } = shared()
  files.set(PREFERENCES_PATH, source)
  expect(await plugin.loadPortablePreferences(async () => false)).toBeNull()

  const bad = JSON.parse(source)
  bad.templates.rules[0].template = '../Secret.md'
  for (const text of [
    JSON.stringify(bad),
    JSON.stringify({ ...JSON.parse(source), version: 2 }),
    '{ truncated',
  ]) {
    files.set(PREFERENCES_PATH, text)
    await expect(plugin.loadPortablePreferences(confirm)).rejects.toThrow()
  }
  expect(confirm).not.toHaveBeenCalled()
  await settle()
  expect(plugin.saved).toEqual(original)
})

test('rolls back a load whose settings cannot be stored', async () => {
  const plugin = await load()
  files.set(PREFERENCES_PATH, shared().source)
  plugin.saveFailures = 3
  await expect(plugin.loadPortablePreferences(yes)).rejects.toThrow('could not be saved')
  await settle()
  const saved = plugin.saved.at(-1) as SavedData
  expect(saved.templates).toEqual(local().templates)
  expect(saved.tasks.statuses.map((row) => row.name)).toContain('Local wait')
  expect(saved.tasks.statuses.map((row) => row.name)).not.toContain('Shipped')
})

test('settings tab offers Save to vault and Load from vault, and reports failures', async () => {
  const plugin = await load()
  plugin.tab?.display()
  const save = buttons.get('Save to vault')!
  const loadButton = buttons.get('Load from vault')!
  expect(save).toBeDefined()
  expect(loadButton).toBeDefined()

  loadButton.click!()
  await settle()
  expect(host.notices.at(-1)).toContain('not found')

  save.click!()
  await settle()
  expect(host.notices.at(-1)).toBe(`Saved ${PREFERENCES_PATH} to the vault.`)

  files.set(PREFERENCES_PATH, 'someone else’s file')
  save.click!()
  await settle()
  expect(host.notices.at(-1)).toContain(PREFERENCES_PATH)
  expect(files.get(PREFERENCES_PATH)).toBe('someone else’s file')
})
