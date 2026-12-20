import { history, undo } from '@codemirror/commands'
import { Compartment, EditorState, Facet } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { describe, expect, it } from 'vitest'
import { EditorStateCache, reconfigureCachedEditorState } from '../src/editor/stateCache'
import { editorThemeCompartment, editorThemeForFlavor } from '../src/editor/theme'
import type { Flavor } from '../src/theme/catppuccin'

function editedState(flavor: Flavor): EditorState {
  const state = EditorState.create({
    doc: 'before',
    extensions: [history(), editorThemeCompartment.of(editorThemeForFlavor(flavor))],
  })
  return state.update({
    changes: { from: state.doc.length, insert: ' edited' },
    selection: { anchor: 13 },
    userEvent: 'input',
  }).state
}

function expectContentSelectionAndHistory(state: EditorState): void {
  expect(state.doc.toString()).toBe('before edited')
  expect(state.selection.main.anchor).toBe(13)
  let undone = state
  expect(
    undo({
      state: undone,
      dispatch: (transaction) => {
        undone = transaction.state
      },
    }),
  ).toBe(true)
  expect(undone.doc.toString()).toBe('before')
}

describe('EditorStateCache', () => {
  it('evicts only least-recent inactive history while canonical view stays external', () => {
    const cache = new EditorStateCache<{ history: string }>(2)
    const viewByTab = {
      a: { scrollTop: 12, selection: { anchor: 2, head: 4 } },
      b: { scrollTop: 30, selection: { anchor: 7, head: 7 } },
      c: { scrollTop: 55, selection: { anchor: 1, head: 3 } },
    }

    cache.put('a', 'a.md', { history: 'undo-a' }, new Set())
    cache.put('b', 'b.md', { history: 'undo-b' }, new Set())
    expect(cache.take('a', 'a.md')).toEqual({ history: 'undo-a' })
    expect(cache.put('c', 'c.md', { history: 'undo-c' }, new Set(['c']))).toEqual(['b'])

    expect(cache.take('b', 'b.md')).toBeNull()
    expect(cache.take('a', 'a.md')).toEqual({ history: 'undo-a' })
    expect(viewByTab.b).toEqual({ scrollTop: 30, selection: { anchor: 7, head: 7 } })
  })

  it('never restores history under a reused tab id for a different path', () => {
    const cache = new EditorStateCache<string>(2)
    cache.put('tab-1', 'old.md', 'old undo', new Set())
    expect(cache.take('tab-1', 'new.md')).toBeNull()
  })

  it('does not evict protected visible editors', () => {
    const cache = new EditorStateCache<string>(1)
    cache.put('visible-a', 'a.md', 'a', new Set(['visible-a']))
    cache.put('visible-b', 'b.md', 'b', new Set(['visible-a', 'visible-b']))
    expect(cache.size).toBe(2)
    expect(cache.take('visible-a', 'a.md')).toBe('a')
    expect(cache.take('visible-b', 'b.md')).toBe('b')
  })

  it('reconfigures cached compartments without losing selection or undo history', () => {
    const mode = Facet.define<string, string>({
      combine: (values) => values[0] ?? 'none',
    })
    const compartment = new Compartment()
    let cached = EditorState.create({
      doc: 'before',
      extensions: [history(), compartment.of(mode.of('source'))],
    })
    cached = cached.update({
      changes: { from: cached.doc.length, insert: ' edited' },
      selection: { anchor: 13 },
      userEvent: 'input',
    }).state

    const restored = reconfigureCachedEditorState(cached, [
      compartment.reconfigure(mode.of('live')),
    ])

    expect(restored.facet(mode)).toBe('live')
    expect(restored.selection.main.anchor).toBe(13)
    let undone = restored
    expect(
      undo({
        state: undone,
        dispatch: (transaction) => {
          undone = transaction.state
        },
      }),
    ).toBe(true)
    expect(undone.doc.toString()).toBe('before')
  })

  it.each([
    ['mocha', 'latte', false],
    ['latte', 'mocha', true],
  ] as const)(
    'updates mounted split panes and cached/restored editors from %s to %s',
    (initialFlavor, nextFlavor, expectedDark) => {
      let leftPane = editedState(initialFlavor)
      let rightPane = editedState(initialFlavor)
      const inactive = editedState(initialFlavor)
      for (const editor of [leftPane, rightPane, inactive])
        expect(editor.facet(EditorView.darkTheme)).toBe(!expectedDark)

      const cache = new EditorStateCache<EditorState>(2)
      cache.put('inactive', 'shared.md', inactive, new Set())

      const effects = [editorThemeCompartment.reconfigure(editorThemeForFlavor(nextFlavor))]
      leftPane = reconfigureCachedEditorState(leftPane, effects)
      rightPane = reconfigureCachedEditorState(rightPane, effects)
      cache.updateStates((cached) => reconfigureCachedEditorState(cached, effects))
      const restored = cache.take('inactive', 'shared.md')

      expect(restored).not.toBeNull()
      for (const editor of [leftPane, rightPane, restored as EditorState]) {
        expect(editor.facet(EditorView.darkTheme)).toBe(expectedDark)
        expectContentSelectionAndHistory(editor)
      }
    },
  )
})
