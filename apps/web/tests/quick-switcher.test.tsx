// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { createSignal, flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { QuickSwitcher } from '../src/components/QuickSwitcher'
import { openFile, vaultTree } from '../src/store'
import type { TFile, TFolder } from '../src/types'

vi.mock('../src/store', () => ({ vaultTree: vi.fn(), openFile: vi.fn(), closeOverlays: vi.fn() }))

function vault(paths: string[]): TFolder {
  const children = paths.map((path): TFile => {
    const name = path.slice(path.lastIndexOf('/') + 1)
    const dot = name.lastIndexOf('.')
    return {
      kind: 'file',
      path,
      name,
      basename: name.slice(0, dot),
      ext: name.slice(dot + 1),
      stat: { size: 0, mtimeMs: 0 },
    }
  })
  return { kind: 'folder', name: 'vault', path: '', children }
}

it('keeps duplicate names distinct, finds files beyond the initial list and drops stale paths', () => {
  const [tree, updateTree] = createSignal(
    vault([
      'Archive/Plan.md',
      'Current/Plan.md',
      'Current/Plan.png',
      ...Array.from({ length: 110 }, (_, i) => `Notes/Entry ${i}.md`),
    ]),
  )
  vi.mocked(vaultTree).mockImplementation(tree)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <QuickSwitcher />, root)
  try {
    flush()
    const input = document.querySelector<HTMLInputElement>('[role=combobox]')!
    const matches = () =>
      Array.from(
        document.querySelectorAll('[role=option] .ov-item-sub'),
        (item) => item.textContent,
      )
    expect(matches()).toHaveLength(100)
    input.value = 'Plan'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    flush()
    expect(matches().sort()).toEqual(['Archive/Plan.md', 'Current/Plan.md'])
    updateTree(vault(['Current/Plan.opalcanvas', 'Current/Plan.png']))
    flush()
    expect(matches()).toEqual(['Current/Plan.opalcanvas'])
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(openFile).toHaveBeenCalledExactlyOnceWith('Current/Plan.opalcanvas')
  } finally {
    dispose()
    root.remove()
  }
})
