// @vitest-environment jsdom
/** @jsxImportSource @solidjs/web */

import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { DvPage } from '@opal/core/dataview'
import { render } from '@solidjs/web'
import { createStore, flush } from 'solid-js'
import { assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderResult } from '../src/dataview/render'
import type { ReadingView as ReadingViewComponent } from '../src/components/ReadingView'
import type { livePreview as livePreviewExtension } from '../src/editor/livePreview'
import type * as Setup from '../src/editor/setup'
import type {
  renderNoteHtml as renderNote,
  decorateRenderedTasks as decorateTasks,
} from '../src/markdown/renderNote'
import type { toggleDataviewTask as writeDataviewTask } from '../src/store'

const query = '```opal-dataview\nLIST FROM #project\n```'
const tableQuery = '```opal-dataview\nTABLE rating AS "Score" LIMIT 5\n```'
const metadata = {
  pages: vi.fn<() => Promise<DvPage[]>>(),
  onChange(handler: () => void): () => void {
    subscribers.add(handler)
    return () => subscribers.delete(handler)
  },
}
const subscribers = new Set<() => void>()
const getMetadata = vi.fn(() => metadata)
const openFileAtHeading = vi.fn()
const openFileAtLine = vi.fn()
const toggleDataviewTask = vi.fn<typeof writeDataviewTask>()
const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  editorMutationFrozen: false,
  testContent: query,
  testPathSuffix: '',
  discovery: { phase: 'complete' },
  metadataHealth: { status: 'ready' },
  indexVersion: 0,
  snippets: [],
  settings: { modules: { dataview: true, diagrams: false, tables: true, toc: false } },
})

let ReadingView: typeof ReadingViewComponent
let renderNoteHtml: typeof renderNote
let decorateRenderedTasks: typeof decorateTasks
let livePreview: typeof livePreviewExtension
let editorSetup: typeof Setup

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument: () => ({ content: mockState.testContent }),
    activePath: (groupId: string) => `${groupId}${mockState.testPathSuffix}.md`,
    getAdapter: () => null,
    getMetadata,
    notify: vi.fn(),
    openFileAtHeading,
    openFileAtLine,
    setOverlay: vi.fn(),
    setTaskStatusAt: vi.fn(),
    toggleDataviewTask,
    state: mockState,
    vaultTree: () => null,
  }))
  // Load the app modules after installing the reactive store mock.
  ;({ ReadingView } = await import('../src/components/ReadingView'))
  ;({ renderNoteHtml, decorateRenderedTasks } = await import('../src/markdown/renderNote'))
  ;({ livePreview } = await import('../src/editor/livePreview'))
  editorSetup = await import('../src/editor/setup')
})

beforeEach(() => {
  metadata.pages.mockReset()
  getMetadata.mockClear()
  openFileAtHeading.mockClear()
  openFileAtLine.mockClear()
  toggleDataviewTask.mockReset().mockResolvedValue(true)
  setMockState((draft) => {
    draft.editorMutationFrozen = false
    draft.settings.modules.dataview = true
    draft.indexVersion = 0
    draft.testContent = query
    draft.testPathSuffix = ''
  })
  flush()
})

function page(name: string, fields: DvPage['fields'] = { rating: 7 }): DvPage {
  const path = `Projects/${name}.md`
  return {
    path,
    name,
    folder: 'Projects',
    link: `Projects/${name}`,
    fields,
    tags: ['project'],
    tasks: [
      {
        path,
        line: 1,
        checked: false,
        status: 'todo',
        text: 'Write the docs',
        raw: 'Write the docs',
        priority: 'none',
        tags: [],
      },
    ],
  }
}

const source = { path: 'Dashboard.md', tree: null, diagrams: false }

function displayedFiles(root: HTMLElement): (string | null)[] {
  return Array.from(root.querySelectorAll('.dv-table tbody td:first-child a'), (a) => a.textContent)
}

