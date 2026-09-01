// @vitest-environment happy-dom

import { type Component, Suspense } from 'solid-js'
import { createStore } from 'solid-js/store'
import { render } from 'solid-js/web'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MetadataClient } from '../src/metadata'
import type { Backlink } from '../src/metadata/types'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (value: T) => void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((complete) => {
    resolve = complete
  })
  return { promise, resolve }
}

const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  indexVersion: 1,
  index: { done: true },
  ui: { rightTab: 'backlinks' as const },
})
const backlinkRequests: Deferred<Backlink[]>[] = []
const metadata = {
  backlinks: vi.fn(() => {
    const request = deferred<Backlink[]>()
    backlinkRequests.push(request)
    return request.promise
  }),
  tags: vi.fn(async () => []),
  tasks: vi.fn(async () => []),
} as unknown as MetadataClient
let RightSidebar: Component

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument: () => null,
    activePath: () => 'Welcome.md',
    getMetadata: () => metadata,
    localToday: () => '2026-07-14',
    openFile: vi.fn(),
    setOverlay: vi.fn(),
    setRightTab: vi.fn(),
    setTaskStatusAt: vi.fn(),
    state: mockState,
  }))
  // Dynamic import is required here so the non-hoisted store mock owns the component boundary.
  ;({ RightSidebar } = await import('../src/components/RightSidebar'))
}, 45_000)

afterAll(() => {
  vi.doUnmock('../src/store')
})

describe('RightSidebar metadata refresh', () => {
  it('never suspends the workspace while backlinks refresh', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => (
        <Suspense fallback={<div data-testid="workspace-fallback">Opening…</div>}>
          <div data-testid="editor-probe">Editor remains visible</div>
          <RightSidebar />
        </Suspense>
      ),
      root,
    )

    await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(1))
    expect(root.querySelector('[data-testid="workspace-fallback"]')).toBeNull()
    expect(root.querySelector('[data-testid="editor-probe"]')).not.toBeNull()

    backlinkRequests[0].resolve([])
    await vi.waitFor(() => expect(root.textContent).toContain('No backlinks'))

    setMockState('indexVersion', 2)
    await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(2))

    expect(root.querySelector('[data-testid="workspace-fallback"]')).toBeNull()
    expect(root.querySelector('[data-testid="editor-probe"]')).not.toBeNull()
    expect(root.textContent).toContain('No backlinks')

    backlinkRequests[1].resolve([])
    await vi.waitFor(() => expect(root.textContent).toContain('No backlinks'))
    dispose()
    root.remove()
  })
})
