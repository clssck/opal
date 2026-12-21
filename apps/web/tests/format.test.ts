// @vitest-environment happy-dom

import { history, redo, undo } from '@codemirror/commands'
import { EditorSelection, EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { activeFormats, applyFormat, type FormatAction, formatChange } from '@opal/core/format'
import MarkdownIt from 'markdown-it'
import { describe, expect, it } from 'vitest'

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

  it.each(['bold', 'italic', 'strike', 'highlight', 'wikilink'] as const)(
    'round-trips %s with odd and even trailing backslashes in either direction',
    (action) => {
      for (const count of [1, 2, 3, 4]) {
        const text = 'term' + '\\'.repeat(count)
        for (const [anchor, head] of [
          [text.length, 0],
          [0, text.length],
        ]) {
          const state = apply(text, action, anchor, head)
          expect(activeFormats(state)).toContain(action)
          expectDocAndSelection(state.update(formatChange(state, action)).state, text, anchor, head)
        }
      }
    },
  )

  it('renders the final backslash in bold and never deletes an existing escape pair', () => {
    const state = apply('term\\', 'bold', 0, 5)
    expect(new MarkdownIt().renderInline(state.doc.toString())).toBe('<strong>term\\</strong>')
    expectDocAndSelection(apply('**term\\\\**', 'bold', 2, 7), 'term\\\\', 0, 5)
  })

  it('restores escapes separately for multiple list items and selections', () => {
    const doc = '* term\\\n* next\\\\\n\nend\\'
    const state = EditorState.create({
      doc,
      selection: EditorSelection.create([
        EditorSelection.range(0, doc.indexOf('\n\n')),
        EditorSelection.range(doc.length, doc.indexOf('end')),
      ]),
      extensions: EditorState.allowMultipleSelections.of(true),
    })
    const formatted = state.update(formatChange(state, 'bold')).state
    expect(formatted.doc.toString()).toBe('* **term\\\\**\n* **next\\\\**\n\n**end\\\\**')
    expect(activeFormats(formatted)).toContain('bold')
    const restored = formatted.update(formatChange(formatted, 'bold')).state
    expect(restored.doc.toString()).toBe(doc)
    expect(restored.selection.eq(state.selection)).toBe(true)
  })

  it.each([
    ['literal ] bracket', 'literal ] bracket'],
    ['literal [ bracket', 'literal [ bracket'],
    ['[one] and ] two', '[one] and ] two'],
    ['escaped \\] already', 'escaped ] already'],
    ['term\\', 'term\\'],
    ['a\\\\]b', 'a\\]b'],
  ])('links %s without splitting the label and selects only the URL', (body, label) => {
    const state = apply(body, 'link', body.length, 0)
    const { from, to } = state.selection.main
    expect(state.doc.sliceString(from, to)).toBe('url')
    expect(new MarkdownIt().renderInline(state.doc.toString())).toBe(`<a href="url">${label}</a>`)
  })

  it.each([
    ['* nested', '* **nested**'],
    ['- first\n+ second', '- **first**\n+ **second**'],
    ['1. main\n   * nested', '1. **main**\n   * **nested**'],
    ['9) one\n10) two', '9) **one**\n10) **two**'],
    ['- [x] done\n- [ ] open', '- [x] **done**\n- [ ] **open**'],
    ['> * quoted', '> * **quoted**'],
  ])('keeps list structure when toggling bold on %s', (body, formatted) => {
    const state = apply(body, 'bold', body.length, 0)
    expectDocAndSelection(state, formatted, formatted.length, 0)
    expect(activeFormats(state)).toContain('bold')
    const rendered = new MarkdownIt().render(formatted)
    expect(rendered).toContain('<li>')
    expect(rendered).toContain('<strong>')
    expectDocAndSelection(state.update(formatChange(state, 'bold')).state, body, body.length, 0)
  })

  it('creates a link around selected text and selects the url', () => {
    const state = apply('text', 'link', 0, 4)

    expectDocAndSelection(state, '[text](url)', 7, 10)
  })

  it('creates an empty link with the caret in the brackets', () => {
    const state = apply('', 'link', 0)

    expectDocAndSelection(state, '[](url)', 1)
  })

  it('adds and removes italic inside bold without losing bold or reversing the selection', () => {
    const state = apply('**hello**', 'italic', 7, 2)
    expectDocAndSelection(state, '***hello***', 8, 3)
    expect(activeFormats(state)).toEqual(new Set(['bold', 'italic']))

    const restored = state.update(formatChange(state, 'italic')).state
    expectDocAndSelection(restored, '**hello**', 7, 2)
    expect(activeFormats(restored)).toEqual(new Set(['bold']))
  })

  it.each([
    ['bold', '**'],
    ['italic', '*'],
    ['strike', '~~'],
    ['highlight', '=='],
  ] as const)('retains existing %s inside a larger selection', (action, marker) => {
    const span = `${marker}b${marker}`
    for (const body of [`a ${span} c`, `${span} c`, `a ${span}`, `${span} and ${span}`]) {
      for (const [anchor, head] of [
        [body.length, 0],
        [0, body.length],
      ]) {
        const state = apply(body, action, anchor, head)
        expect(state.doc.toString()).toBe(marker + body + marker)
        expect(activeFormats(state)).toEqual(new Set([action]))
        expectDocAndSelection(state.update(formatChange(state, action)).state, body, anchor, head)
      }
    }
  })

  it.each(['bold', 'italic', 'strike', 'highlight'] as const)(
    'does not stack %s markers on whitespace-only selections',
    (action) => {
      for (const body of [' ', ' \t\n ', '\n']) {
        const state = apply(body, action, 0, body.length)
        expectDocAndSelection(state, body, 0, body.length)
        expectDocAndSelection(state.update(formatChange(state, action)).state, body, 0, body.length)
      }
    },
  )

  it.each([
    ['__underscore__', 'bold', 'underscore'],
    ['_underscore_', 'italic', 'underscore'],
    ['>no space', 'quote', 'no space'],
    ['>\ttab', 'quote', 'tab'],
  ] as const)('recognizes and clears %s', (doc, action, plain) => {
    const state = EditorState.create({ doc, selection: { anchor: 3 } })
    expect(activeFormats(state)).toContain(action)
    expect(state.update(formatChange(state, action)).state.doc.toString()).toBe(plain)
  })

  it('does not interpret underscores inside identifiers as emphasis', () => {
    expectDocAndSelection(apply('one_two_three', 'italic', 4, 7), 'one_*two*_three', 5, 8)
  })

  it('formats paragraphs separately and preserves soft breaks and a backwards selection', () => {
    const doc = 'row one\n\nrow two\ncontinued\n \n\nrow three'
    const formatted = '**row one**\n\n**row two\ncontinued**\n \n\n**row three**'
    const state = apply(doc, 'bold', doc.length, 0)
    expectDocAndSelection(state, formatted, formatted.length, 0)
    expect(activeFormats(state)).toContain('bold')
    expectDocAndSelection(state.update(formatChange(state, 'bold')).state, doc, doc.length, 0)
  })

  it('only adds missing emphasis across partially formatted paragraphs', () => {
    const doc = '**first**\n\nsecond'
    const state = EditorState.create({ doc, selection: { anchor: 0, head: doc.length } })
    expect(activeFormats(state)).not.toContain('bold')
    expect(state.update(formatChange(state, 'bold')).state.doc.toString()).toBe(
      '**first**\n\n**second**',
    )
  })

  it('leaves adjacent bold text untouched when only the preceding space is selected', () => {
    const doc = ' **word**'
    const state = apply(doc, 'bold', 0, 1)
    expectDocAndSelection(state, doc, 0, 1)
    expect(activeFormats(state)).toEqual(new Set())
  })

  it('unwraps the outer emphasis without removing its inner italic span', () => {
    const state = apply('**a *b* c**', 'bold', 5)
    expectDocAndSelection(state, 'a *b* c', 3)
    expect(activeFormats(state)).toEqual(new Set(['italic']))
  })

  it.each([0, 8])('toggles empty italic next to bold without damaging it, at %i', (caret) => {
    const doc = '**bold**'
    const state = apply(doc, 'italic', caret)
    expectDocAndSelection(state, `${doc.slice(0, caret)}**${doc.slice(caret)}`, caret + 1)

    const restored = state.update(formatChange(state, 'italic')).state
    expectDocAndSelection(restored, doc, caret)
  })

  it('round-trips surrounding whitespace and the backwards selection when toggling bold', () => {
    const state = apply(' blue ', 'bold', 6, 0)
    expectDocAndSelection(state, ' **blue** ', 10, 0)

    const restored = state.update(formatChange(state, 'bold')).state
    expectDocAndSelection(restored, ' blue ', 6, 0)
  })

  it.each([
    ['a `` b', '```a `` b```', 3, 9],
    ['`', '`` ` ``', 3, 4],
  ] as const)('uses an unambiguous inline code fence for %s', (body, wrapped, from, to) => {
    const state = apply(body, 'code', 0, body.length)
    expectDocAndSelection(state, wrapped, from, to)
    expect(activeFormats(state)).toEqual(new Set(['code']))

    const restored = state.update(formatChange(state, 'code')).state
    expectDocAndSelection(restored, body, 0, body.length)
  })

  it('round-trips a long selection made entirely of backticks', () => {
    const body = '`'.repeat(20_000)
    const fence = `\`${body}`
    const state = apply(body, 'code', 0, body.length)
    expectDocAndSelection(
      state,
      `${fence} ${body} ${fence}`,
      fence.length + 1,
      fence.length + 1 + body.length,
    )

    const restored = state.update(formatChange(state, 'code')).state
    expectDocAndSelection(restored, body, 0, body.length)
  })

  it('keeps emphasis markers within backticks literal in the active state', () => {
    const state = EditorState.create({ doc: '`**literal**`', selection: { anchor: 2 } })
    expect(activeFormats(state)).toEqual(new Set(['code']))
  })

  it('wraps highlight before the trailing newline and removes it without touching the next line', () => {
    const state = apply('sample\nnext', 'highlight', 7, 0)
    expectDocAndSelection(state, '==sample==\nnext', 8, 2)

    const restored = state.update(formatChange(state, 'highlight')).state
    expectDocAndSelection(restored, 'sample\nnext', 6, 0)
  })

  it('adds a wikilink and toggles it back to its target text', () => {
    const state = apply('A note', 'wikilink', 0, 6)
    expectDocAndSelection(state, '[[A note]]', 2, 8)
    expect(activeFormats(state)).toEqual(new Set(['wikilink']))

    const restored = state.update(formatChange(state, 'wikilink')).state
    expectDocAndSelection(restored, 'A note', 0, 6)
  })

  it('toggles prefixes once per line while preserving distinct carets', () => {
    const state = EditorState.create({
      doc: 'alpha',
      selection: EditorSelection.create([EditorSelection.cursor(1), EditorSelection.cursor(3)], 1),
      extensions: EditorState.allowMultipleSelections.of(true),
    })
    const updated = state.update(formatChange(state, 'bullet')).state
    expectDocAndSelection(updated, '- alpha', 5)
    expect(updated.selection.ranges.map(({ head }) => head)).toEqual([3, 5])
  })

  it('unwraps one inline span only once even when it contains two carets', () => {
    const state = EditorState.create({
      doc: '**alpha**',
      selection: EditorSelection.create([EditorSelection.cursor(3), EditorSelection.cursor(5)], 1),
      extensions: EditorState.allowMultipleSelections.of(true),
    })
    const updated = state.update(formatChange(state, 'bold')).state
    expectDocAndSelection(updated, 'alpha', 3)
    expect(updated.selection.ranges.map(({ head }) => head)).toEqual([1, 3])
  })

  it('numbers contiguous list lines independently at each nesting depth', () => {
    const doc = '  - first\n  8. second\n    third\n  fourth\nnext'
    const numbered = '  1. first\n  2. second\n    1. third\n  3. fourth\nnext'
    const state = apply(doc, 'numbered', doc.indexOf('next'), 0)
    expectDocAndSelection(state, numbered, numbered.indexOf('next'), 0)
    expect(activeFormats(state)).toEqual(new Set(['numbered']))

    const cleared = '  first\n  second\n    third\n  fourth\nnext'
    const restored = state.update(formatChange(state, 'numbered')).state
    expectDocAndSelection(restored, cleared, cleared.indexOf('next'), 0)
  })

  it('preserves completed tasks and replaces existing list markers in mixed selections', () => {
    const doc = '  - [x] done\n  * [X] complete\n  7. next\n  - later'
    const state = apply(doc, 'task', 0, doc.length)
    const tasks = '  - [x] done\n  * [X] complete\n  - [ ] next\n  - [ ] later'
    expectDocAndSelection(state, tasks, 0, tasks.length)
    expect(activeFormats(state)).toEqual(new Set(['task']))

    const cleared = '  done\n  complete\n  next\n  later'
    const restored = state.update(formatChange(state, 'task')).state
    expectDocAndSelection(restored, cleared, 0, cleared.length)
  })

  it('only reports formatting shared by every selection', () => {
    const state = EditorState.create({
      doc: '- ***both***\n- **bold**',
      selection: EditorSelection.create([EditorSelection.cursor(7), EditorSelection.cursor(19)]),
      extensions: EditorState.allowMultipleSelections.of(true),
    })
    expect(activeFormats(state)).toEqual(new Set(['bold', 'bullet']))
  })
})

