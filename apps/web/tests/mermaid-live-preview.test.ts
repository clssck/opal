// @vitest-environment jsdom

import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { livePreview } from '../src/editor/livePreview'
import { diagramsConfigurationChanged, markdownExtension } from '../src/editor/setup'

const settings = vi.hoisted(() => ({ modules: { diagrams: true } as Record<string, boolean> }))

vi.mock('../src/store', () => ({
  getAdapter: () => null,
  getMetadata: () => null,
  openFile: vi.fn(),
  openFileAtHeading: vi.fn(),
  setOverlay: vi.fn(),
  state: { indexVersion: 0, snippets: [], settings },
  vaultTree: () => null,
}))

let view: EditorView | null = null
let parent: HTMLElement | null = null

afterEach(() => {
  view?.destroy()
  parent?.remove()
  view = null
  parent = null
  settings.modules.diagrams = true
})

function mount(doc: string, anchor = doc.length): EditorView {
  parent = document.createElement('div')
  document.body.append(parent)
  view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor },
      extensions: [markdownExtension(), livePreview(() => ({ groupId: 'main', path: 'Home.md' }))],
    }),
  })
  return view
}

function diagrams(editor: EditorView): HTMLElement[] {
  return [...editor.contentDOM.querySelectorAll<HTMLElement>('.cm-lp-mermaid')]
}

async function rendered(editor: EditorView, count: number): Promise<HTMLImageElement[]> {
  await vi.waitFor(() =>
    expect(editor.contentDOM.querySelectorAll('.cm-lp-mermaid img.mermaid-diagram')).toHaveLength(
      count,
    ),
  )
  return [...editor.contentDOM.querySelectorAll<HTMLImageElement>('.cm-lp-mermaid img')]
}

function svgOf(img: HTMLImageElement): Element {
  const prefix = 'data:image/svg+xml,'
  const src = img.getAttribute('src') ?? ''
  expect(src.startsWith(prefix)).toBe(true)
  return new DOMParser().parseFromString(
    decodeURIComponent(src.slice(prefix.length)),
    'image/svg+xml',
  ).documentElement
}

const TAIL = '\n\ntail'

