// jsdom gives a standards-mode document like index.html; KaTeX refuses quirks mode.
// @vitest-environment jsdom

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { livePreview } from '../src/editor/livePreview'
import { markdownExtension, vaultTreeChanged } from '../src/editor/setup'
import { openFileAtHeading } from '../src/store'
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
  state: { indexVersion: 0, snippets: [], settings: { modules: { dataview: true, tables: true } } },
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

function mount(doc: string, path = 'Home.md'): EditorView {
  const parent = document.createElement('div')
  document.body.append(parent)
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor: 0 },
      extensions: [markdownExtension(), livePreview(() => ({ groupId: 'main', path }))],
    }),
  })
  return view
}

describe('live preview', () => {
  it('opens the exact vault note from a Waypoint Markdown link, including the real fragment', () => {
    const path = 'Work [R&D]/A[#^|] (100%23).md'
    const from = 'Work [R&D]/Home.md'
    tree.current = folder([from, path, 'A[#^|] (100%23).md'])
    vi.mocked(openFileAtHeading).mockClear()
    const editor = mount(
      [
        '# Home',
        '',
        String.raw`- [A\[\#\^\|\] \(100\%23\)](Work%20%5BR%26D%5D/A%5B%23%5E%7C%5D%20%28100%2523%29.md#Second%20heading)`,
        '- [Remote](https://example.com/A.md)',
        String.raw`\[Literal](Work%20%5BR%26D%5D/A%5B%23%5E%7C%5D%20%28100%2523%29.md)`,
      ].join('\n'),
      from,
    )
    const links = editor.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-wikilink')
    expect([...links].map((link) => link.textContent)).toEqual(['A[#^|] (100%23)'])
    links[0].click()
    expect(openFileAtHeading).toHaveBeenCalledExactlyOnceWith(path, 'Second heading', 'main')

    editor.dispatch({ selection: { anchor: editor.state.doc.line(3).from + 2 } })
    expect(editor.contentDOM.querySelector('.cm-lp-wikilink')).toBeNull()
  })

  it('re-resolves links when a later vault tree snapshot is published', () => {
    tree.current = folder(['Home.md'])
    const editor = mount('# Home\n\nSee [[Late]] and [[Home]].')
    const links = editor.contentDOM.getElementsByClassName('cm-lp-wikilink')
    expect([...links].map((link) => link.classList.contains('is-unresolved'))).toEqual([
      true,
      false,
    ])

    // A note discovered after the editor opened: the tree changes, the document doesn't.
    tree.current = folder(['Home.md', 'Late.md'])
    editor.dispatch({ effects: vaultTreeChanged.of(null) })
    expect([...links].map((link) => link.classList.contains('is-unresolved'))).toEqual([
      false,
      false,
    ])
  })

  it('renders block constructs only where they are real, and keeps them while typing', () => {
    tree.current = folder(['Home.md'])
    const editor = mount(
      [
        '# Home',
        '',
        '| a | b |',
        '| - | - |',
        '| 1 | 2 |',
        '',
        '> | quoted | table |',
        '> | - | - |',
        '',
        '%% hidden comment %%',
        '',
        '```js',
        'const inside = "$$not math$$"',
        '%% not a comment %%',
        '```',
        '',
        '$$x^2$$',
        '',
        '```dataview',
        'LIST',
        '```',
        '',
        'tail',
      ].join('\n'),
    )
    const check = () => {
      const dom = editor.contentDOM
      expect(dom.getElementsByClassName('cm-lp-table')).toHaveLength(1)
      expect(dom.getElementsByClassName('cm-lp-math-block')).toHaveLength(1)
      expect(dom.getElementsByClassName('cm-lp-dataview')).toHaveLength(1)
      expect(dom.textContent).not.toContain('hidden comment')
      expect(dom.textContent).toContain('not a comment')
      expect(dom.textContent).toContain('const inside')
      expect(dom.textContent).not.toContain('```js')
    }
    check()

    // Edits elsewhere must not drop or duplicate the document-wide constructs.
    editor.dispatch({ changes: { from: editor.state.doc.length, insert: ' more text' } })
    editor.dispatch({ changes: { from: 0, insert: 'x' } })
    check()
  })

  it('strips hostile markup from table and math widgets while keeping their content', () => {
    tree.current = folder(['Home.md'])
    const editor = mount(
      [
        '# Home',
        '',
        '| <img src=x onerror=alert(1)> | <a href="javascript:alert(1)">bad</a> |',
        '| - | - |',
        '| **safe** <script>alert(1)</script> | [[Home]] |',
        '',
        String.raw`$$\href{javascript:alert(1)}{x^2}$$`,
      ].join('\n'),
    )
    const dom = editor.contentDOM
    expect(dom.querySelector('script, [onerror], a[href^="javascript:"]')).toBeNull()
    expect(dom.querySelector('.cm-lp-table th a')?.textContent).toBe('bad')
    expect(dom.querySelector('.cm-lp-table td strong')?.textContent).toBe('safe')
    expect(dom.querySelector('.cm-lp-table a.internal-link')?.textContent).toBe('Home')
    expect(dom.querySelector('.cm-lp-math-block .katex')).not.toBeNull()
  })

  it('renders dataview fences by info string, fence length and termination', () => {
    tree.current = folder(['Home.md'])
    const editor = mount(
      [
        'Prose that mentions dataview and ```dataview inline.',
        '',
        '~~~DataView',
        'TABLE file.name',
        '~~~~',
        '',
        '```dataview',
        'LIST FROM "a"',
        '```',
        '',
        '```dataview',
        'LIST FROM "unterminated"',
      ].join('\n'),
    )
    const dom = editor.contentDOM
    expect(dom.getElementsByClassName('cm-lp-dataview')).toHaveLength(2)
    expect(dom.textContent).toContain('Prose that mentions dataview')
    expect(dom.textContent).not.toContain('TABLE file.name')
    expect(dom.textContent).not.toContain('LIST FROM "a"')
    expect(dom.textContent).toContain('LIST FROM "unterminated"')
  })
})
