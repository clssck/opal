import { CompletionContext, deleteBracketPair, insertBracket } from '@codemirror/autocomplete'
import { EditorSelection, EditorState, type TransactionSpec } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { TFolder } from '../src/types'

const { markdownTree } = vi.hoisted(() => {
  vi.stubGlobal('document', {
    documentElement: {
      style: {
        removeProperty: () => undefined,
        setProperty: () => undefined,
      },
      getAttribute: () => null,
    },
  })
  vi.stubGlobal('localStorage', {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  })

  return {
    markdownTree: {
      kind: 'folder',
      path: '',
      name: '',
      children: [
        {
          kind: 'file',
          path: 'Name.md',
          name: 'Name.md',
          basename: 'Name',
          ext: 'md',
          stat: { size: 0, mtimeMs: 0 },
        },
      ],
    } satisfies TFolder,
  }
})

vi.mock('../src/store', () => ({
  state: {},
  vaultTree: () => markdownTree,
}))

import { autoClosingBrackets } from '../src/editor/setup'
import { wikilinkCompletions } from '../src/editor/wikilink'

afterAll(() => {
  vi.unstubAllGlobals()
})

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

function acceptNameCompletion(state: EditorState) {
  const context = new CompletionContext(state, state.selection.main.head, true)
  const result = wikilinkCompletions(context)
  if (!result) throw new Error('Expected wikilink completions')

  const completion = result.options.find((option) => option.label === 'Name')
  if (!completion) throw new Error('Expected a completion for Name.md')
  if (typeof completion.apply !== 'function') {
    throw new Error('Expected the wikilink completion apply callback')
  }

  let nextState = state
  const view = {
    get state() {
      return nextState
    },
    dispatch(spec: TransactionSpec) {
      nextState = nextState.update(spec).state
    },
  }

  completion.apply(view as unknown as EditorView, completion, result.from, context.pos)
  return nextState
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

    if (!transaction) throw new Error('Expected insertBracket to handle angle brackets')
    expectDocAndCursor(transaction.state, '<>', 1)
  })

  it.each(pairs)('skips over an extension-inserted %s closer', (open, close) => {
    const paired = typeText(createState(), open)
    const skipped = typeText(paired, close)

    expectDocAndCursor(skipped, `${open}${close}`, open.length + close.length)
  })

  it.each([
    ['reuses two auto-inserted wikilink closers when accepting a completion', 0],
    ['normalizes one trailing wikilink closer when accepting a completion', 1],
    ['adds wikilink closers when accepting without trailing closers', 2],
  ] as const)('%s', (_name, removedTrailingClosers) => {
    const autoClosed = typeText(typeText(createState(), '['), '[')

    expectDocAndCursor(autoClosed, '[[]]', 2)

    const completionState = autoClosed.update({
      changes: {
        from: autoClosed.doc.length - removedTrailingClosers,
        to: autoClosed.doc.length,
      },
    }).state
    const completed = acceptNameCompletion(completionState)

    expectDocAndCursor(completed, '[[Name]]', 8)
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
