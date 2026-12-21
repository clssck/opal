// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { type Component, createStore, flush, Loading } from 'solid-js'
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
  settings: { modules: { tasks: false } },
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
    completeFocusTask: vi.fn(),
    getMetadata: () => metadata,
    openFile: vi.fn(),
    openTaskSource: vi.fn(),
    plannerSnapshot: () => undefined,
    setOverlay: vi.fn(),
    setRightTab: vi.fn(),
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
        <Loading fallback={<div data-testid='workspace-fallback'>Opening…</div>}>
          <div data-testid='editor-probe'>Editor remains visible</div>
          <RightSidebar />
        </Loading>
      ),
      root,
    )
    flush()

    await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(1))
    expect(root.querySelector('[data-testid="workspace-fallback"]')).toBeNull()
    expect(root.querySelector('[data-testid="editor-probe"]')).not.toBeNull()
    expect(root.textContent).toContain('Loading…')

    backlinkRequests[0].resolve([])
    await vi.waitFor(() => expect(root.textContent).toContain('No backlinks'))

    setMockState((draft) => {
      draft.indexVersion = 2
    })
    flush()
    await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(2))

    expect(root.querySelector('[data-testid="workspace-fallback"]')).toBeNull()
    expect(root.querySelector('[data-testid="editor-probe"]')).not.toBeNull()
    expect(root.textContent).toContain('No backlinks')

    // The version-2 request is still running: version 3 waits behind it instead
    // of queueing a second worker request whose answer would supersede it.
    setMockState((draft) => {
      draft.indexVersion = 3
    })
    flush()
    setMockState((draft) => {
      draft.indexVersion = 4
    })
    flush()
    expect(metadata.backlinks).toHaveBeenCalledTimes(2)

    backlinkRequests[1].resolve([{ from: 'Old.md', title: 'Stale link', contexts: [] }])
    await backlinkRequests[1].promise
    await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(3))
    flush()
    expect(root.textContent).not.toContain('Stale link')
    expect(root.textContent).toContain('No backlinks')

    backlinkRequests[2].resolve([{ from: 'Fresh.md', title: 'Fresh link', contexts: [] }])
    await vi.waitFor(() => expect(root.textContent).toContain('Fresh link'))
    expect(metadata.backlinks).toHaveBeenCalledTimes(3)
    dispose()
    root.remove()
  })

  it('reuses the request already running for the selected key when switching tabs back and forth', async () => {
    vi.clearAllMocks()
    backlinkRequests.length = 0
    setMockState((draft) => {
      draft.indexVersion = 10
    })
    const pendingTasks = Promise.withResolvers<never[]>()
    vi.mocked(metadata.tasks).mockImplementation(() => pendingTasks.promise)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <RightSidebar />, root)
    try {
      flush()
      await vi.waitFor(() => expect(metadata.backlinks).toHaveBeenCalledTimes(1))
      for (let i = 0; i < 3; i++) {
        root.querySelector<HTMLButtonElement>('[aria-label="Focus"]')!.click()
        flush()
        root.querySelector<HTMLButtonElement>('[aria-label="Links"]')!.click()
        flush()
      }
      // One backlinks request for the key, one Focus request, and one warmup.
      expect(metadata.backlinks).toHaveBeenCalledTimes(1)
      expect(vi.mocked(metadata.tasks).mock.calls.length).toBeLessThanOrEqual(2)

      backlinkRequests[0].resolve([{ from: 'Shared.md', title: 'Shared link', contexts: [] }])
      await vi.waitFor(() => expect(root.textContent).toContain('Shared link'))
      expect(metadata.backlinks).toHaveBeenCalledTimes(1)
    } finally {
      pendingTasks.resolve([])
      vi.mocked(metadata.tasks).mockImplementation(async () => [])
      dispose()
      root.remove()
    }
  })
})
