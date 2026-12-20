// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { type Component, createSignal, createStore, flush } from 'solid-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MetadataClient } from '../src/metadata'

const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  indexVersion: 1,
  index: { done: true },
  ui: { rightTab: 'backlinks' as 'backlinks' | 'outline' | 'tags' },
})
const [activeDoc, setActiveDoc] = createSignal({ path: 'Note.md', content: '# One\n\nbody' })
const metadata = {
  backlinks: vi.fn(async () => []),
  tags: vi.fn(async () => []),
  tasks: vi.fn(async () => []),
} as unknown as MetadataClient
let RightSidebar: Component

function settle(ms = 400): Promise<void> {
  const done = Promise.withResolvers<void>()
  setTimeout(done.resolve, ms)
  return done.promise
}

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument: activeDoc,
    activePath: () => activeDoc().path,
    getMetadata: () => metadata,
    localToday: () => '2026-07-14',
    openFile: vi.fn(),
    setOverlay: vi.fn(),
    setRightTab: vi.fn(),
    setTaskStatusAt: vi.fn(),
    state: mockState,
  }))
  // Dynamic import is required here so the non-hoisted mock owns the component boundary.
  ;({ RightSidebar } = await import('../src/components/RightSidebar'))
}, 45_000)

afterAll(() => {
  vi.doUnmock('../src/store')
})

describe('RightSidebar outline', () => {
  it('shows current content on the first switch to Outline and keeps unchanged rows', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <RightSidebar />, root)
    flush()

    // Edited while another tab is shown; Outline must still open on the latest text.
    setActiveDoc({ path: 'Note.md', content: '# One\ntext\n# Two' })
    flush()
    await settle()
    setMockState((draft) => {
      draft.ui.rightTab = 'outline'
    })
    flush()
    await vi.waitFor(() => expect(root.textContent).toContain('Two'))
    const heading = root.querySelector('.rsb-h')

    // Body-only edit: the outline rows are not rebuilt.
    setActiveDoc({ path: 'Note.md', content: '# One\ntext more\n# Two' })
    flush()
    await settle()
    expect(root.querySelector('.rsb-h')).toBe(heading)

    // Heading edits still flow through.
    setActiveDoc({ path: 'Note.md', content: '# One\ntext more\n# Three' })
    flush()
    await vi.waitFor(() => expect(root.textContent).toContain('Three'))

    // A previous note's pending debounce must not overwrite the new note's outline.
    setActiveDoc({ path: 'Note.md', content: '# Old edit' })
    flush()
    setActiveDoc({ path: 'Another.md', content: '# New note' })
    flush()
    expect(root.querySelector('.rsb-h')?.textContent).toBe('New note')
    await settle()
    expect(root.querySelector('.rsb-h')?.textContent).toBe('New note')

    // Canvas source is not Markdown even if a corrupted file contains headings.
    setActiveDoc({ path: 'Architecture.OPALCANVAS', content: '# Not a note' })
    flush()
    await settle()
    expect(root.querySelector('.rsb-h')).toBeNull()
    expect(root.textContent).not.toContain('Not a note')

    dispose()
    root.remove()
  })
})
