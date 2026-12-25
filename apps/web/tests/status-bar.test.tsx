// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { createStore, flush } from 'solid-js'
import { expect, it, vi } from 'vitest'
import { StatusBar } from '../src/components/StatusBar'

const [state, update] = createStore({
  active: true,
  index: { done: true, total: 1, oversized: 0 },
  mode: 'live',
  saveStatus: {} as Record<string, string>,
  note: { path: 'Plan.md', content: 'Notes', revision: 1, savedRevision: 0 },
})
vi.mock('../src/store', () => ({
  get state() {
    return state
  },
  activeDocument: () => state.note,
  setMode: (id: string) =>
    update((draft) => {
      draft.mode = id
    }),
}))

it('keeps a single view-mode tab stop without switching editors while browsing modes', () => {
  const root = document.createElement('div')
  document.body.append(root)
  const dispose = render(() => <StatusBar />, root)
  try {
    flush()
    const buttons = [...root.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')]
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, 0, -1])
    buttons[1].focus()
    buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    flush()
    expect(document.activeElement).toBe(buttons[2])
    expect(buttons.map((button) => button.tabIndex)).toEqual([-1, -1, 0])
    expect(state.mode).toBe('live')
    buttons[2].click()
    flush()
    expect(state.mode).toBe('read')
    expect(root.textContent).toContain('Unsaved')
    for (const [phase, label] of [
      ['saving', 'Saving…'],
      ['failed', 'Save failed'],
    ]) {
      update((draft) => {
        draft.saveStatus['Plan.md'] = phase
      })
      flush()
      expect(root.textContent).toContain(label)
    }
    update((draft) => {
      draft.note.savedRevision = 1
      delete draft.saveStatus['Plan.md']
      draft.index.oversized = 2
    })
    flush()
    expect(root.textContent).toContain('Saved')
    expect(root.textContent).toContain('2 notes too large to index')
  } finally {
    dispose()
    root.remove()
  }
})
