import { markdown } from '@codemirror/lang-markdown'
import { ensureSyntaxTree } from '@codemirror/language'
import { languages } from '@codemirror/language-data'
import { EditorState } from '@codemirror/state'
import { type MarkdownExtension, Table } from '@lezer/markdown'
import { describe, expect, it } from 'vitest'

const TABLE_DOC = `# Keyboard Shortcuts

| Action | Shortcut |
| --- | --- |
| Command palette | Ctrl/Cmd + P |
| Quick switcher | Ctrl/Cmd + O |
`

function hasTableNode(doc: string, extensions: MarkdownExtension | undefined): boolean {
  const state = EditorState.create({
    doc,
    extensions: [markdown({ codeLanguages: languages, extensions })],
  })
  const tree = ensureSyntaxTree(state, state.doc.length, 5000)
  if (!tree) throw new Error('syntax tree not ready')
  let found = false
  tree.iterate({
    enter: (node) => {
      if (node.name === 'Table') found = true
    },
  })
  return found
}

describe('live preview GFM tables', () => {
  it('parses a GFM table into a Table node when the Table extension is enabled', () => {
    expect(hasTableNode(TABLE_DOC, [Table])).toBe(true)
  })

  it('does not parse tables on the CommonMark base alone (regression guard)', () => {
    expect(hasTableNode(TABLE_DOC, undefined)).toBe(false)
  })
})
