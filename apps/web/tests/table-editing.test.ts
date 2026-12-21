// @vitest-environment happy-dom

import { autocompletion, selectedCompletion, startCompletion } from '@codemirror/autocomplete'
import { history, redo, undo } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, runScopeHandlers } from '@codemirror/view'
import { Table } from '@lezer/markdown'
import { canRunTable, isTableDraft, runTable, tableCsv, tableKeymap } from '@opal/core/tables'
import { afterEach, describe, expect, it, vi } from 'vitest'

const views: EditorView[] = []
const notify = vi.fn()
function editor(doc: string, anchor = doc.length, extra: Extension = [], enabled = () => true) {
  const view = new EditorView({
    doc,
    parent: document.body,
    selection: { anchor },
    extensions: [markdown({ extensions: [Table] }), history(), extra, tableKeymap(enabled, notify)],
  })
  views.push(view)
  return view
}

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  notify.mockClear()
})

function key(view: EditorView, key: string, shiftKey = false) {
  return runScopeHandlers(view, new KeyboardEvent('keydown', { key, shiftKey }), 'editor')
}

const inventory = '| Item | Cost |\n| :--- | ---: |\n| Lemon | 12 |\n| Lime | 2 |\n| Total | |'
const formula = '<!-- TBLFM: @>$2=sum(@I..@-1) -->'

