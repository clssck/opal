// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { localDay, readPlannerSettings, type PlannerState } from '@opal/core/planner/model'
import { parseTasks } from '@opal/core/tasks'
import { render } from '@solidjs/web'
import { type Component, createSignal, createStore, flush } from 'solid-js'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { MetadataClient } from '../src/metadata'

const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  indexVersion: 1,
  index: { done: true },
  settings: { modules: { tasks: false } },
  ui: { rightTab: 'backlinks' as 'backlinks' | 'outline' | 'tags' | 'properties' | 'focus' },
})
const [activeDoc, setActiveDoc] = createSignal({ path: 'Note.md', content: '# One\n\nbody' })
const [plannerSnapshot, setPlannerSnapshot] = createSignal<PlannerState>()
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
    completeFocusTask: vi.fn(),
    getMetadata: () => metadata,
    openFile: vi.fn(),
    openTaskSource: vi.fn(),
    plannerSnapshot,
    setOverlay: vi.fn(),
    setRightTab: vi.fn(),
    state: mockState,
  }))
  // Dynamic import is required here so the non-hoisted mock owns the component boundary.
  ;({ RightSidebar } = await import('../src/components/RightSidebar'))
}, 45_000)

afterAll(() => {
  vi.doUnmock('../src/store')
})

describe('RightSidebar Focus', () => {
  it('uses the planner clock and displays different dates on the same task', async () => {
    const tasks = parseTasks(
      'Plan.md',
      '- [ ] Ship 📅 2026-07-14 ⏳ 2026-07-13 🛫 2026-07-10\n- [ ] Start only 🛫 2026-07-15',
    )
    const settings = readPlannerSettings(undefined)
    setMockState((draft) => {
      draft.settings.modules.tasks = true
    })
    setPlannerSnapshot({ tasks, settings, today: '2026-07-14' })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <RightSidebar />, root)
    try {
      flush()
      root.querySelector<HTMLButtonElement>('[aria-label="Focus"]')!.click()
      await vi.waitFor(() =>
        expect(root.querySelector('.focus-task-text')?.textContent).toBe('Ship'),
      )
      expect(
        Array.from(root.querySelectorAll('.focus-dates span'), (row) => row.getAttribute('title')),
      ).toEqual(['Due 2026-07-14', 'Scheduled 2026-07-13', 'Start 2026-07-10'])
      expect(root.textContent).not.toContain('Start only')
      setPlannerSnapshot({ tasks, settings, today: '2026-07-15' })
      await vi.waitFor(() =>
        expect(root.querySelector('.focus-task-text')?.textContent).toBe('Start only'),
      )
    } finally {
      dispose()
      root.remove()
      setMockState((draft) => {
        draft.settings.modules.tasks = false
      })
      setPlannerSnapshot(undefined)
    }
  })
})

describe('RightSidebar opening', () => {
  const taskTexts = (root: HTMLElement) =>
    Array.from(root.querySelectorAll('.focus-task-text'), (row) => row.textContent)

  it('lists only today’s tasks on every open, even with the Tasks module off', async () => {
    vi.mocked(metadata.tasks).mockResolvedValue(
      parseTasks(
        'Plan.md',
        `- [ ] Late 📅 2000-01-01\n- [ ] Now 📅 ${localDay()}\n- [ ] Later 📅 2999-01-01\n- [ ] Someday`,
      ),
    )
    setMockState((draft) => {
      draft.ui.rightTab = 'focus'
    })
    const root = document.createElement('div')
    document.body.append(root)
    let dispose = render(() => <RightSidebar />, root)
    try {
      flush()
      await vi.waitFor(() => expect(taskTexts(root)).toEqual(['Now']))
      Array.from(root.querySelectorAll<HTMLButtonElement>('.focus-card'))
        .find((card) => card.textContent?.includes('Overdue'))!
        .click()
      flush()
      expect(taskTexts(root)).toEqual(['Late'])

      dispose()
      dispose = render(() => <RightSidebar />, root)
      flush()
      await vi.waitFor(() => expect(taskTexts(root)).toEqual(['Now']))
    } finally {
      dispose()
      root.remove()
      vi.mocked(metadata.tasks).mockResolvedValue([])
      setMockState((draft) => {
        draft.ui.rightTab = 'backlinks'
      })
    }
  })

  it('reports a failed query as an error, not as empty, and retries on reopening the tab', async () => {
    vi.mocked(metadata.tags).mockRejectedValueOnce(new Error('worker failed'))
    setMockState((draft) => {
      draft.ui.rightTab = 'tags'
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <RightSidebar />, root)
    try {
      flush()
      await vi.waitFor(() => expect(root.textContent).toContain('Could not load tags'))
      expect(root.textContent).not.toContain('No tags')
      root.querySelector<HTMLButtonElement>('[aria-label="Links"]')!.click()
      flush()
      root.querySelector<HTMLButtonElement>('[aria-label="Tags"]')!.click()
      flush()
      await vi.waitFor(() => expect(root.textContent).toContain('No tags'))
      expect(root.textContent).not.toContain('Could not load tags')
    } finally {
      dispose()
      root.remove()
      setMockState((draft) => {
        draft.ui.rightTab = 'backlinks'
      })
    }
  })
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
