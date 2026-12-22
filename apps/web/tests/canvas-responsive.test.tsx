// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { emptyCanvas, parseCanvas } from '@opal/canvas-ui/file'
import { render } from '@solidjs/web'
import { createSignal, flush, Loading } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { PaneLayout } from '../src/components/PaneLayout'

const path = 'Map.opalcanvas'
const tab = { id: 'tab', path }
const board = { content: emptyCanvas(), revision: 0, savedRevision: 0, path }
vi.mock('../src/store', () => ({
  state: {
    activePaneId: 'main',
    settings: { modules: { canvas: true }, tabWidthMode: 'dynamic' },
    session: {
      vaultId: 'canvas-resize',
      workspace: { layout: { kind: 'pane', groupId: 'main' }, groups: [{ id: 'main' }] },
    },
  },
  paneTabs: () => [tab],
  activeTab: () => tab,
  activePath: () => path,
  activeDocument: () => board,
  documentForPath: () => board,
  getAdapter: () => null,
  setDocContent: (_path: string, value: string) => {
    board.content = value
    board.revision++
    return true
  },
}))

it('keeps canvas edits undoable across responsive changes without taking focus', async () => {
  // The DOM fixture has no GPU or raster surface. Run editor transactions before paint.
  const frames = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation(() => 0)
  const [narrow, setNarrow] = createSignal(false)
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(
    () => (
      <Loading fallback={null}>
        <PaneLayout narrow={narrow} />
      </Loading>
    ),
    root,
  )
  try {
    const stage = () => root.querySelector<HTMLElement>('[role="application"]')
    await vi.waitFor(() => expect(stage()).toBeTruthy(), { timeout: 5000 })
    const target = stage()!
    const more = root.querySelector<HTMLButtonElement>('button[title="More tools"]')!
    const menu = root.querySelector<HTMLElement>('.opal-canvas [role="menu"]')!
    const icons = menu.querySelector<HTMLButtonElement>('button[title="Icons"]')!
    expect(menu.hidden).toBe(true)
    more.focus()
    more.click()
    expect(document.activeElement).toBe(icons)
    expect(menu.hidden).toBe(false)
    setNarrow(true)
    flush()
    expect(document.activeElement).toBe(icons)
    icons.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    expect(document.activeElement).toBe(more)
    expect(menu.hidden).toBe(true)
    setNarrow(false)
    flush()
    target.focus()
    const clipboardData = new DataTransfer()
    clipboardData.setData('text/plain', 'Plan the launch')
    target.dispatchEvent(
      new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }),
    )
    await Promise.resolve()
    flush()
    expect(parseCanvas(board.content).elements).toHaveLength(1)
    for (const compact of [true, false]) {
      setNarrow(compact)
      flush()
      expect(document.activeElement).toBe(target)
      expect(stage()).toBe(target)
    }
    const undo = root.querySelector<HTMLButtonElement>('button[title="Undo"]')!
    expect(undo.disabled).toBe(false)
    undo.click()
    await Promise.resolve()
    expect(parseCanvas(board.content).elements).toHaveLength(0)
    root.querySelector<HTMLButtonElement>('button[title="Redo"]')!.click()
    await Promise.resolve()
    expect(parseCanvas(board.content).elements).toHaveLength(1)
  } finally {
    dispose()
    root.remove()
    frames.mockRestore()
  }
})
