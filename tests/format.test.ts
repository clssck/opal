import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { type FormatAction, formatChange } from '../src/editor/format'

function apply(doc: string, action: FormatAction, anchor: number, head = anchor) {
  const state = EditorState.create({ doc, selection: EditorSelection.range(anchor, head) })
  return state.update(formatChange(state, action)).state
}

function expectDocAndSelection(state: EditorState, doc: string, anchor: number, head = anchor) {
  expect(state.doc.toString()).toBe(doc)
  expect(state.selection.main.anchor).toBe(anchor)
  expect(state.selection.main.head).toBe(head)
  expect(state.selection.main.from).toBe(Math.min(anchor, head))
  expect(state.selection.main.to).toBe(Math.max(anchor, head))
}

describe('formatChange', () => {
  it('wraps a selection in bold markers', () => {
    const state = apply('hello', 'bold', 0, 5)

    expectDocAndSelection(state, '**hello**', 2, 7)
  })

  it('unwraps bold markers around the selected text', () => {
    const state = apply('**hello**', 'bold', 2, 7)

    expectDocAndSelection(state, 'hello', 0, 5)
  })

  it('wraps a selection in italic markers', () => {
    const state = apply('hello', 'italic', 0, 5)

    expectDocAndSelection(state, '*hello*', 1, 6)
  })

  it('adds a heading at the requested level', () => {
    const state = apply('title', 'h2', 2)

    expectDocAndSelection(state, '## title', 5)
  })

  it('clears a heading at the same level', () => {
    const state = apply('## title', 'h2', 5)

    expectDocAndSelection(state, 'title', 2)
  })

  it('switches an existing heading to the requested level', () => {
    const state = apply('# title', 'h3', 3)

    expectDocAndSelection(state, '### title', 5)
  })

  it('adds a bullet list marker', () => {
    const state = apply('item', 'bullet', 1)

    expectDocAndSelection(state, '- item', 3)
  })

  it('removes a bullet list marker', () => {
    const state = apply('- item', 'bullet', 3)

    expectDocAndSelection(state, 'item', 1)
  })

  it('adds a bullet marker to every line the selection spans', () => {
    const state = apply('a\nb', 'bullet', 0, 3)

    expectDocAndSelection(state, '- a\n- b', 0, 7)
  })

  it('removes bullet markers from every selected line', () => {
    const state = apply('- a\n- b', 'bullet', 0, 7)

    expectDocAndSelection(state, 'a\nb', 0, 3)
  })

  it('adds bullets only to lines missing them', () => {
    const state = apply('- a\nb', 'bullet', 0, 5)

    expectDocAndSelection(state, '- a\n- b', 0, 7)
  })

  it('does not prefix the next line when the selection ends at its start', () => {
    // selection covers line 1 and its trailing newline only (to === line 2 start)
    const state = apply('a\nb', 'bullet', 0, 2)

    expect(state.doc.toString()).toBe('- a\nb')
  })

  it('adds a quote marker', () => {
    const state = apply('quote', 'quote', 2)

    expectDocAndSelection(state, '> quote', 4)
  })

  it('removes a quote marker', () => {
    const state = apply('> quote', 'quote', 4)

    expectDocAndSelection(state, 'quote', 2)
  })

  it('creates a link around selected text and selects the url', () => {
    const state = apply('text', 'link', 0, 4)

    expectDocAndSelection(state, '[text](url)', 7, 10)
  })

  it('creates an empty link with the caret in the brackets', () => {
    const state = apply('', 'link', 0)

    expectDocAndSelection(state, '[](url)', 1)
  })
})
