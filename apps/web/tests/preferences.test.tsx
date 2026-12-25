// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { readPlannerSettings, type PlannerSettings } from '@opal/core/planner'
import { parsePreferences, PREFERENCES_PATH, serializePreferences } from '@opal/core/preferences'
import { confirmPreferences } from '@opal/core/preferences-ui'
import { readTemplateSettings } from '@opal/core/templates'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Settings } from '../src/components/Settings'
import {
  getTaskPlanner,
  loadPreferencesFromVault,
  openVault,
  resetSettings,
  savePreferencesToVault,
  setSetting,
  showVaultSelector,
  state,
} from '../src/store'
import { HandleAdapter } from '../src/vault/handleAdapter'
import type { VaultSessionEnvelope } from '../src/workspace/types'
import { MemoryFileSystem } from './fixtures/filesystem'

const persisted = vi.hoisted(() => ({ sessions: [] as unknown[], failing: false }))
vi.mock('../src/workspace/persist', () => ({
  loadVaultSession: async () => null,
  saveVaultSession: async (_id: string, value: VaultSessionEnvelope) => {
    if (persisted.failing) throw new Error('quota exceeded')
    persisted.sessions.push(structuredClone(value))
  },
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

function shared() {
  const planner = readPlannerSettings(undefined)
  planner.statuses.push({ marker: '!', name: 'Shipped', status: 'done', next: ' ' })
  planner.filters.push({ name: 'Ship', query: 'not done\ndue before tomorrow', view: 'upcoming' })
  const templates = readTemplateSettings({
    folder: 'Kits',
    rules: [{ folder: 'Books', template: 'Kits/Book.md' }],
  })
  return { planner, templates, source: serializePreferences(planner, templates, null) }
}

beforeEach(async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  persisted.sessions.length = 0
  persisted.failing = false
  fs = new MemoryFileSystem({ 'Note.md': 'hello' })
  await openVault(new HandleAdapter(fs.root, 'opfs', 'Test', 'prefs'))
  await vi.waitFor(() => expect(state.discovery.phase).toBe('complete'))
  flush()
  expect(getTaskPlanner()).not.toBeNull()
})

afterEach(async () => {
  dispose?.()
  dispose = undefined
  persisted.failing = false
  document.body.replaceChildren()
  await showVaultSelector()
  resetSettings()
  vi.unstubAllGlobals()
})

const preferences = () => state.session!.preferences
const yes = async () => true

it('saves only portable settings and never overwrites a file Opal did not write', async () => {
  expect(await savePreferencesToVault()).toBe(`Saved ${PREFERENCES_PATH} to the vault.`)
  const written = JSON.parse(fs.text(PREFERENCES_PATH))
  expect(Object.keys(written)).toEqual(['version', 'planner', 'templates'])
  expect(written.planner.statuses).toEqual(readPlannerSettings(undefined).statuses)

  await savePreferencesToVault()
  expect(JSON.parse(fs.text(PREFERENCES_PATH))).toEqual(written)

  for (const foreign of ['Meeting notes', '{"theme":"dark"}', '']) {
    fs.putText(PREFERENCES_PATH, foreign)
    await expect(savePreferencesToVault()).rejects.toThrow()
    expect(fs.text(PREFERENCES_PATH)).toBe(foreign)
  }
})

it('loads a confirmed file into the live planner and the stored session, then persists', async () => {
  const { planner, templates, source } = shared()
  fs.putText(PREFERENCES_PATH, source)
  const planned = getTaskPlanner()!
  planned.replaceSettings({ ...planned.settings, filters: [] })
  const seen: PlannerSettings[] = []
  const stop = planned.subscribe((snapshot) => seen.push(snapshot.settings))

  const message = await loadPreferencesFromVault(yes)
  expect(message).toContain('1 saved filter and 1 template rule')
  expect(planned.settings.statuses).toEqual(planner.statuses)
  expect(planned.settings.filters).toEqual(planner.filters)
  expect(seen.at(-1)).toBe(planned.settings)
  expect(preferences().planner).toEqual(planned.settings)
  expect(preferences().templates).toEqual(templates)
  const last = persisted.sessions.at(-1) as VaultSessionEnvelope
  expect(last.preferences.templates).toEqual(templates)
  expect(last.preferences.planner?.filters).toEqual(planner.filters)
  stop()
})

it('keeps every setting when declined, invalid, unsafe, missing or unstorable', async () => {
  const confirm = vi.fn(yes)
  await expect(loadPreferencesFromVault(confirm)).rejects.toThrow('not found')

  const { source } = shared()
  fs.putText(PREFERENCES_PATH, source)
  const before = JSON.parse(JSON.stringify(preferences()))
  expect(await loadPreferencesFromVault(async () => false)).toBeNull()

  const unsafe = JSON.parse(source)
  unsafe.templates.rules[0].template = '../Secret.md'
  for (const text of [JSON.stringify(unsafe), '{ truncated', '{"version":2}']) {
    fs.putText(PREFERENCES_PATH, text)
    await expect(loadPreferencesFromVault(confirm)).rejects.toThrow()
  }
  expect(confirm).not.toHaveBeenCalled()
  expect(preferences()).toEqual(before)

  fs.putText(PREFERENCES_PATH, source)
  persisted.failing = true
  await expect(loadPreferencesFromVault(yes)).rejects.toThrow('could not store')
  expect(getTaskPlanner()!.settings).toMatchObject(readPlannerSettings(before.planner))
  expect(JSON.parse(JSON.stringify(preferences().templates ?? null))).toEqual(
    before.templates ?? null,
  )
})

it('asks before replacing settings, lists the template rules, and honors Cancel', async () => {
  const parsed = parsePreferences(shared().source)
  const accepted = confirmPreferences(document.body, parsed)
  const dialog = document.querySelector('dialog')!
  expect(dialog.textContent).toContain('1 template rule')
  expect(dialog.textContent).toContain('Books → Kits/Book.md')
  const buttons = [...dialog.querySelectorAll('button')]
  expect(buttons.map((b) => b.textContent)).toEqual(['Cancel', 'Replace settings'])
  buttons[0].click()
  expect(await accepted).toBe(false)
  expect(document.querySelector('dialog')).toBeNull()

  const again = confirmPreferences(document.body, parsed)
  document.querySelector('form')!.requestSubmit()
  expect(await again).toBe(true)
})

it('applies a loaded file while Tasks is switched off', async () => {
  const { planner, source } = shared()
  fs.putText(PREFERENCES_PATH, source)
  setSetting('modules', { ...state.settings.modules, tasks: false })
  flush()
  await loadPreferencesFromVault(yes)
  expect(preferences().planner?.statuses).toEqual(planner.statuses)
  expect(preferences().planner?.filters).toEqual(planner.filters)
})

it('offers Save to vault and Load from vault in settings and shows each outcome', async () => {
  dispose = render(() => <Settings />, document.body)
  flush()
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)!
  expect(document.body.textContent).toContain('Portable preferences')
  expect(button('Save to vault')).toBeDefined()
  expect(button('Load from vault')).toBeDefined()

  button('Load from vault').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[data-preferences-result="error"]')?.textContent).toContain(
      'not found',
    ),
  )

  button('Save to vault').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[data-preferences-result="ok"]')?.textContent).toBe(
      `Saved ${PREFERENCES_PATH} to the vault.`,
    ),
  )
  expect(fs.exists(PREFERENCES_PATH)).toBe(true)

  fs.putText(PREFERENCES_PATH, 'not ours')
  button('Save to vault').click()
  await vi.waitFor(() =>
    expect(document.querySelector('[data-preferences-result="error"]')).not.toBeNull(),
  )
  expect(fs.text(PREFERENCES_PATH)).toBe('not ours')
})
