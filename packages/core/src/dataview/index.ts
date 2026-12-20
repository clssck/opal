import type { EditorView } from '@codemirror/view'

export * from './eval'
export * from './parse'
export * from './types'

const starter = 'TABLE file.folder AS "Folder"\nSORT file.name ASC\nLIMIT 20'

/** Leave existing Markdown untouched and select the editable DQL, not its fences. */
export function insertDataview(view: EditorView) {
  const line = view.state.doc.lineAt(view.state.selection.main.to)
  const open = (line.length ? '\n' : '') + '```opal-dataview\n'
  const anchor = line.to + open.length
  view.dispatch({
    changes: { from: line.to, insert: open + starter + '\n```\n' },
    selection: { anchor, head: anchor + starter.length },
    scrollIntoView: true,
    userEvent: 'input',
  })
  view.focus()
}
