// @vitest-environment jsdom

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { expect, it, vi } from 'vitest'
import { livePreview } from '../src/editor/livePreview'
import { markdownExtension } from '../src/editor/setup'

vi.mock('../src/store', () => ({
  getAdapter: () => null,
  getMetadata: () => null,
  openFile: vi.fn(),
  openFileAtHeading: vi.fn(),
  setOverlay: vi.fn(),
  state: { indexVersion: 0, snippets: [], settings: { modules: { tables: true } } },
  vaultTree: () => null,
}))

it('reveals the clicked empty source cell after the table moves', () => {
  const parent = document.createElement('div')
  document.body.append(parent)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: 'Intro\n\n| First | Second |\n| --- | --- |\n| 😀 |   |',
      extensions: [markdownExtension(), livePreview(() => ({ groupId: 'main', path: 'Home.md' }))],
    }),
  })
  try {
    view.dispatch({ changes: { from: 0, insert: 'Preface\n\n' } })
    const cell = view.contentDOM.querySelector<HTMLElement>('.cm-lp-table tbody td:nth-child(2)')
    if (!cell) throw new Error('Empty preview cell could not be found')
    cell.click()

    const line = view.state.doc.line(7)
    expect(view.state.selection.main.head).toBe(line.from + '| 😀 | '.length)
    expect(view.contentDOM.querySelector('.cm-lp-table')).toBeNull()
  } finally {
    view.destroy()
    parent.remove()
  }
})