describe('applyFormat', () => {
  it('keeps format commands and later edits as separate undo and redo steps', () => {
    const view = new EditorView({ doc: 'start ', selection: { anchor: 6 }, extensions: history() })
    try {
      applyFormat(view, 'bold')
      view.dispatch({ ...view.state.replaceSelection('bold'), userEvent: 'input.type' })
      expectDocAndSelection(view.state, 'start **bold**', 12)
      expect(undo(view)).toBe(true)
      expectDocAndSelection(view.state, 'start ****', 8)
      expect(undo(view)).toBe(true)
      expectDocAndSelection(view.state, 'start ', 6)
      expect(redo(view)).toBe(true)
      expectDocAndSelection(view.state, 'start ****', 8)
      expect(redo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('start **bold**')
    } finally {
      view.destroy()
    }
  })

  it.each(['bold', 'italic', 'strike', 'highlight'] as const)(
    'toggles %s off cleanly after undo and redo of text ending in an odd backslash run',
    (action) => {
      const text = 'term\\'
      const view = new EditorView({
        doc: text,
        selection: EditorSelection.range(0, text.length),
        extensions: history(),
      })
      try {
        applyFormat(view, action)
        const formatted = view.state.doc.toString()
        expect(undo(view)).toBe(true)
        expect(view.state.doc.toString()).toBe(text)
        expect(redo(view)).toBe(true)
        expect(view.state.doc.toString()).toBe(formatted)
        applyFormat(view, action)
        expect(view.state.doc.toString()).toBe(text)
      } finally {
        view.destroy()
      }
    },
  )

  it('removes only generated escapes after undo and redo of a mixed selection', () => {
    const text = 'first\\\nsecond\\\\'
    const view = new EditorView({
      doc: text,
      selection: EditorSelection.create([
        EditorSelection.range(0, 6),
        EditorSelection.range(text.length, 7),
      ]),
      extensions: [history(), EditorState.allowMultipleSelections.of(true)],
    })
    try {
      applyFormat(view, 'bold')
      const marked = '**first\\\\**\n**second\\\\**'
      expect(view.state.doc.toString()).toBe(marked)
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(text)
      expect(redo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(marked)
      applyFormat(view, 'bold')
      expect(view.state.doc.toString()).toBe(text)
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(marked)
      applyFormat(view, 'bold')
      expect(view.state.doc.toString()).toBe(text)
    } finally {
      view.destroy()
    }
  })

  it('undoes a multiline action in one step and restores the backwards selection', () => {
    const view = new EditorView({
      doc: 'first\nsecond',
      selection: EditorSelection.range(12, 0),
      extensions: history(),
    })
    try {
      applyFormat(view, 'numbered')
      expectDocAndSelection(view.state, '1. first\n2. second', 18, 0)
      expect(undo(view)).toBe(true)
      expectDocAndSelection(view.state, 'first\nsecond', 12, 0)
    } finally {
      view.destroy()
    }
  })

  it.each([EditorState.readOnly.of(true), EditorView.editable.of(false)])(
    'does not edit a read-only or noneditable view (%#)',
    (extensions) => {
      const view = new EditorView({ doc: 'note', selection: { anchor: 2 }, extensions })
      try {
        applyFormat(view, 'bold')
        expectDocAndSelection(view.state, 'note', 2)
      } finally {
        view.destroy()
      }
    },
  )
})
