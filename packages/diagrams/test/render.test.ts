import { describe, expect, it } from 'bun:test'
import { renderDiagram } from '../src'

describe('local diagram rendering', () => {
  it('keeps accessibility references local to each copy of a diagram', () => {
    const source = 'flowchart LR\n  accTitle: Request\n  A[Browser] --> B[Server]'
    const first = renderDiagram(source).svg
    const second = renderDiagram(source).svg
    const label = first.match(/aria-labelledby="([^"]+)"/)?.[1]
    expect(label).toBeDefined()
    expect(first).toContain(` id="${label}"`)
    expect(second).not.toContain(` id="${label}"`)
    expect(first).toContain('Browser')
    expect(first).toContain('Server')
  })

  it('does not make note-supplied links and remote images active', () => {
    const { svg } = renderDiagram(`flowchart LR
      A@{ img: "https://example.org/pixel.png", label: "Draft" } --> B[Review]
      click B "https://example.org/track"`)
    expect(svg).toContain('Review')
    expect(svg).not.toMatch(/<(?:image|a)\b|(?:href|src)="https?:/i)
  })

  it('reports an unknown diagram to the host instead of producing empty output', () => {
    expect(() => renderDiagram('invalid-diagram\n<invalid>')).toThrow()
  })
})
