// @vitest-environment happy-dom

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { livePreview } from '../src/editor/livePreview'
import { vaultTreeChanged } from '../src/editor/setup'
import type { TFolder } from '../src/types'

const tree = vi.hoisted(() => ({
  current: null as TFolder | null,
}))

vi.mock('../src/store', () => ({
  getAdapter: () => null,
  getMetadata: () => null,
  openFile: vi.fn(),
  openFileAtHeading: vi.fn(),
  setOverlay: vi.fn(),
  state: { indexVersion: 0, snippets: [] },
  vaultTree: () => tree.current,
}))

function folder(paths: string[]): TFolder {
  return {
    kind: 'folder',
    path: '',
    name: 'vault',
    children: paths.map((path) => ({
      kind: 'file',
      path,
      name: path,
      basename: path.replace(/\.md$/, ''),
      ext: 'md',
      stat: { size: 0, mtimeMs: 0 },
    })),
  }
}

let view: EditorView | null = null
afterEach(() => {
  view?.destroy()
  view = null
})

describe('live preview wikilinks', () => {
  it('re-resolves links when a later vault tree snapshot is published', () => {
    tree.current = folder(['Home.md'])
    const parent = document.createElement('div')
    document.body.append(parent)
    view = new EditorView({
      parent,
      state: EditorState.create({
        doc: '# Home\n\nSee [[Late]] and [[Home]].',
        selection: { anchor: 0 },
        extensions: livePreview(() => ({ groupId: 'main', path: 'Home.md' })),
      }),
    })
    const links = view.contentDOM.getElementsByClassName('cm-lp-wikilink')
    expect([...links].map((link) => link.classList.contains('is-unresolved'))).toEqual([
      true,
      false,
    ])

    // A note discovered after the editor opened: the tree changes, the document doesn't.
    tree.current = folder(['Home.md', 'Late.md'])
    view.dispatch({ effects: vaultTreeChanged.of(null) })
    expect([...links].map((link) => link.classList.contains('is-unresolved'))).toEqual([
      false,
      false,
    ])
  })
})