describe('Mermaid in Live Preview', () => {
  it('renders mermaid and opal-mermaid fences, including quoted and list-nested ones', async () => {
    const editor = mount(
      [
        'intro',
        '',
        '```mermaid',
        'flowchart LR',
        'A[Start] --> B[Finish]',
        '```',
        '',
        '> ~~~OPAL-MERMAID',
        '> sequenceDiagram',
        '> Alice->>Bob: Hello',
        '> ~~~',
        '',
        '- ~~~mermaid',
        '  flowchart LR',
        '  X[Nested] --> Y[Item]',
        '  ~~~',
        '',
        'tail',
      ].join('\n'),
      0,
    )
    const images = await rendered(editor, 3)
    expect(images.map((img) => svgOf(img).textContent)).toEqual([
      expect.stringContaining('Finish'),
      expect.stringContaining('Hello'),
      expect.stringContaining('Nested'),
    ])
    for (const img of images) {
      expect(img.width).toBeGreaterThan(0)
      expect(img.height).toBeGreaterThan(0)
    }
    expect(editor.contentDOM.textContent).not.toContain('flowchart')
    expect(editor.contentDOM.textContent).not.toContain('sequenceDiagram')
    expect(editor.contentDOM.querySelector('svg')).toBeNull()
  })

  it('shows the source while the caret is anywhere in the fence, and renders again after leaving', async () => {
    const doc = `intro\n\n\`\`\`mermaid\nflowchart LR\nA --> B\n\`\`\`${TAIL}`
    const editor = mount(doc, 0)
    await rendered(editor, 1)
    const inside = editor.state.doc.line(4).from + 3
    editor.dispatch({ selection: { anchor: inside } })
    expect(diagrams(editor)).toHaveLength(0)
    expect(editor.contentDOM.textContent).toContain('flowchart LR')

    // Both edges of the block reveal it; the next line does not.
    editor.dispatch({ selection: { anchor: editor.state.doc.line(3).from } })
    expect(diagrams(editor)).toHaveLength(0)
    editor.dispatch({ selection: { anchor: editor.state.doc.line(6).to } })
    expect(diagrams(editor)).toHaveLength(0)
    editor.dispatch({ selection: { anchor: editor.state.doc.line(8).from } })
    await rendered(editor, 1)

    // A range selection that merely spans the block reveals it as well.
    editor.dispatch({ selection: { anchor: 0, head: editor.state.doc.length } })
    expect(diagrams(editor)).toHaveLength(0)
  })

  it('clicking a diagram reveals its source for editing', async () => {
    const editor = mount(`intro\n\n~~~mermaid\nflowchart LR\nA --> B\n~~~${TAIL}`, 0)
    const [img] = await rendered(editor, 1)
    img.click()
    expect(editor.state.selection.main.head).toBe(editor.state.doc.line(4).from)
    expect(diagrams(editor)).toHaveLength(0)
    expect(editor.contentDOM.textContent).toContain('A --> B')
  })

  it('keeps invalid source as literal text without interpreting markup', async () => {
    const invalid = 'Invalid diagram <img src=x onerror=alert(1)>'
    const editor = mount(`intro\n\n\`\`\`mermaid\n${invalid}\n\`\`\`${TAIL}`, 0)
    await vi.waitFor(() => expect(diagrams(editor)[0]?.querySelector('code')).not.toBeNull())
    // The async engine load has settled once a valid sibling can render beside it.
    await vi.dynamicImportSettled()
    const [block] = diagrams(editor)
    expect(block.querySelector('img')).toBeNull()
    expect(block.querySelector('code')?.textContent).toBe(invalid)
    expect(block.querySelector('[onerror]')).toBeNull()
  })

  it('does not activate diagram links, remote images or scripts', async () => {
    const editor = mount(
      [
        'intro',
        '',
        '```mermaid',
        'flowchart LR',
        'A@{ img: "https://example.invalid/pixel.png", label: "Draft" } --> B[Review]',
        'click B href "https://example.invalid/diagram-link"',
        '```',
        '',
        'tail',
      ].join('\n'),
      0,
    )
    const [img] = await rendered(editor, 1)
    const svg = svgOf(img)
    expect(svg.textContent).toContain('Review')
    expect(svg.querySelector('a, image, script, foreignObject')).toBeNull()
    expect(editor.contentDOM.querySelector('.cm-lp-mermaid a, .cm-lp-mermaid script')).toBeNull()
  })

  it('leaves ordinary code, nested examples, unclosed fences and commented fences alone', async () => {
    const editor = mount(
      [
        '````text',
        '```mermaid',
        'flowchart LR',
        'A --> B',
        '```',
        '````',
        '',
        '```mermaidish',
        'flowchart LR',
        'C --> D',
        '```',
        '',
        '%% ',
        '```mermaid',
        'flowchart LR',
        'E --> F',
        '```',
        ' %%',
        '',
        'tail',
      ].join('\n'),
      0,
    )
    await vi.dynamicImportSettled()
    expect(diagrams(editor)).toHaveLength(0)
    expect(editor.contentDOM.querySelector('img')).toBeNull()

    editor.dispatch({
      changes: {
        from: 0,
        to: editor.state.doc.length,
        insert: '```mermaid\nflowchart LR\nA --> B',
      },
    })
    await vi.dynamicImportSettled()
    expect(diagrams(editor)).toHaveLength(0)
  })

  it('follows the Diagrams module toggle and restores previews when re-enabled', async () => {
    settings.modules.diagrams = false
    const editor = mount(`intro\n\n\`\`\`mermaid\nflowchart LR\nA --> B\n\`\`\`${TAIL}`, 0)
    await vi.dynamicImportSettled()
    expect(diagrams(editor)).toHaveLength(0)
    expect(editor.contentDOM.textContent).toContain('flowchart LR')

    settings.modules.diagrams = true
    editor.dispatch({ effects: diagramsConfigurationChanged.of(null) })
    await rendered(editor, 1)

    settings.modules.diagrams = false
    editor.dispatch({ effects: diagramsConfigurationChanged.of(null) })
    expect(diagrams(editor)).toHaveLength(0)
    expect(editor.contentDOM.textContent).toContain('flowchart LR')
  })

  it('does not touch a widget that was replaced or destroyed before Pele loaded', async () => {
    const editor = mount(`intro\n\n\`\`\`mermaid\nflowchart LR\nA --> B\n\`\`\`${TAIL}`, 0)
    const [stale] = diagrams(editor)
    expect(stale).toBeDefined()
    editor.dispatch({ changes: { from: 0, insert: 'x' } })
    editor.dispatch({ selection: { anchor: editor.state.doc.line(4).from } })
    expect(stale.isConnected).toBe(false)
    await vi.dynamicImportSettled()
    expect(stale.querySelector('img')).toBeNull()

    editor.dispatch({ selection: { anchor: 0 } })
    const [current] = diagrams(editor)
    editor.destroy()
    view = null
    await vi.dynamicImportSettled()
    expect(current.querySelector('img')).toBeNull()
  })
})