describe('Web Dataview rendering', () => {
  it('keeps loose Markdown checkboxes separate from the task query beside them', async () => {
    const content = '- [ ] **Local** task\n\n- [x] Second\n\n```dataview\nTASK\n```'
    const { html } = await renderNoteHtml({ ...source, content }, [page('Elsewhere')])
    const root = document.createElement('div')
    root.innerHTML = html
    decorateRenderedTasks(root, source.path, content)
    expect(root.querySelector('li > p > .task-text strong')?.textContent).toBe('Local')
    expect(root.querySelector('input[data-task-line="2"]')?.hasAttribute('checked')).toBe(true)
    expect(root.querySelector('.dv-task .task-text')?.textContent).toBe('Write the docs')
    expect(root.querySelector('.dv-task [data-task-line]')).toBeNull()
  })

  it('renders actual aliases and tasks with one page read, but leaves JS and lookalikes as code', async () => {
    const loadPages = vi.fn(async () => [page('<img src=x onerror=alert(1)>')])
    const content = [
      '```DaTaViEw\nTABLE rating AS "Score"\n```',
      '> ~~~opal-dataview\n> LIST FROM #project\n> ~~~',
      '```dataview\nTASK WHERE checked = false\n```',
      '```dataviewjs\nconsole.log("untouched")\n```',
      '````text\n```opal-dataview\nLIST\n```\n````',
      '<pre><code class="language-dataview">LIST</code></pre>',
    ].join('\n\n')
    const { html } = await renderNoteHtml({ ...source, content }, loadPages)
    const root = document.createElement('div')
    root.innerHTML = html

    expect(loadPages).toHaveBeenCalledTimes(1)
    expect(root.querySelectorAll('.dv-result')).toHaveLength(3)
    const table = root.querySelector('.dv-result[data-line="0"] .dv-table-scroll')
    expect(table?.getAttribute('tabindex')).toBe('0')
    expect(table?.querySelector('th[scope="col"]:last-child')?.textContent).toBe('Score')
    expect(table?.querySelector('button, [aria-sort]')).toBeNull()
    expect(root.querySelector('[data-dv-mount]')).toBeNull()
    expect(table?.querySelector('td:last-child')?.textContent).toBe('7')
    const link = root.querySelector<HTMLAnchorElement>('blockquote .dv-list a.internal-link')
    expect(link?.getAttribute('href')).toBe('#')
    expect(link?.textContent).toBe('<img src=x onerror=alert(1)>')
    expect(root.querySelector('img, [onerror]')).toBeNull()
    expect(root.querySelector('.dv-tasklist .task-text')?.textContent).toBe('Write the docs')
    expect(root.querySelector('.dv-tasklist input[disabled]')).not.toBeNull()
    expect(root.querySelector('code.language-dataviewjs')?.textContent).toContain('untouched')
    expect(root.querySelector('code.language-text')?.textContent).toContain('```opal-dataview')
    expect(root.querySelector('code.language-dataview')?.textContent).toBe('LIST')
  })

  it('does not request the index for opted-out, JS-only, or lookalike fences', async () => {
    const loadPages = vi.fn(async () => [page('Not loaded')])
    const content = [query, '~~~dataview\nLIST "<img>"\n~~~'].join('\n\n')
    const disabled = await renderNoteHtml({ ...source, content, dataview: false }, loadPages)
    const lookalikes = await renderNoteHtml(
      {
        ...source,
        content: [
          '```dataviewjs\nthrow new Error("must not run")\n```',
          '````text\n```dataview\nLIST\n```\n````',
          '<pre><code class="language-opal-dataview">LIST</code></pre>',
        ].join('\n\n'),
      },
      loadPages,
    )
    expect(loadPages).not.toHaveBeenCalled()
    expect(disabled.html).toContain('language-opal-dataview')
    expect(disabled.html).toContain('language-dataview')
    expect(disabled.html).toContain('&lt;img&gt;')
    expect(`${disabled.html}${lookalikes.html}`).not.toContain('dv-result')
  })

  it('passes the note origin through static blocks and inline values, leaving code examples inert', async () => {
    const dashboard = page('Dashboard', { project: 'On this page' })
    const content = [
      'Status `= this.project` [Count:: 12] (hidden:: true)',
      'See [owner:: [[Dashboard#Status]]].',
      '```dataview\nLIST WITHOUT ID this.project LIMIT 1\n```',
      '`$= window.localStorage.clear()` and `` `= shouldStayAsCode` ``',
      '<pre><code>[unsafe:: ignored] `= shouldNotRun`</code></pre>',
      '```text\n[example:: value] `= 123`\n```',
    ].join('\n\n')
    const loadPages = vi.fn(async () => [dashboard, page('Other', { project: 'Wrong page' })])
    const { html } = await renderNoteHtml({ ...source, path: dashboard.path, content }, loadPages)
    const root = document.createElement('div')
    root.innerHTML = html

    expect(loadPages).toHaveBeenCalledTimes(1)
    expect(root.querySelector('.dv-list li')?.textContent).toBe('On this page')
    expect([...root.querySelectorAll('.dv-inline-result')].map((e) => e.textContent)).toEqual([
      'On this page',
    ])
    expect([...root.querySelectorAll('.dv-inline-key')].map((e) => e.textContent)).toEqual([
      'Count',
      'owner',
    ])
    expect(root.querySelector('[title="hidden"]')?.textContent).toBe('true')
    expect(root.querySelector('.dv-inline-field a')?.getAttribute('data-path')).toBe(dashboard.path)
    expect(root.querySelector('.dv-inline-field a')?.getAttribute('data-target')).toContain(
      '#Status',
    )
    expect(root.querySelectorAll('code')).toHaveLength(4)

    const disabled = await renderNoteHtml({ ...source, content, dataview: false }, loadPages)
    expect(loadPages).toHaveBeenCalledTimes(1)
    expect(disabled.html).not.toContain('dv-inline')
    expect(disabled.html).toContain('[Count:: 12]')
  })

  it('renders group IDs and nested link, progress, scalar and object cells without unsafe hrefs', () => {
    const root = document.createElement('div')
    root.innerHTML = renderResult({
      kind: 'list',
      ids: [0],
      items: [
        [
          {
            nested: [
              {
                kind: 'link',
                path: 'Projects/Dashboard.md',
                target: 'Projects/Dashboard#Status',
                label: '<Status>',
              },
              { kind: 'progress', value: 2, max: 3 },
            ],
          },
          { kind: 'external', url: 'https://example.test/a?x=1&y=2', label: 'Safe' },
          { kind: 'external', url: 'javascript:dangerous()', label: 'Unsafe' },
          true,
        ],
      ],
    })
    expect(root.textContent).toMatch(/^0: .*<Status>.*2 \/ 3.*Safe.*true/)
    expect(root.querySelector('progress')?.value).toBe(2)
    expect(root.querySelector('.internal-link')?.getAttribute('data-target')).toBe(
      'Projects/Dashboard#Status',
    )
    expect(root.querySelector('.external-link')?.getAttribute('href')).toBe(
      'https://example.test/a?x=1&y=2',
    )
    expect(root.querySelectorAll('a')).toHaveLength(2)
  })

  it('distinguishes no matches, invalid queries, and a failed index', async () => {
    const empty = await renderNoteHtml({ ...source, content: query }, [])
    const invalid = await renderNoteHtml({ ...source, content: '```dataview\nINVALID\n```' }, [])
    const failed = await renderNoteHtml({ ...source, content: query }, async () => {
      throw new Error('Private index internals')
    })
    expect(empty.html).toContain('No results.')
    expect(invalid.html).toContain('class="dv-error">Dataview:')
    expect(failed.html).toContain('The vault index is unavailable.')
    expect(failed.html).not.toContain('Private index internals')
  })

  it('refreshes two reading splits, navigates in the owning split, and ignores a late snapshot', async () => {
    const old = Promise.withResolvers<DvPage[]>()
    metadata.pages.mockReturnValue(old.promise)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => (
        <>
          <ReadingView group='main' />
          <ReadingView group='right' />
        </>
      ),
      root,
    )
    try {
      flush()
      await vi.waitFor(() => expect(metadata.pages).toHaveBeenCalledTimes(2))
      metadata.pages.mockResolvedValue([page('Fresh result')])
      setMockState((draft) => {
        draft.indexVersion++
      })
      flush()
      await vi.waitFor(() => expect(root.querySelectorAll('.dv-list a')).toHaveLength(2))

      const rightLink = root.querySelectorAll<HTMLAnchorElement>('.dv-list a')[1]
      rightLink.focus()
      expect(document.activeElement).toBe(rightLink)
      rightLink.click()
      expect(openFileAtHeading).toHaveBeenCalledWith('Projects/Fresh result.md', null, 'right')
      old.resolve([page('Stale result')])
      await old.promise
      flush()
      expect(root.textContent).not.toContain('Stale result')

      setMockState((draft) => {
        draft.settings.modules.dataview = false
      })
      flush()
      await vi.waitFor(() => {
        expect(root.querySelectorAll('pre code.language-opal-dataview')).toHaveLength(2)
        expect(root.querySelector('.dv-result')).toBeNull()
      })
      const calls = getMetadata.mock.calls.length
      setMockState((draft) => {
        draft.indexVersion++
      })
      flush()
      expect(getMetadata).toHaveBeenCalledTimes(calls)
    } finally {
      dispose()
      root.remove()
    }
  })

  it('allows only genuine nested Dataview checkboxes to write their source task', async () => {
    const note = page('Checklist', { team: 'Writing' })
    note.lists = [
      { line: 1, lineCount: 1, status: ' ', symbol: '-', text: 'Write the docs', tags: [] },
      {
        line: 2,
        lineCount: 1,
        parent: 1,
        status: '/',
        symbol: '-',
        text: 'Review draft',
        tags: [],
      },
    ]
    metadata.pages.mockResolvedValue([note])
    const forged =
      '<ul class="dv-tasklist"><li class="dv-task"><input class="task-list-item-checkbox" type="checkbox" data-dv-task="forged"></li></ul>'
    setMockState((draft) => {
      draft.testContent = `\`\`\`dataview\nTASK\nGROUP BY team\n\`\`\`\n\n${forged}`
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='right' />, root)
    try {
      flush()
      const childBox = () => root.querySelector<HTMLInputElement>('.dv-task .dv-task input')
      await vi.waitFor(() => expect(childBox()?.disabled).toBe(false))
      expect(root.querySelector('.dv-task-group > strong')?.textContent).toBe('Writing')
      const fake = root.querySelector<HTMLInputElement>('[data-dv-task="forged"]')
      assert(fake)
      fake.click()
      expect(fake.checked).toBe(false)
      expect(toggleDataviewTask).not.toHaveBeenCalled()

      expect(childBox()?.checked).toBe(true)
      root.querySelector<HTMLElement>('.dv-task .dv-task .task-text')?.click()
      root.querySelector<HTMLElement>('.dv-task .dv-task .dv-task-source a')?.click()
      expect(openFileAtLine.mock.calls).toEqual([
        [note.path, 2, 'right'],
        [note.path, 2, 'right'],
      ])
      expect(toggleDataviewTask).not.toHaveBeenCalled()
      childBox()?.click()
      await vi.waitFor(() => expect(childBox()?.checked).toBe(false))
      expect(toggleDataviewTask).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ path: note.path, line: 2, raw: 'Review draft', status: 'doing' }),
        false,
        expect.any(Function),
      )
      childBox()?.click()
      await vi.waitFor(() => expect(childBox()?.disabled).toBe(false))
      expect(childBox()?.checked).toBe(true)
      expect(toggleDataviewTask).toHaveBeenLastCalledWith(
        expect.objectContaining({
          path: note.path,
          line: 2,
          raw: 'Review draft',
          status: 'todo',
          marker: ' ',
        }),
        true,
        expect.any(Function),
      )

      setMockState((draft) => {
        draft.editorMutationFrozen = true
      })
      flush()
      await vi.waitFor(() => expect(childBox()?.disabled).toBe(true))
      childBox()?.click()
      expect(toggleDataviewTask).toHaveBeenCalledTimes(2)
    } finally {
      dispose()
      root.remove()
    }
  })

  it('mounts calendars per reading pane, retains the month on refresh and prints static date links', async () => {
    vi.setSystemTime(new Date(2026, 11, 31, 12))
    const pages = [
      page('First', { due: '2026-12-31' }),
      page('Second', { due: '2026-12-31' }),
      page('Next year', { due: '2027-01-31' }),
      { ...page('Main dashboard', { title: 'Left dashboard' }), path: 'main.md' },
      { ...page('Right dashboard', { title: 'Right dashboard' }), path: 'right.md' },
    ]
    const content = '`= this.title`\n\n```dataview\nCALENDAR due\n```'
    metadata.pages.mockResolvedValue(pages)
    setMockState((draft) => {
      draft.testContent = content
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => (
        <>
          <ReadingView group='main' />
          <ReadingView group='right' />
        </>
      ),
      root,
    )
    try {
      flush()
      const [left, right] = root.querySelectorAll('.reading')
      const next = () => right.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')
      await vi.waitFor(() => expect(next()).not.toBeNull())
      expect(right.querySelectorAll('.dv-cal-agenda a')).toHaveLength(2)
      expect(left.querySelector('.dv-inline-result')?.textContent).toBe('Left dashboard')
      expect(right.querySelector('.dv-inline-result')?.textContent).toBe('Right dashboard')
      next()?.focus()
      next()?.click()
      expect(right.querySelector('.dv-cal-heading strong')?.textContent).toBe('January 2027')
      expect(left.querySelector('.dv-cal-heading strong')?.textContent).toBe('December 2026')
      right.querySelector<HTMLAnchorElement>('.dv-cal-agenda a')?.click()
      expect(openFileAtHeading).toHaveBeenLastCalledWith('Projects/Next year.md', null, 'right')

      const previousButton = next()
      setMockState((draft) => {
        draft.indexVersion++
      })
      flush()
      await vi.waitFor(() => expect(next()).not.toBe(previousButton))
      expect(next()).toBe(document.activeElement)
      expect(right.querySelector('.dv-cal-heading strong')?.textContent).toBe('January 2027')

      const { html } = await renderNoteHtml({ ...source, content }, pages)
      const print = document.createElement('div')
      print.innerHTML = html
      expect(print.querySelectorAll('.dv-cal-agenda a')).toHaveLength(3)
      expect(print.querySelector('button, [data-dv-mount], [data-dv-task]')).toBeNull()
    } finally {
      dispose()
      root.remove()
      vi.useRealTimers()
    }
  })

  it('mounts subsequent results after a matching zero-column table', async () => {
    metadata.pages.mockResolvedValue([page('One', { rating: 7 })])
    setMockState((draft) => {
      draft.testContent = '```dataview\nTABLE WITHOUT ID\n```\n\n' + tableQuery
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='main' />, root)
    try {
      flush()
      await vi.waitFor(() => expect(root.querySelectorAll('.dv-table button')).toHaveLength(2))
      const [empty, scored] = root.querySelectorAll<HTMLTableElement>('.dv-table')
      expect(empty.tBodies[0].rows[0].cells).toHaveLength(0)
      expect(scored.tBodies[0].rows[0].cells[1].textContent).toBe('7')
    } finally {
      dispose()
      root.remove()
    }
  })

  it('keeps sort and header focus on reading refreshes without sharing state across splits, queries, or notes', async () => {
    const original = [page('Item 10', { rating: 10 }), page('Item 2', { rating: 2 })]
    metadata.pages.mockResolvedValue(original)
    const lookalike = [
      '<div class="dv-result sort-lookalike" data-line="0" data-dv-mount="forged">',
      '<div class="dv-table-scroll"><table class="dv-table">',
      '<thead><tr><th>Not Dataview</th></tr></thead><tbody><tr><td>A</td></tr></tbody>',
      '</table></div></div>',
    ].join('')
    const content = `${tableQuery}\n\n${lookalike}`
    setMockState((draft) => {
      draft.testContent = content
    })

    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(
      () => (
        <>
          <ReadingView group='main' />
          <ReadingView group='right' />
        </>
      ),
      root,
    )
    try {
      flush()
      const [left, right] = root.querySelectorAll<HTMLElement>('.reading')
      const rightScore = () =>
        right.querySelector<HTMLButtonElement>('.dv-table th:last-child button')
      await vi.waitFor(() => expect(root.querySelectorAll('.dv-table button')).toHaveLength(4))
      expect(root.querySelectorAll('.sort-lookalike')).toHaveLength(2)
      expect(root.querySelector('.sort-lookalike button')).toBeNull()
      const score = rightScore()
      assert(score)
      score.focus()
      score.click()
      expect(displayedFiles(right)).toEqual(['Item 2', 'Item 10'])
      expect(displayedFiles(left)).toEqual(['Item 10', 'Item 2'])

      metadata.pages.mockResolvedValue([...original, page('Item 1', { rating: -1 })])
      setMockState((draft) => {
        draft.indexVersion++
      })
      flush()
      await vi.waitFor(() => expect(displayedFiles(right)).toEqual(['Item 1', 'Item 2', 'Item 10']))
      expect(rightScore()?.parentElement?.getAttribute('aria-sort')).toBe('ascending')
      expect(document.activeElement).toBe(rightScore())
      expect(displayedFiles(left)).toEqual(['Item 10', 'Item 2', 'Item 1'])
      right.querySelector<HTMLAnchorElement>('.dv-table tbody tr a')?.click()
      expect(openFileAtHeading).toHaveBeenLastCalledWith('Projects/Item 1.md', null, 'right')

      setMockState((draft) => {
        draft.testContent = content.replace('"Score"', '"Points"')
      })
      flush()
      await vi.waitFor(() => expect(rightScore()?.textContent).toBe('Points'))
      expect(right.querySelector('[aria-sort]')).toBeNull()
      expect(displayedFiles(right)).toEqual(['Item 10', 'Item 2', 'Item 1'])
      const points = rightScore()
      assert(points)
      points.click()

      setMockState((draft) => {
        draft.testPathSuffix = '-other'
      })
      flush()
      await vi.waitFor(() => {
        expect(rightScore()).not.toBe(points)
        expect(displayedFiles(right)).toEqual(['Item 10', 'Item 2', 'Item 1'])
      })
      expect(right.querySelector('[aria-sort]')).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  it('cycles the limited rows in Live Preview, leaves activation to native buttons, and keeps source editable', async () => {
    const original = [
      page('Item 10', { rating: '10' }),
      page('Item 8', { rating: 2 }),
      page('Item 3', {}),
      page('Item 2', { rating: '2.0' }),
      page('Item 4', { rating: -3 }),
      page('Excluded', { rating: -90 }),
    ]
    metadata.pages.mockResolvedValue(original)
    const editorKey = vi.fn(() => true)
    const doc = `# Dashboard\n\n${tableQuery}`
    const parent = document.createElement('div')
    document.body.append(parent)
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          editorSetup.markdownExtension(),
          livePreview(() => ({ groupId: 'right', path: 'Dashboard.md' })),
          keymap.of([
            { key: 'Enter', run: editorKey },
            { key: 'Space', run: editorKey },
          ]),
        ],
      }),
    })
    try {
      const shown = () => displayedFiles(view.contentDOM)
      const scoreButton = () =>
        view.contentDOM.querySelector<HTMLButtonElement>('.dv-table th:last-child button')
      const fileButton = () =>
        view.contentDOM.querySelector<HTMLButtonElement>('.dv-table th:first-child button')
      const queryOrder = ['Item 10', 'Item 8', 'Item 3', 'Item 2', 'Item 4']
      await vi.waitFor(() => expect(shown()).toEqual(queryOrder))
      const score = scoreButton()
      assert(score)
      score.focus()
      score.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))

      const activate = (key: string) => {
        const unhandled = score.dispatchEvent(
          new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
        )
        expect(unhandled).toBe(true)
        expect(editorKey).not.toHaveBeenCalled()
        // jsdom does not synthesize the native button click from a keyboard event.
        score.click()
      }
      activate('Enter')
      expect(shown()).toEqual(['Item 4', 'Item 8', 'Item 2', 'Item 10', 'Item 3'])
      expect(score.parentElement?.getAttribute('aria-sort')).toBe('ascending')
      expect(document.activeElement).toBe(score)

      score.click()
      expect(shown()).toEqual(['Item 10', 'Item 8', 'Item 2', 'Item 4', 'Item 3'])
      expect(score.parentElement?.getAttribute('aria-sort')).toBe('descending')
      activate(' ')
      expect(shown()).toEqual(queryOrder)
      expect(score.parentElement?.hasAttribute('aria-sort')).toBe(false)
      expect(view.state.selection.main.head).toBe(0)
      expect(view.state.doc.toString()).toBe(doc)

      const file = fileButton()
      assert(file)
      file.focus()
      file.click()
      expect(shown()).toEqual(['Item 2', 'Item 3', 'Item 4', 'Item 8', 'Item 10'])
      metadata.pages.mockResolvedValue([page('Item 1'), ...original])
      for (const change of subscribers) change()
      await vi.waitFor(() => {
        expect(shown()).toEqual(['Item 1', 'Item 2', 'Item 3', 'Item 8', 'Item 10'])
      })
      expect(fileButton()?.parentElement?.getAttribute('aria-sort')).toBe('ascending')
      expect(document.activeElement).toBe(fileButton())
      view.contentDOM.querySelector<HTMLAnchorElement>('.dv-table tbody tr a')?.click()
      expect(openFileAtHeading).toHaveBeenLastCalledWith('Projects/Item 1.md', null, 'right')

      const from = doc.indexOf('Score')
      view.dispatch({ selection: { anchor: from } })
      expect(view.contentDOM.querySelector('.dv-table')).toBeNull()
      expect(view.contentDOM.textContent).toContain('TABLE rating AS "Score"')
      view.dispatch({ changes: { from, to: from + 'Score'.length, insert: 'Points' } })
      view.dispatch({ selection: { anchor: 0 } })
      await vi.waitFor(() => expect(scoreButton()?.textContent).toBe('Points'))
      expect(view.contentDOM.querySelector('[aria-sort]')).toBeNull()
      expect(view.state.doc.toString()).toBe(doc.replace('Score', 'Points'))
    } finally {
      view.destroy()
      parent.remove()
    }
  })

  it('keeps exact inline cursor boundaries, safely toggles task widgets and honors read-only Live Preview', async () => {
    const note = page('Dashboard', { project: 'From the pane', due: '2027-01-31' })
    metadata.pages.mockResolvedValue([note])
    const expression = '`= this.project`'
    const content = [
      '# Dashboard',
      `Check ${expression} and [Count:: 42] (private:: true).`,
      '````text\n`= shouldStayLiteral`\n````',
      '> ```dataview\n> TASK\n> ```',
      '```dataview\nCALENDAR due\n```',
    ].join('\n\n')
    const parent = document.createElement('div')
    document.body.append(parent)
    const createView = (readOnly: boolean) =>
      new EditorView({
        parent,
        state: EditorState.create({
          doc: content,
          extensions: [
            EditorState.readOnly.of(readOnly),
            editorSetup.markdownExtension(),
            livePreview(() => ({ groupId: readOnly ? 'main' : 'right', path: note.path })),
          ],
        }),
      })
    const view = createView(false)
    const readOnlyView = createView(true)
    try {
      await vi.waitFor(() =>
        expect(view.contentDOM.querySelector('.dv-inline-result')?.textContent).toBe(
          'From the pane',
        ),
      )
      expect(view.contentDOM.querySelectorAll('.dv-inline-field')).toHaveLength(2)
      expect(view.contentDOM.textContent).toContain('shouldStayLiteral')
      const start = content.indexOf(expression)
      view.dispatch({ selection: { anchor: start } })
      expect(view.contentDOM.querySelector('.dv-inline-result')).toBeNull()
      expect(view.contentDOM.textContent).toContain(expression)
      view.dispatch({ selection: { anchor: start + expression.length + 1 } })
      await vi.waitFor(() =>
        expect(view.contentDOM.querySelector('.dv-inline-result')).not.toBeNull(),
      )
      expect(view.contentDOM.querySelectorAll('.dv-inline-field')).toHaveLength(2)

      const box = view.contentDOM.querySelector<HTMLInputElement>('.cm-lp-dataview input')
      const readonlyBox = () =>
        readOnlyView.contentDOM.querySelector<HTMLInputElement>('.cm-lp-dataview input')
      assert(box)
      expect(box.disabled).toBe(false)
      await vi.waitFor(() => expect(readonlyBox()?.disabled).toBe(true))
      readonlyBox()?.click()
      readOnlyView.contentDOM.querySelector<HTMLElement>('.dv-task .task-text')?.click()
      expect(openFileAtLine).toHaveBeenCalledExactlyOnceWith(note.path, 1, 'main')
      expect(toggleDataviewTask).not.toHaveBeenCalled()
      box.click()
      expect(toggleDataviewTask).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ path: note.path, raw: 'Write the docs' }),
        true,
        expect.any(Function),
      )
      const nextMonth = view.contentDOM.querySelector<HTMLButtonElement>(
        '.dv-cal-nav [aria-label="Next month"]',
      )
      assert(nextMonth)
      nextMonth.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      nextMonth.click()
      expect(view.contentDOM.querySelector('.dv-cal-heading strong')?.textContent).toBe(
        'February 2027',
      )
      expect(view.state.selection.main.head).toBe(start + expression.length + 1)
      expect(view.state.doc.toString()).toBe(content)
    } finally {
      view.destroy()
      readOnlyView.destroy()
      parent.remove()
    }
    expect(subscribers.size).toBe(0)
  })

  it('edits source and navigates preview links without losing subscriptions or reviving old results', async () => {
    const old = Promise.withResolvers<DvPage[]>()
    const doc = [
      '# Dashboard',
      '````text\n```dataview\nLIST\n```\n````',
      query,
      '```dataviewjs\nconsole.log("untouched")\n```',
    ].join('\n\n')
    metadata.pages.mockReturnValue(old.promise)
    setMockState((draft) => {
      draft.settings.modules.dataview = false
    })
    flush()
    const parent = document.createElement('div')
    document.body.append(parent)
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc,
        extensions: [
          editorSetup.markdownExtension(),
          livePreview(() => ({ groupId: 'right', path: 'Dashboard.md' })),
        ],
      }),
    })
    try {
      expect(getMetadata).not.toHaveBeenCalled()
      expect(metadata.pages).not.toHaveBeenCalled()
      expect(subscribers.size).toBe(0)
      expect(view.contentDOM.textContent).toContain('LIST FROM #project')
      expect(view.contentDOM.querySelector('.cm-lp-dataview')).toBeNull()

      setMockState((draft) => {
        draft.settings.modules.dataview = true
      })
      flush()
      view.dispatch({ effects: editorSetup.dataviewConfigurationChanged.of(null) })
      expect(view.contentDOM.querySelectorAll('.cm-lp-dataview')).toHaveLength(1)
      expect(subscribers.size).toBe(1)
      expect(metadata.pages).toHaveBeenCalledTimes(1)

      metadata.pages.mockResolvedValue([page('Fresh result')])
      for (const change of subscribers) change()
      await vi.waitFor(() => expect(view.contentDOM.textContent).toContain('Fresh result'))
      const link = view.contentDOM.querySelector<HTMLAnchorElement>('.cm-lp-dataview a')
      assert(link)
      link.focus()
      expect(document.activeElement).toBe(link)
      link.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
      link.click()
      expect(view.state.selection.main.head).toBe(0)
      expect(openFileAtHeading).toHaveBeenCalledWith('Projects/Fresh result.md', null, 'right')

      old.resolve([page('Stale result')])
      await old.promise
      await Promise.resolve()
      expect(view.contentDOM.textContent).not.toContain('Stale result')

      // A metadata configuration change can reuse the same widget DOM. Moving
      // into the source must still tear down the original DOM's subscription.
      view.dispatch({ effects: editorSetup.dataviewConfigurationChanged.of(null) })
      expect(subscribers.size).toBe(1)
      view.dispatch({ selection: { anchor: doc.indexOf('LIST FROM #project') } })
      expect(view.contentDOM.querySelector('.cm-lp-dataview')).toBeNull()
      expect(view.contentDOM.textContent).toContain('LIST FROM #project')
      expect(subscribers.size).toBe(0)
      expect(view.state.doc.toString()).toBe(doc)
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