describe('Advanced Tables in CodeMirror', () => {
  it('creates a table from a pipe, travels in both directions and exits on a blank final row', () => {
    const view = editor('Before\n\n| Item')
    expect(isTableDraft(view)).toBe(true)
    expect(key(view, 'Tab')).toBe(true)
    view.dispatch(view.state.replaceSelection('Price'))
    expect(key(view, 'Enter')).toBe(true)
    view.dispatch(view.state.replaceSelection('Pear'))
    expect(key(view, 'Tab')).toBe(true)
    view.dispatch(view.state.replaceSelection('25'))
    expect(key(view, 'Tab', true)).toBe(true)
    const { from, to } = view.state.selection.main
    expect(view.state.sliceDoc(from, to)).toBe('Pear')
    expect(key(view, 'Enter')).toBe(true)
    expect(key(view, 'Enter')).toBe(true)
    view.dispatch(view.state.replaceSelection('After'))
    expect(view.state.doc.toString()).toMatch(
      /^Before\n\n\| Item +\| Price +\|\n\| -+ \| -+ \|\n\| Pear +\| 25 +\|\nAfter$/,
    )
  })

  it('adds a table between paragraphs without overwriting prose and undoes in one step', () => {
    const view = editor('BeforeAfter', 6)
    expect(runTable(view, 'insert', notify)).toBe(true)
    expect(view.state.doc.toString()).toMatch(/^Before\n\n\| Column 1 [\s\S]+\n\nAfter$/)
    expect(canRunTable(view, 'insert')).toBe(false)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('BeforeAfter')
  })

  it('keeps table commands and later edits separate across undo, redo and branching', () => {
    const view = editor('BeforeAfter', 6)
    expect(runTable(view, 'insert', notify)).toBe(true)
    const inserted = view.state
    view.dispatch({ ...view.state.replaceSelection('Fruit'), userEvent: 'input.type' })
    const named = view.state
    expect(named.doc.line(3).text).toBe('| Fruit | Column 2 |')
    expect(runTable(view, 'column-right', notify)).toBe(true)
    const added = view.state
    expect(added.doc.line(3).text).toMatch(/^\| Fruit +\| +\| Column 2 \|$/)
    view.dispatch({ ...view.state.replaceSelection('Price'), userEvent: 'input.type' })
    const priced = view.state
    expect(priced.doc.line(3).text).toContain('Price')

    for (const state of [added, named, inserted]) {
      expect(undo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(state.doc.toString())
      expect(view.state.selection.eq(state.selection)).toBe(true)
    }
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe('BeforeAfter')
    expect(view.state.selection.main.head).toBe(6)
    for (const state of [inserted, named, added, priced]) {
      expect(redo(view)).toBe(true)
      expect(view.state.doc.toString()).toBe(state.doc.toString())
      // CodeMirror owns the caret of ordinary typing; the table commands own theirs.
      if (state === inserted || state === added) {
        expect(view.state.selection.toJSON()).toEqual(state.selection.toJSON())
      }
    }
    expect(undo(view)).toBe(true)
    view.dispatch({ ...view.state.replaceSelection('Cost'), userEvent: 'input.type' })
    expect(redo(view)).toBe(false)
    expect(view.state.doc.line(3).text).toContain('Cost')
  })

  it('calculates from a formula line, keeps the annotation and restores everything on Undo', () => {
    const doc = `${inventory}\n${formula}\n\nUnrelated | prose`
    const view = editor(doc, doc.indexOf('sum'))
    expect(key(view, 'Enter')).toBe(false)
    expect(runTable(view, 'calculate', notify)).toBe(true)
    expect(notify).not.toHaveBeenCalled()
    expect(view.state.doc.toString()).toMatch(/Total +\| +14 \|\n<!-- TBLFM:/)
    expect(view.state.doc.toString().endsWith(`${formula}\n\nUnrelated | prose`)).toBe(true)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('treats a second row of dashes as data from either side of the row', () => {
    const doc = '| Place | Count |\n| ----- | ----- |\n| Paris | 12 |\n| - | - |\n| Leeds | 8 |'
    const view = editor(doc, 2)
    const csv = 'Place,Count\r\nParis,12\r\n-,-\r\nLeeds,8\r\n'
    expect(tableCsv(view)).toBe(csv)
    view.dispatch({ selection: { anchor: doc.indexOf('Leeds') } })
    expect(runTable(view, 'format', notify)).toBe(true)
    expect(tableCsv(view)).toBe(csv)
    expect(view.state.doc.line(4).text).toBe('| -     | -     |')
  })

  it('keeps an indented total inside the same Markdown block after recalculation', () => {
    const doc = `${inventory}\n${formula}`.replace(/^/gm, '  ')
    const view = editor(doc, doc.indexOf('Lemon'))
    expect(runTable(view, 'calculate', notify)).toBe(true)
    expect(view.state.doc.line(5).text).toMatch(/^  \| Total +\| +14 \|$/)
    expect(view.state.doc.line(6).text).toBe(`  ${formula}`)
  })

  it('does not commit partial results from an invalid formula chain', () => {
    const doc = `${inventory}\n${formula}\n<!-- TBLFM: @>$4=42 -->`
    const view = editor(doc, 4)
    runTable(view, 'calculate', notify)
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('line 2'))
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('leaves the formula attached when exiting through a blank last row', () => {
    const doc = `${inventory}\n|  |  |\n${formula}`
    const view = editor(doc, inventory.length + 3)
    expect(key(view, 'Enter')).toBe(true)
    view.dispatch(view.state.replaceSelection('Outside'))
    expect(view.state.doc.toString().endsWith(`\n${formula}\nOutside`)).toBe(true)
  })

  it('quotes CSV, preserves numbers, neutralizes formulas and excludes Markdown metadata', () => {
    const view = editor('Name | Value\n--- | ---\n"A, B" | -2.50\nA\\|B | =1+1\n\nOther', 2)
    expect(tableCsv(view)).toBe(`Name,Value\r\n"""A, B""",-2.50\r\nA|B,'=1+1\r\n`)
  })

  it.each([
    'Some prose | more prose',
    '```md\n| header\n```',
    '---\ntitle: |\n  | header\n---\n',
    '    | header',
    '[[Page|Alias]]',
  ])('ignores non-table content: %s', (doc) => {
    const view = editor(doc, doc.lastIndexOf('|') + 1)
    expect(key(view, 'Tab')).toBe(false)
    expect(key(view, 'Enter')).toBe(false)
    expect(view.state.doc.toString()).toBe(doc)
  })

  it('navigates immediately while a query is pending, but defers to visible suggestions', async () => {
    const view = editor(
      '| Key',
      5,
      autocompletion({
        override: [(ctx) => ({ from: ctx.pos, options: [{ label: 'Keyboard' }] })],
      }),
    )
    startCompletion(view)
    expect(key(view, 'Tab')).toBe(true)
    expect(view.state.doc.lines).toBe(2)
    startCompletion(view)
    await vi.waitFor(() => expect(selectedCompletion(view.state)?.label).toBe('Keyboard'))
    expect(key(view, 'Tab')).toBe(false)
    expect(view.state.doc.line(1).text).toBe('| Key |     |')
  })

  it('respects disabled settings, read-only views and multi-line selections', () => {
    let enabled = false
    const view = editor(inventory, 2, autocompletion(), () => enabled)
    expect(key(view, 'Enter')).toBe(false)
    enabled = true
    expect(key(view, 'Enter')).toBe(true)
    const locked = editor(inventory, 3, EditorState.readOnly.of(true))
    expect(runTable(locked, 'column-left', notify)).toBe(false)
    const selected = editor(inventory)
    selected.dispatch({ selection: { anchor: 2, head: inventory.length } })
    expect(key(selected, 'Tab')).toBe(false)
  })
})
