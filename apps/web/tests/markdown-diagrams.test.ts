// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vitest'
import { renderNoteFragment } from '../src/markdown/renderNote'

vi.mock('../src/store', () => ({ getAdapter: () => null }))

async function renderNote(content: string, diagrams?: boolean): Promise<HTMLDivElement> {
  const { fragment } = await renderNoteFragment({
    content,
    diagrams,
    path: 'Diagrams.md',
    tree: null,
  })
  const root = document.createElement('div')
  root.append(fragment)
  return root
}

const DIAGRAM_URI = 'data:image/svg+xml,'

function diagramSvg(img: HTMLImageElement): Element {
  const src = img.getAttribute('src') ?? ''
  expect(src.startsWith(DIAGRAM_URI)).toBe(true)
  const svg = new DOMParser().parseFromString(
    decodeURIComponent(src.slice(DIAGRAM_URI.length)),
    'image/svg+xml',
  ).documentElement
  expect(svg.localName).toBe('svg')
  return svg
}

describe('Mermaid previews in rendered notes', () => {
  it('renders standard and Opal fences, including quoted tilde fences', async () => {
    const root = await renderNote(
      [
        '# Diagrams',
        '',
        '```mermaid',
        'flowchart LR',
        'A[Start] --> B[Finish]',
        '```',
        '',
        '> ~~~opal-mermaid',
        '> sequenceDiagram',
        '> Alice->>Bob: Hello',
        '> ~~~',
      ].join('\n'),
    )

    const images = [...root.querySelectorAll<HTMLImageElement>('img.mermaid-diagram')]
    expect(images.map((img) => img.dataset.line)).toEqual(['2', '7'])
    const [flowchart, sequence] = images
    expect(diagramSvg(flowchart).textContent).toContain('Finish')
    expect(diagramSvg(sequence).textContent).toContain('Hello')
    expect(flowchart.width).toBeGreaterThan(0)
    expect(flowchart.height).toBeGreaterThan(0)
    expect(sequence.closest('blockquote')).not.toBeNull()
    expect(root.querySelector('pre, svg')).toBeNull()
  })

  it('preserves diagram fences as code when the diagrams module is off', async () => {
    const source = 'flowchart LR\nA[Start] --> B[Finish]'
    const root = await renderNote(`# Heading\n\n\`\`\`mermaid\n${source}\n\`\`\``, false)
    expect(root.querySelector('h1')?.textContent).toBe('Heading')
    expect(root.querySelector('pre > code.language-mermaid')?.textContent?.trimEnd()).toBe(source)
    expect(root.querySelector('img.mermaid-diagram')).toBeNull()
  })

  it('keeps invalid source and ordinary code without rendering HTML lookalikes', async () => {
    const invalid = 'Invalid diagram <img src=x onerror=alert(1)>'
    const root = await renderNote(
      [
        '```mermaid',
        invalid,
        '```',
        '',
        '````text',
        '```mermaid',
        'flowchart LR',
        'A --> B',
        '```',
        '````',
        '',
        '<pre><code class="language-mermaid">flowchart LR\nFake --> Fence</code></pre>',
        '',
        '~~~mermaid',
        'flowchart LR',
        'X[Recover] --> Y[Next]',
        '~~~',
      ].join('\n'),
    )

    const [fallback, lookalike] = root.querySelectorAll('pre > code.language-mermaid')
    expect(fallback.textContent?.trimEnd()).toBe(invalid)
    expect(lookalike.textContent).toBe('flowchart LR\nFake --> Fence')
    expect(root.querySelector('pre > code.language-text')?.textContent).toContain('```mermaid')
    const images = [...root.querySelectorAll('img')]
    expect(images).toHaveLength(1)
    expect(diagramSvg(images[0]).textContent).toContain('Recover')
  })

  it('does not expose diagram navigation or loosen raw note HTML sanitization', async () => {
    const root = await renderNote(
      [
        '```mermaid',
        'flowchart LR',
        'A --> B',
        'click A href "https://example.invalid/diagram-link"',
        '```',
        '',
        '<img src="image.png" onerror="alert(1)">',
        '<a href="javascript:alert(1)">Unsafe link</a>',
        '<script>alert(1)</script>',
        '',
        '[Safe link](https://example.invalid/note-link)',
      ].join('\n'),
    )

    const image = root.querySelector<HTMLImageElement>('img.mermaid-diagram')
    if (!image) throw new Error('Expected the flowchart to render')
    const svg = diagramSvg(image)
    expect(svg.querySelector('a, image, script, foreignObject')).toBeNull()
    expect(root.querySelector('svg, script, [onerror]')).toBeNull()
    expect(root.querySelector('a:not([href])')?.textContent).toBe('Unsafe link')
    const safeLink = root.querySelector('a[href="https://example.invalid/note-link"]')
    expect(safeLink?.getAttribute('target')).toBe('_blank')
    expect(safeLink?.getAttribute('rel')).toBe('noreferrer noopener')
  })

  it('keeps hostile frontmatter tags as literal pill text above the sanitized body', async () => {
    const tag = '"><img src=x onerror=alert(1)>]>'
    const root = await renderNote(`---\ntags: ['${tag}', plain]\n---\n# Body`)
    const pills = root.querySelectorAll<HTMLElement>('.frontmatter-tags:first-child > .tag')
    expect([...pills].map((pill) => pill.textContent)).toContain('#plain')
    expect([...pills].map((pill) => pill.dataset.tag)).toContain(tag)
    expect(root.querySelector('img, [onerror]')).toBeNull()
    expect(root.querySelector('h1')?.textContent).toBe('Body')
  })

  it('renders nothing for markup that parses without a document body', async () => {
    const root = await renderNote('<frameset onload="alert(1)"><frame src=x></frameset>')
    expect(root.textContent?.trim()).toBe('')
    expect(root.querySelector('frameset, frame, [onload]')).toBeNull()
  })
})
