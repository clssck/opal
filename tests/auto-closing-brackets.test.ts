import { deleteBracketPair, insertBracket } from '@codemirror/autocomplete'
import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  Object.defineProperties(globalThis, {
    document: {
      configurable: true,
      value: {
        documentElement: {
          style: {
            removeProperty: () => undefined,
            setProperty: () => undefined,
          },
          getAttribute: () => null,
        },
      },
    },
    localStorage: {
      configurable: true,
      value: {
        getItem: () => null,
        setItem: () => undefined,
        removeItem: () => undefined,
      },
    },
  })
})

import { autoClosingBrackets } from '../src/editor/setup'

const pairs = [
  ['(', ')'],
  ['[', ']'],
  ['{', '}'],
  ['<', '>'],
] as const

function createState(doc = '', position = 0) {
  return EditorState.create({
    doc,
    selection: EditorSelection.cursor(position),
    extensions: [autoClosingBrackets],
  })
}

function typeText(state: EditorState, text: string) {
  const bracketTransaction = insertBracket(state, text)

  if (bracketTransaction) {
    return bracketTransaction.state
  }

  return state.update(state.replaceSelection(text), { userEvent: 'input.type' }).state
}

function expectDocAndCursor(state: EditorState, doc: string, position: number) {
  expect(state.doc.toString()).toBe(doc)
  expect(state.selection.main.anchor).toBe(position)
  expect(state.selection.main.head).toBe(position)
}

describe('autoClosingBrackets', () => {
  it.each(pairs)('auto-closes %s with the caret between the pair', (open, close) => {
    const state = typeText(createState(), open)

    expectDocAndCursor(state, `${open}${close}`, open.length)
  })

  it('does not auto-close quotes', () => {
    const state = typeText(createState(), '"')

    expectDocAndCursor(state, '"', 1)
  })

  it('auto-closes angle brackets ahead of competing language data', () => {
    const state = EditorState.create({
      selection: EditorSelection.cursor(0),
      extensions: [
        EditorState.languageData.of(() => [{ closeBrackets: { brackets: ['(', '[', '{'] } }]),
        autoClosingBrackets,
      ],
    })

    const transaction = insertBracket(state, '<')

    expect(transaction).not.toBeNull()
    expectDocAndCursor(transaction!.state, '<>', 1)
  })

  it.each(pairs)('skips over an extension-inserted %s closer', (open, close) => {
    const paired = typeText(createState(), open)
    const skipped = typeText(paired, close)

    expectDocAndCursor(skipped, `${open}${close}`, open.length + close.length)
  })

  it('deletes both brackets when backspacing between an auto-inserted pair', () => {
    let state = typeText(createState(), '<')

    const handled = deleteBracketPair({
      state,
      dispatch: (transaction) => {
        state = transaction.state
      },
    })

    expect(handled).toBe(true)
    expectDocAndCursor(state, '', 0)
  })
})
