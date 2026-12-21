// @vitest-environment jsdom
// happy-dom fires synchronous selectionchange during focus, reversing backward selections.

import { history, redo, undo } from '@codemirror/commands'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tabPanelDomId } from '../src/components/TabStrip'
import { overlayFocusTracker } from '../src/components/ui/overlayFocus'
import { getCommand, runCommand } from '../src/plugins/api'
import { registerBuiltins } from '../src/plugins/builtins'

const active = vi.hoisted(() => ({
  path: 'Reports/Planning/Note.MD',
  state: {
    status: 'ready',
    activePaneId: 'target',
    editorMutationFrozen: false,
    mode: 'live',
    settings: { modules: { toc: true } },
    ui: { planner: false },
  },
  notify: vi.fn(),
}))

vi.mock('../src/store', () => ({
  activePath: () => active.path,
  state: active.state,
  notify: active.notify,
  insertTemplate: vi.fn(),
  configureFolderTemplates: vi.fn(),
  rebuildWaypointMembership: vi.fn(),
}))

const tocId = 'opal:insert-toc'

let fixture: HTMLDivElement
const views: EditorView[] = []

function editor(doc: string, anchor: number, head = anchor, pane = 'target', readOnly = false) {
  const panel = document.createElement('div')
  panel.id = tabPanelDomId(pane)
  const parent = document.createElement('div')
  parent.className = 'editor-cm'
  panel.append(parent)
  fixture.append(panel)
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc,
      selection: { anchor, head },
      extensions: [history(), EditorState.readOnly.of(readOnly)],
    }),
  })
  views.push(view)
  return view
}

beforeEach(() => {
  active.path = 'Reports/Planning/Note.MD'
  active.state.editorMutationFrozen = false
  active.state.mode = 'live'
  active.state.settings.modules.toc = true
  active.state.ui.planner = false
  active.notify.mockClear()
  fixture = document.createElement('div')
  document.body.append(fixture)
  registerBuiltins()
})

afterEach(() => {
  for (const view of views.splice(0)) view.destroy()
  fixture.remove()
  vi.useRealTimers()
})

describe('Insert table of contents', () => {
  it('takes palette focus to the active editor and preserves a backward selection through undo', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const other = editor('# Another note', 0, 0, 'other')
    const body = 'select this\n\n## Detail\n'
    const prefix = '# Overview\n\n'
    const doc = prefix + body
    const view = editor(doc, prefix.length + 6, prefix.length)
    const selection = view.state.selection
    const generated =
      '%% Begin TOC %%\n- [[Reports/Planning/Note#Overview|Overview]]\n\t- [[Reports/Planning/Note#Detail|Detail]]\n%% End TOC %%\n'
    const palette = document.createElement('input')
    fixture.append(palette)
    other.focus()
    overlayFocusTracker.enter()
    palette.focus()
    overlayFocusTracker.exit()

    await runCommand(tocId)
    vi.advanceTimersByTime(0)

    expect(document.activeElement).toBe(view.contentDOM)
    expect(other.state.doc.toString()).toBe('# Another note')
    expect(view.state.doc.toString()).toBe(prefix + generated + body)
    const { anchor, head } = view.state.selection.main
    expect(head).toBe(prefix.length + generated.length)
    expect(anchor).toBe(head + 6)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    expect(view.state.selection.eq(selection)).toBe(true)
    expect(undo(view)).toBe(false)
  })

  it('redoes the generated table with its caret and keeps typing in separate steps', async () => {
    const doc = '# Overview\n\nbody'
    const view = editor(doc, doc.length)
    await runCommand(tocId)
    const generated = view.state
    expect(generated.doc.toString()).toContain('%% Begin TOC %%')
    view.dispatch({ ...view.state.replaceSelection('!'), userEvent: 'input.type' })
    const typed = view.state.doc.toString()

    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(generated.doc.toString())
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    expect(view.state.selection.main.head).toBe(doc.length)
    expect(redo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(generated.doc.toString())
    expect(view.state.selection.eq(generated.selection)).toBe(true)
    expect(redo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(typed)
    expect(redo(view)).toBe(false)
  })

  it('refreshes the existing marker instead of inserting at the cursor and does not add a second history entry', async () => {
    const doc = '%% toc %%\n\n# Overview\n\nKeep this text'
    const view = editor(doc, doc.length)
    expect(getCommand(tocId)?.name).toBe('Insert table of contents')

    await runCommand(tocId)
    const expanded = view.state.doc
    expect(expanded.toString()).toBe(
      '%% Begin TOC %%\n- [[Reports/Planning/Note#Overview|Overview]]\n%% End TOC %%\n\n# Overview\n\nKeep this text',
    )
    expect(view.state.selection.main.head).toBe(expanded.length)

    await runCommand(tocId)
    expect(view.state.doc).toBe(expanded)
    expect(undo(view)).toBe(true)
    expect(view.state.doc.toString()).toBe(doc)
    expect(undo(view)).toBe(false)
  })

  it.each([
    ['ordinary text', 'ordinary', 'This note has no headings.'],
    [
      '# Overview\n\n```md\ninside code\n```',
      'inside',
      'Cannot safely insert or update the table of contents here.',
    ],
  ])('does not edit %j when insertion is not possible', async (doc, point, notice) => {
    const view = editor(doc, doc.indexOf(point))
    await runCommand(tocId)
    expect(active.notify).toHaveBeenCalledExactlyOnceWith(notice)
    expect(view.state.doc.toString()).toBe(doc)
    expect(undo(view)).toBe(false)
  })

  it.each([
    [
      'disabled TOC',
      () => {
        active.state.settings.modules.toc = false
      },
    ],
    [
      'canvas',
      () => {
        active.path = 'Board.opalcanvas'
      },
    ],
    [
      'frozen mutations',
      () => {
        active.state.editorMutationFrozen = true
      },
    ],
    [
      'reading view',
      () => {
        active.state.mode = 'read'
      },
    ],
    [
      'planner',
      () => {
        active.state.ui.planner = true
      },
    ],
  ] as const)('is unavailable with %s and rejects stale execution', async (_label, block) => {
    const doc = '# Overview\n\nbody'
    const view = editor(doc, doc.length)
    const command = getCommand(tocId)
    expect(command?.enabled?.()).toBe(true)
    block()
    expect(command?.enabled?.()).toBe(false)
    await command?.run()
    expect(view.state.doc.toString()).toBe(doc)
    expect(active.notify).not.toHaveBeenCalled()
  })

  it('is unavailable without an editable CodeMirror view', async () => {
    const command = getCommand(tocId)
    expect(command?.enabled?.()).toBe(false)
    const doc = '# Overview'
    const view = editor(doc, 0, 0, 'target', true)
    expect(command?.enabled?.()).toBe(false)
    await runCommand(tocId)
    expect(view.state.doc.toString()).toBe(doc)
  })
})
