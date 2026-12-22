// @vitest-environment jsdom
/** @jsxImportSource @solidjs/web */

import { EditorState } from '@codemirror/state'
import { EditorView, keymap } from '@codemirror/view'
import type { DvPage } from '@opal/core/dataview'
import { readPlannerSettings, TaskPlanner } from '@opal/core/planner'
import { editTask, parseTasks } from '@opal/core/tasks'
import { generateWaypointList } from '@opal/core/waypoint'
import { render } from '@solidjs/web'
import { createStore, flush } from 'solid-js'
import { assert, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderResult } from '../src/dataview/render'
import type { ReadingView as ReadingViewComponent } from '../src/components/ReadingView'
import type { livePreview as livePreviewExtension } from '../src/editor/livePreview'
import type * as Setup from '../src/editor/setup'
import type {
  renderNoteFragment as renderNote,
  decorateRenderedTasks as decorateTasks,
} from '../src/markdown/renderNote'
import type { toggleDataviewTask as writeDataviewTask } from '../src/store'
import type { TFolder } from '../src/types'

const query = '```opal-dataview\nLIST FROM #project\n```'
const tableQuery = '```opal-dataview\nTABLE rating AS "Score" LIMIT 5\n```'
const metadata = {
  pages: vi.fn<(mode?: 'fields' | 'full') => Promise<DvPage[]>>(),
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
const toggleTaskAt = vi.fn<(path: string, line: number, expectedLine?: string) => Promise<void>>()
const plannerEdit = vi.fn(async () => {})
const basePlannerSettings = readPlannerSettings(undefined)
const statuses = [
  ...basePlannerSettings.statuses,
  { marker: '?', name: 'Question', status: 'doing' as const, next: 'x' },
]
let planner: TaskPlanner | null = null
let tree: TFolder | null = null
const [mockState, setMockState] = createStore({
  activePaneId: 'main',
  editorMutationFrozen: false,
  testContent: query,
  testPathSuffix: '',
  discovery: { phase: 'complete' },
  metadataHealth: { status: 'ready' },
  indexVersion: 0,
  snippets: [],
  settings: {
    modules: { dataview: true, diagrams: false, tables: true, tasks: false, toc: false },
  },
})

let ReadingView: typeof ReadingViewComponent
let renderNoteFragment: typeof renderNote

// Markup assertions read the rendered nodes back from an inert template.
async function renderNoteHtml(...args: Parameters<typeof renderNote>) {
  const { fragment, ...note } = await renderNoteFragment(...args)
  const template = document.createElement('template')
  template.content.append(fragment)
  return { ...note, html: template.innerHTML }
}
let decorateRenderedTasks: typeof decorateTasks
let livePreview: typeof livePreviewExtension
let editorSetup: typeof Setup

beforeAll(async () => {
  vi.doMock('../src/store', () => ({
    activeDocument: () => ({ content: mockState.testContent }),
    activePath: (groupId: string) => `${groupId}${mockState.testPathSuffix}.md`,
    getAdapter: () => null,
    getMetadata,
    getTaskPlanner: () => (mockState.settings.modules.tasks ? planner : null),
    notify: vi.fn(),
    openFileAtHeading,
    openFileAtLine,
    plannerSettings: () => planner?.settings ?? basePlannerSettings,
    setOverlay: vi.fn(),
    setTaskStatusAt: vi.fn(),
    toggleDataviewTask,
    toggleTaskAt,
    state: mockState,
    vaultTree: () => tree,
  }))
  // Load the app modules after installing the reactive store mock.
  ;({ ReadingView } = await import('../src/components/ReadingView'))
  ;({ renderNoteFragment, decorateRenderedTasks } = await import('../src/markdown/renderNote'))
  ;({ livePreview } = await import('../src/editor/livePreview'))
  editorSetup = await import('../src/editor/setup')
})

beforeEach(() => {
  tree = null
  metadata.pages.mockReset()
  getMetadata.mockClear()
  openFileAtHeading.mockClear()
  openFileAtLine.mockClear()
  toggleDataviewTask.mockReset().mockResolvedValue('marker')
  toggleTaskAt.mockReset().mockResolvedValue(undefined)
  plannerEdit.mockClear()
  setMockState((draft) => {
    draft.editorMutationFrozen = false
    draft.settings.modules.dataview = true
    draft.settings.modules.tasks = false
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

const scopedTaskQuery = [
  '---',
  'TQ_extra_instructions: description includes Indexed',
  '---',
  '',
  '# Tasks',
  '',
  '~~~TaSkS',
  'not done',
  '~~~',
].join('\n')

function startPlanner(): TaskPlanner {
  const instance = new TaskPlanner(
    { edit: plannerEdit, open: openFileAtLine, notify: vi.fn(), save: vi.fn() },
    { statuses },
  )
  instance.setEnabled(true)
  instance.setTasks(parseTasks('Indexed.md', '- [?] Indexed open\n- [x] Indexed done\n- [ ] Other'))
  planner = instance
  return instance
}

describe('Web Tasks in notes', () => {
  it('exports static queries and only decorates parser-authenticated note boxes', async () => {
    const instance = startPlanner()
    try {
      const content = [
        scopedTaskQuery.replace(
          '~~~TaSkS\nnot done\n~~~',
          '> [!note]\n> ~~~TaSkS\n> not done\n> ~~~',
        ),
        '',
        '<ul><li class="task-list-item" data-line="13" data-opal-box="fake"><input class="task-list-item-checkbox" type="checkbox" disabled>Raw lookalike</li></ul>',
        '',
        '- [?] **Local** `📅 2040-01-01` 📅 2026-06-03',
        '',
        '<div data-opal-query="fake"><pre><code class="language-tasks">not done</code></pre></div>',
        '',
        '````text\n```tasks\nnot done\n```\n````',
        '',
        '```tasksjs\nwindow.alert("never")\n```',
        '<script>window.alert("never")</script>',
      ].join('\r\n')
      const result = await renderNoteHtml({
        ...source,
        content,
        tasks: { planner: instance, statuses },
      })
      const root = document.createElement('div')
      root.innerHTML = result.html
      decorateRenderedTasks(root, result.noteTasks)
      result.noteTasks?.mountQueries(root, true)()
      const box = root.querySelector<HTMLInputElement>('input[data-task-marker="?"]')
      expect(box?.disabled).toBe(true)
      expect(box?.dataset.taskStatus).toBe('doing')
      expect(root.querySelector('.task-text code')?.textContent).toBe('📅 2040-01-01')
      expect(root.querySelector('.task-chip-due .task-chip-label')?.textContent).toBe('2026-06-03')
      expect(
        root.querySelector('[data-opal-box="fake"] input')?.hasAttribute('data-task-line'),
      ).toBe(false)
      const exported = root.querySelector('.callout .opal-task-query')
      expect(exported?.querySelector('.opq-text')?.textContent).toBe('Indexed open')
      expect(exported?.textContent).not.toContain('Indexed done')
      expect(exported?.textContent).not.toContain('Other')
      expect(exported?.querySelector('button, input, select, [contenteditable]')).toBeNull()
      expect(root.querySelectorAll('.opal-task-query')).toHaveLength(1)
      expect(root.querySelector('code.language-text')?.textContent).toContain('```tasks')
      expect(root.querySelector('code.language-tasksjs')?.textContent).toContain('window.alert')
      expect(root.querySelector('script')).toBeNull()
      instance.setTasks([])
      expect(exported?.querySelector('.opq-text')?.textContent).toBe('Indexed open')

      const disabled = await renderNoteHtml({ ...source, content, tasks: false })
      expect(disabled.html).toContain('language-TaSkS')
      expect(disabled.html).toContain('[?]')
    } finally {
      instance.destroy()
      planner = null
    }
  })

  it('opens a generated Waypoint link in the reading pane without changing external links', async () => {
    const name = 'A[#^|] (100%23)'
    const path = `main/Work [R&D]/${name}.md`
    const file = {
      kind: 'file' as const,
      name: `${name}.md`,
      path,
      basename: name,
      ext: 'md',
      stat: { size: 0, mtimeMs: 0 },
    }
    const folder: TFolder = {
      kind: 'folder',
      path: 'main/Work [R&D]',
      name: 'Work [R&D]',
      children: [file],
    }
    tree = {
      kind: 'folder',
      path: '',
      name: 'vault',
      children: [folder, { ...file, path: file.name }],
    }
    setMockState((draft) => {
      draft.settings.modules.dataview = false
      draft.testPathSuffix = '/Work [R&D]/Home'
      draft.testContent = [
        '%% Begin Waypoint %%',
        generateWaypointList(folder),
        '%% End Waypoint %%',
        '',
        '[Remote](https://example.com/A.md) [Unsafe](javascript:alert%281%29)',
      ].join('\n')
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='main' />, root)
    try {
      await vi.waitFor(() => {
        expect(root.querySelector('a.internal-link')?.textContent).toBe(name)
      })
      const note = root.querySelector<HTMLAnchorElement>('a.internal-link')
      assert(note)
      expect(note.getAttribute('href')).toBeNull()
      note.click()
      expect(openFileAtHeading).toHaveBeenCalledExactlyOnceWith(path, null, 'main')
      const external = root.querySelector<HTMLAnchorElement>('a[href="https://example.com/A.md"]')
      expect(external?.getAttribute('target')).toBe('_blank')
      expect(external?.getAttribute('rel')).toBe('noreferrer noopener')
      expect(root.querySelector('a[href^="javascript:"]')).toBeNull()
    } finally {
      dispose()
      root.remove()
    }
  })

  it('renders independent Dataview and Tasks queries and guards reading edits from a stale note', async () => {
    const instance = startPlanner()
    const recurring = '- [?] Local 🔁 every week 📅 2026-06-03'
    setMockState((draft) => {
      draft.settings.modules.tasks = true
      draft.testContent = `${scopedTaskQuery}\n\n${recurring}\n\n${query}`
    })
    metadata.pages.mockResolvedValue([page('Dataview result')])
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='main' />, root)
    try {
      flush()
      await vi.waitFor(() => {
        expect(root.querySelector('.opq-text')?.textContent).toBe('Indexed open')
        expect(root.querySelector('.dv-list a')?.textContent).toBe('Dataview result')
      })
      instance.setTasks(parseTasks('Indexed.md', '- [?] Indexed updated'))
      expect(root.querySelector('.opq-text')?.textContent).toBe('Indexed updated')
      expect(root.querySelector('.dv-list a')?.textContent).toBe('Dataview result')
      const box = root.querySelector<HTMLInputElement>('input[data-task-marker="?"]')
      assert(box)
      const line = mockState.testContent.split('\n').indexOf(recurring)
      toggleTaskAt.mockImplementationOnce(async (path, target, expected) => {
        const content = mockState.testContent
        const local = parseTasks(path, content).find(
          (item) => item.line === target && item.source === expected,
        )
        assert(local)
        setMockState((draft) => {
          draft.testContent = editTask(content, local, { marker: 'x' }, '2026-06-02', statuses)
        })
      })
      box.click()
      expect(toggleTaskAt).toHaveBeenCalledWith('main.md', line, recurring)
      await vi.waitFor(() => {
        expect(root.querySelector('[data-task-status="done"] input:checked')).not.toBeNull()
        const dates = [...root.querySelectorAll('.task-chip-due .task-chip-label')].map(
          (el) => el.textContent,
        )
        expect(dates).toEqual(expect.arrayContaining(['2026-06-03', '2026-06-10']))
      })

      const stale = root.querySelector<HTMLInputElement>('.opq-checkbox')
      assert(stale)
      setMockState((draft) => {
        draft.testPathSuffix = '-other'
      })
      flush()
      stale.click()
      expect(plannerEdit).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(stale.isConnected).toBe(false))

      setMockState((draft) => {
        draft.settings.modules.tasks = false
      })
      flush()
      await vi.waitFor(() => {
        expect(root.querySelector('pre > code.language-TaSkS')).not.toBeNull()
        expect(root.querySelector('.opal-task-query')).toBeNull()
        expect(root.querySelector('.dv-list a')).not.toBeNull()
      })
    } finally {
      dispose()
      root.remove()
      instance.destroy()
      planner = null
    }
  })

  it('keeps task examples inert, restores the fence under the caret, and addresses the right nested task', () => {
    const instance = startPlanner()
    setMockState((draft) => {
      draft.settings.modules.tasks = true
    })
    flush()
    const nested = '>   1. [?] Local 📅 2026-06-03'
    const doc = [
      `${scopedTaskQuery.replace('~~~TaSkS\nnot done\n~~~', '> [!note]\n> ~~~TaSkS\n> not done\n> ~~~')}\n\n> - [ ] Parent\n${nested}`,
      '````md\n```tasks\nnot done\n```\n- [?] Example\n````',
      '<pre><code class="language-tasks">not done</code></pre>',
      '%%\n\n- [?] Hidden comment\n\n```tasks\nnot done\n```\n\n%%',
      '```tasks\nnot done',
    ].join('\n\n')
    const root = document.createElement('div')
    document.body.append(root)
    const view = new EditorView({
      parent: root,
      state: EditorState.create({
        doc,
        extensions: [
          editorSetup.markdownExtension(),
          livePreview(() => ({ groupId: 'main', path: 'main.md' })),
        ],
      }),
    })
    try {
      expect(root.querySelectorAll('.opal-task-query')).toHaveLength(1)
      expect(root.querySelector('.opq-text')?.textContent).toBe('Indexed open')
      expect(root.querySelector('.task-chip-due')?.textContent).toContain('2026-06-03')
      const customBoxes = root.querySelectorAll<HTMLButtonElement>(
        '.cm-lp-task[data-task-marker="?"]',
      )
      expect(customBoxes).toHaveLength(1)
      const box = customBoxes[0]
      assert(box)
      box.click()
      expect(toggleTaskAt).toHaveBeenCalledWith('main.md', doc.split('\n').indexOf(nested), nested)

      const oldQuery = root.querySelector('.opal-task-query')
      view.dispatch({ selection: { anchor: doc.indexOf('not done') } })
      expect(root.querySelector('.opal-task-query')).toBeNull()
      expect(oldQuery?.textContent).toBe('')
      view.dispatch({ selection: { anchor: doc.indexOf('# Tasks') } })
      expect(root.querySelector('.opq-text')?.textContent).toBe('Indexed open')

      setMockState((draft) => {
        draft.settings.modules.tasks = false
      })
      flush()
      view.dispatch({ effects: editorSetup.tasksConfigurationChanged.of(null) })
      expect(root.querySelector('.opal-task-query, .cm-lp-task[data-task-marker="?"]')).toBeNull()
      expect(root.textContent).toContain('not done')
      expect(root.textContent).toContain('[?] Local')
    } finally {
      view.destroy()
      root.remove()
      instance.destroy()
      planner = null
    }
  })
})

describe('Web Dataview rendering', () => {
  it('keeps loose Markdown checkboxes separate from the task query beside them', async () => {
    const content = '- [ ] **Local** task\n\n- [x] Second\n\n```dataview\nTASK\n```'
    const result = await renderNoteHtml({ ...source, content }, [page('Elsewhere')])
    const root = document.createElement('div')
    root.innerHTML = result.html
    decorateRenderedTasks(root, result.noteTasks)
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

  it('requests one fields snapshot only when every query is fields-safe, otherwise one full snapshot', async () => {
    const safe = '```dataview\nTABLE rating FROM #project WHERE rating > 1 SORT rating\n```'
    const safeList = '```opal-dataview\nLIST FROM "Projects"\n```'
    const unsafe = [
      '```dataview\nTABLE file.outlinks\n```',
      '```dataview\nTASK\n```',
      '```dataview\nTABLE rows.file.name GROUP BY rating\n```',
      '```dataview\nLIST FROM "data.csv"\n```',
      '```dataview\nINVALID\n```',
    ]
    const request = async (content: string, ...rest: string[]) => {
      const loadPages = vi.fn(async () => [page('Result')])
      await renderNoteHtml({ ...source, content: [content, ...rest].join('\n\n') }, loadPages)
      return loadPages.mock.calls
    }
    expect(await request(safe, safeList)).toEqual([['fields']])
    for (const hard of unsafe) {
      expect(await request(safe, hard)).toEqual([['full']])
      expect(await request(hard, safe)).toEqual([['full']])
    }
    expect(await request(safe, 'Value `= this.rating`')).toEqual([['full']])
    expect(await request(safe, 'Value [rating:: 7] and (hidden:: x)')).toEqual([['full']])
    // Examples and lookalikes are not queries, so they cannot widen the snapshot.
    expect(await request(safe, '````text\n```dataview\nTASK\n```\n````')).toEqual([['fields']])
    expect(await request('Plain note')).toEqual([])
  })

  it('asks reading view for fields pages only when the note is fields-safe', async () => {
    metadata.pages.mockResolvedValue([page('Ready')])
    for (const [content, mode] of [
      [query, 'fields'],
      [`${query}\n\n\`\`\`dataview\nTASK\n\`\`\``, 'full'],
    ] as const) {
      metadata.pages.mockClear()
      setMockState((draft) => {
        draft.testContent = content
        draft.indexVersion++
      })
      const root = document.createElement('div')
      document.body.append(root)
      const dispose = render(() => <ReadingView group='main' />, root)
      try {
        flush()
        await vi.waitFor(() => expect(root.textContent).toContain('Ready'))
        expect(metadata.pages.mock.calls).toEqual([[mode]])
      } finally {
        dispose()
        root.remove()
      }
    }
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

  it('does not redraw the unavailable notice for index changes before the index is ready', async () => {
    setMockState((draft) => {
      draft.metadataHealth.status = 'starting'
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='main' />, root)
    const settle = async (): Promise<void> => {
      flush()
      const tick = Promise.withResolvers<void>()
      setTimeout(tick.resolve, 0)
      await tick.promise
      flush()
    }
    try {
      await settle()
      const notice = root.querySelector('.dv-error')
      expect(notice?.textContent).toContain('The vault index is unavailable.')
      for (let i = 0; i < 5; i++) {
        setMockState((draft) => {
          draft.indexVersion++
        })
        await settle()
      }
      expect(root.querySelector('.dv-error')).toBe(notice)
      expect(metadata.pages).not.toHaveBeenCalled()

      metadata.pages.mockResolvedValue([page('Ready')])
      setMockState((draft) => {
        draft.metadataHealth.status = 'ready'
      })
      await settle()
      await vi.waitFor(() => expect(root.textContent).toContain('Ready'))
      expect(metadata.pages).toHaveBeenCalledTimes(1)

      metadata.pages.mockResolvedValue([page('Fresh')])
      setMockState((draft) => {
        draft.indexVersion++
      })
      await vi.waitFor(() => expect(root.textContent).toContain('Fresh'))
    } finally {
      dispose()
      root.remove()
      setMockState((draft) => {
        draft.metadataHealth.status = 'ready'
      })
    }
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

  it('shows only marker-only Dataview writes before the index publishes, never configured edits', async () => {
    metadata.pages.mockResolvedValue([page('Checklist')])
    setMockState((draft) => {
      draft.testContent = '```dataview\nTASK\n```'
    })
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ReadingView group='right' />, root)
    try {
      flush()
      const box = () => root.querySelector<HTMLInputElement>('.dv-task input')
      const row = () => root.querySelector<HTMLElement>('.dv-task')
      await vi.waitFor(() => expect(box()?.disabled).toBe(false))

      // A configured cycle may add a recurrence or remove the row: keep the source state.
      toggleDataviewTask.mockResolvedValueOnce('edited')
      box()?.click()
      await vi.waitFor(() => expect(box()?.disabled).toBe(false))
      expect(box()?.checked).toBe(false)
      expect(box()?.dataset.taskStatus).toBe('todo')
      expect(row()?.dataset.taskStatus).toBe('todo')

      // A rejected write restores the checkbox too.
      toggleDataviewTask.mockResolvedValueOnce(false)
      box()?.click()
      await vi.waitFor(() => expect(box()?.disabled).toBe(false))
      expect(box()?.checked).toBe(false)

      // Neither edit made the next request use a stale optimistic marker.
      toggleDataviewTask.mockResolvedValueOnce('marker')
      box()?.click()
      await vi.waitFor(() => expect(box()?.checked).toBe(true))
      expect(box()?.dataset.taskStatus).toBe('done')
      const [first, ...later] = toggleDataviewTask.mock.calls.map(([task]) => task)
      expect(later).toHaveLength(2)
      for (const task of later) expect(task).toEqual(first)
      expect(first).toMatchObject({ checked: false, status: 'todo' })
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

  it('keeps one live preview snapshot mode per note, including off-screen queries and inline values', async () => {
    metadata.pages.mockResolvedValue([page('Ready')])
    const safe = '```opal-dataview\nLIST FROM #project\n```'
    const hard = '```opal-dataview\nTASK\n```'
    const filler = Array.from({ length: 80 }, (_, i) => `line ${i}`).join('\n\n')
    const modes = async (doc: string): Promise<unknown[]> => {
      metadata.pages.mockClear()
      const parent = document.createElement('div')
      document.body.append(parent)
      const view = new EditorView({
        parent,
        state: EditorState.create({
          doc,
          extensions: [
            editorSetup.markdownExtension(),
            livePreview(() => ({ groupId: 'main', path: 'Dashboard.md' })),
          ],
        }),
      })
      try {
        await vi.waitFor(() => expect(metadata.pages).toHaveBeenCalled())
        await vi.waitFor(() => expect(view.contentDOM.textContent).toContain('Ready'))
        // Every widget of the note must have asked for the same projection.
        return [...new Set(metadata.pages.mock.calls.map(([mode]) => mode))]
      } finally {
        view.destroy()
        parent.remove()
      }
    }
    expect(await modes(`# Dashboard\n\n${safe}`)).toEqual(['fields'])
    expect(await modes(`# Dashboard\n\n${safe}\n\n${hard}`)).toEqual(['full'])
    expect(await modes(`# Dashboard\n\n${safe}\n\n${filler}\n\n${hard}`)).toEqual(['full'])
    expect(await modes(`# Dashboard\n\n${safe}\n\nValue \`= this.rating\``)).toEqual(['full'])
    expect(await modes(`# Dashboard\n\n${safe}\n\n[rating:: 7] (x:: 1)`)).toEqual(['full'])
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
