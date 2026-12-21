// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../src/components/Settings'
import { parseStoredSettings } from '../src/settings'
import {
  dismissNotice,
  flushPendingSaveAsync,
  openFile,
  openSnippetsFile,
  openVault,
  resetSettings,
  setDocContent,
  setSetting,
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
    hooks: { onAcquire(): Promise<void>; onChange?(active: boolean): void },
  ) => {
    let active = false
    let acquiring: Promise<void> | undefined
    return {
      start: vi.fn(),
      whenActive: () => {
        if (active) return Promise.resolve()
        acquiring ??= hooks.onAcquire().then(() => {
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

const path = 'snippets.yaml'
let fs: MemoryFileSystem
let dispose: (() => void) | undefined

beforeEach(async () => {
  vi.stubGlobal('requestAnimationFrame', () => 0)
  fs = new MemoryFileSystem({ [path]: 'btw: by the way\n' })
  await openVault(new HandleAdapter(fs.root, 'opfs', 'Test', 'snippets-file'))
  expect(state.gateError).toBeNull()
  await vi.waitFor(() => expect(state.discovery.phase).toBe('complete'))
  await vi.waitFor(() => expect(state.snippets.map((s) => s.trigger)).toEqual(['btw']))
})

afterEach(async () => {
  dispose?.()
  dispose = undefined
  await showVaultSelector()
  resetSettings()
  vi.unstubAllGlobals()
})

function field() {
  return document.querySelector<HTMLInputElement>('input[aria-label="Snippets file"]')!
}

function type(value: string) {
  const input = field()
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  flush()
}

function openButton() {
  return [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'Open snippets file',
  )!
}

async function saveRaw(content: string) {
  await openFile(path, { preview: false })
  expect(setDocContent(path, content)).toBe(true)
  expect(await flushPendingSaveAsync()).toBe(true)
  expect(fs.text(path)).toBe(content)
}

describe('snippets file path', () => {
  it('keeps the saved path and explains why an unusable path is not applied', () => {
    dispose = render(() => <Settings />, document.body)
    flush()

    for (const bad of [
      'notes.txt',
      '/abs/snippets.yaml',
      '../up/snippets.yaml',
      'a//b.yaml',
      'dir/',
    ]) {
      type(bad)
      expect(state.settings.snippetsPath).toBe(path)
      expect(field().value).toBe(bad)
      expect(field().getAttribute('aria-invalid')).toBe('true')
      expect(document.getElementById('snippets-file-error')?.getAttribute('role')).toBe('alert')
      expect(field().getAttribute('aria-describedby')).toBe('snippets-file-error')
      expect(openButton().disabled).toBe(true)
    }

    type('notes/my.snippets.yml')
    expect(state.settings.snippetsPath).toBe('notes/my.snippets.yml')
    expect(field().hasAttribute('aria-invalid')).toBe(false)
    expect(document.getElementById('snippets-file-error')).toBeNull()
    expect(openButton().disabled).toBe(false)

    type('')
    expect(state.settings.snippetsPath).toBe('')
    expect(openButton().disabled).toBe(false)
  })

  it('drops an invalid draft when settings are reset', () => {
    dispose = render(() => <Settings />, document.body)
    flush()
    type('notes.txt')
    expect(field().getAttribute('aria-invalid')).toBe('true')
    ;[...document.querySelectorAll('button')]
      .find((button) => button.textContent === 'Reset to defaults')!
      .click()
    flush()
    expect(state.settings.snippetsPath).toBe(path)
    expect(field().value).toBe(path)
    expect(field().hasAttribute('aria-invalid')).toBe(false)
  })

  it('never reads or creates a file for a configured path that is not a YAML file', async () => {
    setSetting('snippetsPath', 'not-snippets.txt')
    await vi.waitFor(() => expect(state.snippets).toEqual([]))
    await openSnippetsFile()
    expect(fs.exists('not-snippets.txt')).toBe(false)
    expect(state.notice).toContain('.yaml')
  })

  it('disables snippets for an unusable stored path and trims a usable one', () => {
    expect(parseStoredSettings({ snippetsPath: 'notes.txt' }).snippetsPath).toBe('')
    expect(parseStoredSettings({ snippetsPath: '.hidden/snippets.yaml' }).snippetsPath).toBe('')
    expect(parseStoredSettings({ snippetsPath: 'C:\\snippets.yaml' }).snippetsPath).toBe('')
    expect(parseStoredSettings({ snippetsPath: ' notes/s.yaml ' }).snippetsPath).toBe(
      'notes/s.yaml',
    )
    expect(parseStoredSettings({ snippetsPath: 7 }).snippetsPath).toBe(path)
  })
})

describe('saving a snippets file with errors', () => {
  it('keeps the user text, activates only valid entries and says why once', async () => {
    const broken = 'btw: by the way\nbroken: "unterminated'
    await saveRaw(broken)
    await vi.waitFor(() => expect(state.notice).toContain('snippets.yaml:'))
    expect(state.snippets).toEqual([])
    expect(state.notice).toContain('Invalid entries are not used')

    dismissNotice()
    await saveRaw('a: first\na: second')
    await vi.waitFor(() => expect(state.notice).toContain('duplicated mapping key (2:1)'))

    // The same complaint while typing on does not raise another notice.
    dismissNotice()
    await saveRaw('a: first\na: third')
    await vi.waitFor(() => expect(state.snippets).toEqual([{ trigger: 'a', expansion: 'third' }]))
    expect(state.notice).toBeNull()

    // A fixed file activates and clears the complaint.
    await saveRaw('a: first\nb: second\n')
    await vi.waitFor(() => expect(state.snippets.map((s) => s.trigger)).toEqual(['a', 'b']))
    expect(state.notice).toBeNull()
  })
})
