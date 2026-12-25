// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { DEFAULT_SNIPPETS_TEMPLATE } from '@opal/core/snippets'
import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Settings } from '../src/components/Settings'
import { parseStoredSettings } from '../src/settings'
import {
  dismissNotice,
  documentForPath,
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

describe('editing the snippets file in Settings', () => {
  const button = (name: string) =>
    [...document.querySelectorAll('button')].find((item) => item.textContent === name)
  const draft = () =>
    document.querySelector<HTMLTextAreaElement>('textarea[aria-label="YAML substitutions"]')
  const alertText = () => document.querySelector('.settings-snippet [role="alert"]')?.textContent

  async function edit() {
    button('Edit')!.click()
    await vi.waitFor(() => expect(draft()).not.toBeNull())
    return draft()!
  }

  function mount() {
    dispose = render(() => <Settings />, document.body)
    flush()
  }

  it('saves valid YAML, activates it and returns focus to Edit', async () => {
    mount()
    const input = await edit()
    expect(input.value).toBe('btw: by the way\n')
    await vi.waitFor(() => expect(document.activeElement).toBe(input))

    input.value = 'omw: on my way\n'
    button('Save')!.click()
    await vi.waitFor(() => expect(draft()).toBeNull())
    expect(fs.text(path)).toBe('omw: on my way\n')
    await vi.waitFor(() => expect(state.snippets.map((s) => s.trigger)).toEqual(['omw']))
    expect(document.activeElement).toBe(button('Edit'))
  })

  it('keeps an invalid draft and writes nothing', async () => {
    mount()
    const input = await edit()
    input.value = 'broken: "unterminated'
    button('Save')!.click()
    flush()
    expect(alertText()).toContain('Use a YAML map of letters')
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.value).toBe('broken: "unterminated')
    expect(input.readOnly).toBe(false)
    expect(document.activeElement).toBe(input)
    expect(fs.text(path)).toBe('btw: by the way\n')
  })

  it('cancels with Escape without closing Settings or writing', async () => {
    mount()
    const input = await edit()
    input.value = 'omw: on my way\n'
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    input.dispatchEvent(escape)
    flush()
    expect(escape.defaultPrevented).toBe(true)
    expect(draft()).toBeNull()
    expect(document.activeElement).toBe(button('Edit'))
    expect(fs.text(path)).toBe('btw: by the way\n')
  })

  it('creates a missing file, and its folders, from the template', async () => {
    setSetting('snippetsPath', 'Writing/new.yml')
    mount()
    const input = await edit()
    expect(input.value).toBe(DEFAULT_SNIPPETS_TEMPLATE)
    expect(fs.exists('Writing')).toBe(false)
    button('Create')!.click()
    await vi.waitFor(() => expect(draft()).toBeNull())
    expect(fs.text('Writing/new.yml')).toBe(DEFAULT_SNIPPETS_TEMPLATE)
  })

  it.each([
    ['changed', () => fs.putText(path, 'new: outside edit\n'), 'new: outside edit\n'],
    ['deleted', () => fs.remove(path), null],
  ])('does not overwrite a file %s on disk and keeps the draft', async (_, mutate, disk) => {
    mount()
    const input = await edit()
    mutate()
    input.value = 'omw: on my way\n'
    button('Save')!.click()
    await vi.waitFor(() => expect(alertText()).toContain('Could not save'))
    expect(input.value).toBe('omw: on my way\n')
    expect(input.readOnly).toBe(true)
    expect(button('Save')!.disabled).toBe(true)
    expect(button('Cancel')!.disabled).toBe(false)
    if (disk === null) expect(fs.exists(path)).toBe(false)
    else expect(fs.text(path)).toBe(disk)
  })

  it('does not replace a file created while the draft was open', async () => {
    setSetting('snippetsPath', 'other.yaml')
    mount()
    await edit()
    fs.putText('other.yaml', 'a: theirs\n')
    button('Create')!.click()
    await vi.waitFor(() => expect(alertText()).toContain('Could not save'))
    expect(fs.text('other.yaml')).toBe('a: theirs\n')
  })

  it('does not save over unsaved edits in a raw tab', async () => {
    mount()
    const input = await edit()
    await openFile(path, { preview: false })
    expect(setDocContent(path, 'tab: typed in the tab\n')).toBe(true)
    input.value = 'omw: on my way\n'
    button('Save')!.click()
    await vi.waitFor(() => expect(alertText()).toContain('Could not save'))
    expect(await flushPendingSaveAsync()).toBe(true)
    expect(fs.text(path)).toBe('tab: typed in the tab\n')
  })

  it('refreshes a clean raw tab after saving', async () => {
    await openFile(path, { preview: false })
    mount()
    const input = await edit()
    input.value = 'omw: on my way\n'
    button('Save')!.click()
    await vi.waitFor(() => expect(draft()).toBeNull())
    expect(documentForPath(path)?.content).toBe('omw: on my way\n')
    expect(documentForPath(path)?.conflict).toBeNull()
  })

  it('never writes into a vault opened after the draft', async () => {
    mount()
    const input = await edit()
    const other = new MemoryFileSystem({ [path]: 'btw: by the way\n' })
    await openVault(new HandleAdapter(other.root, 'opfs', 'Other', 'snippets-other'))
    await vi.waitFor(() => expect(state.discovery.phase).toBe('complete'))
    input.value = 'omw: on my way\n'
    button('Save')!.click()
    await vi.waitFor(() => expect(alertText()).toContain('Could not save'))
    expect(other.text(path)).toBe('btw: by the way\n')
    expect(fs.text(path)).toBe('btw: by the way\n')
    expect(input.value).toBe('omw: on my way\n')
  })

  it('reports a file that cannot be read instead of offering to create it', async () => {
    fs.remove(path)
    await fs.root.getDirectoryHandle(path, { create: true })
    mount()
    button('Edit')!.click()
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('Could not open the snippets file.'),
    )
    expect(draft()).toBeNull()
    expect(button('Edit')!.disabled).toBe(false)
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
