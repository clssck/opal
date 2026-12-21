/// <reference types="bun" />
import { EditorState, Transaction } from '@codemirror/state'
import { TOC_BEGIN, TOC_END } from '@opal/core/toc'
import { afterAll, expect, mock, spyOn, test } from 'bun:test'
import type { Command, Editor, EditorPosition, MarkdownFileInfo, Plugin, TFile } from 'obsidian'
import * as obsidian from './obsidian'

// A static import would load the fence code before the shared test host replaces `obsidian`.
void mock.module('obsidian', () => obsidian)
const { NativeToc } = await import('../src/toc')

// Just enough DOM for the toc fence: tree, classes, focus, and delegated events.
class Dom {
  activeElement: Node | null = null
}
type Listener = (event: unknown) => void
class Node {
  children: Node[] = []
  attrs = new Map<string, string>()
  css = new Map<string, string>()
  listeners = new Map<string, Listener[]>()
  text = ''
  cls = ''
  tabIndex = 0
  constructor(
    readonly tag: string,
    readonly ownerDocument: Dom,
    private readonly parent?: Node,
  ) {}

  createEl(
    tag: string,
    options: { cls?: string; text?: string; attr?: Record<string, string> } = {},
  ) {
    const child = new Node(tag, this.ownerDocument, this)
    child.cls = options.cls ?? ''
    child.text = options.text ?? ''
    for (const [name, value] of Object.entries(options.attr ?? {})) child.attrs.set(name, value)
    this.children.push(child)
    return child
  }

  empty() {
    this.children = []
    this.text = ''
  }

  setCssProps(props: Record<string, string>) {
    for (const [name, value] of Object.entries(props)) this.css.set(name, value)
  }

  focus() {
    this.ownerDocument.activeElement = this
  }

  contains(other: Node | null): boolean {
    return other === this || this.children.some((child) => child.contains(other))
  }

  closest(selector: string): Node | null {
    const [tag, cls] = selector.split('.')
    if (this.tag === tag && this.cls.split(' ').includes(cls)) return this
    return this.parent?.closest(selector) ?? null
  }

  querySelectorAll(selector: string): Node[] {
    const [tag, cls] = selector.split('.')
    return this.children.flatMap((child) => [
      ...(child.tag === tag && child.cls.split(' ').includes(cls) ? [child] : []),
      ...child.querySelectorAll(selector),
    ])
  }

  get dataset() {
    return { index: this.attrs.get('data-index') }
  }

  get textContent() {
    return this.text
  }
}
class Pointer {
  prevented = false
  stopped = false
  readonly button = 0
  constructor(readonly target: Node) {}
  preventDefault() {
    this.prevented = true
  }

  stopPropagation() {
    this.stopped = true
  }
}

// Component.registerDomEvent is a no-op in the shared host; record the listener instead.
const register = spyOn(obsidian.Component.prototype, 'registerDomEvent').mockImplementation(((
  el: Node,
  type: string,
  listener: Listener,
) => {
  el.listeners.set(type, [...(el.listeners.get(type) ?? []), listener])
}) as never)
afterAll(() => {
  register.mockRestore()
})

class Folder {
  constructor(
    public path: string,
    readonly parent: Folder | null = null,
  ) {}
}

class Note {
  parent: Folder | null = null
  constructor(
    public path: string,
    public text: string,
  ) {}

  get extension() {
    return this.path.slice(this.path.lastIndexOf('.') + 1)
  }
}

class Draft {
  private state: EditorState
  readonly editor = this as unknown as Editor
  cursor = 0
  writes = 0
  error?: Error

  constructor(
    readonly file: Note,
    private readonly changed: (tr: Transaction) => void,
    text: string,
  ) {
    this.state = EditorState.create({ doc: text })
  }

  getValue() {
    return this.state.doc.toString()
  }

  getCursor() {
    return { line: this.cursor, ch: 0 }
  }

  offsetToPos(offset: number) {
    const line = this.state.doc.lineAt(offset)
    return { line: line.number - 1, ch: offset - line.from }
  }

  replaceRange(insert: string, from: EditorPosition, to: EditorPosition, origin: string) {
    if (this.error) throw this.error
    const doc = this.state.doc
    this.writes++
    this.apply(
      this.state.update({
        changes: {
          from: doc.line(from.line + 1).from + from.ch,
          to: doc.line(to.line + 1).from + to.ch,
          insert,
        },
        userEvent: origin,
      }),
    )
  }

  change(insert: string, event = 'input.type', remote = false) {
    this.apply(
      this.state.update({
        changes: { from: 0, to: this.state.doc.length, insert },
        userEvent: event,
        annotations: Transaction.remote.of(remote),
      }),
    )
  }

  private apply(tr: Transaction) {
    this.state = tr.state
    if (tr.docChanged) this.changed(tr)
  }
}

function fixture(enabled = true) {
  const files = new Map<string, Note>()
  const folders = new Map<string, Folder>()
  const drafts = new Set<Draft>()
  const reads: string[] = []
  const notices: string[] = []
  type Event = 'modify' | 'rename' | 'delete'
  const listeners = new Map<Event, (entry: Note | Folder) => void>()
  let check: NonNullable<Command['editorCheckCallback']>
  let cleanup: () => void
  let active: Draft | undefined
  let held: Promise<void> | undefined
  const dom = new Dom()
  const caches = new Map<string, { headings: unknown[] }>()
  const processors = new Map<string, (source: string, el: Node, context: unknown) => void>()
  const children: Array<InstanceType<typeof obsidian.MarkdownRenderChild>> = []
  const leaves: unknown[] = []
  const navigation: unknown[] = []
  let changed: ((file: Note) => void) | undefined
  let openFailure: Error | undefined
  const info = (draft: Draft) => ({
    file: draft.file,
    editor: draft.editor,
    getMode: () => 'source',
  })
  const host = new NativeToc(
    {
      app: {
        metadataCache: {
          on: (_event: string, fn: (file: Note) => void) => {
            changed = fn
          },
          getCache: (path: string) => caches.get(path) ?? null,
        },
        vault: {
          getFileByPath: (path: string) => files.get(path) ?? null,
          on: (event: Event, fn: (entry: Note | Folder) => void) => listeners.set(event, fn),
          async read(file: Note) {
            reads.push(file.path)
            const saved = file.text
            const wait = held
            held = undefined
            if (wait) await wait
            return saved
          },
        },
        workspace: {
          get activeEditor() {
            return active && info(active)
          },
          getLeavesOfType: () => [
            ...[...drafts].map((draft) => ({ view: info(draft) })),
            ...leaves,
          ],
          setActiveLeaf: (leaf: unknown, state: unknown) =>
            navigation.push(['active', leaf, state]),
          getLeaf: (target: unknown) => ({
            openFile: async (file: Note, state: unknown) => {
              if (openFailure) throw openFailure
              navigation.push(['open', target, file.path, state])
            },
          }),
        },
      },
      addCommand: (command: Command) => {
        check = command.editorCheckCallback!
      },
      registerMarkdownCodeBlockProcessor: (
        language: string,
        fn: (source: string, el: Node, context: unknown) => void,
      ) => {
        processors.set(language, fn)
      },
      registerEvent: () => {},
      register: (fn: () => void) => {
        cleanup = fn
      },
    } as unknown as Plugin,
    enabled,
    (message) => {
      notices.push(message)
    },
  )

  return {
    host,
    reads,
    notices,
    folder(path: string) {
      const folder = new Folder(path)
      folders.set(path, folder)
      return folder
    },
    note(path: string, text: string) {
      const file = new Note(path, text)
      file.parent = folders.get(path.slice(0, path.lastIndexOf('/'))) ?? null
      files.set(path, file)
      return file
    },
    open(file: Note, text = file.text) {
      const draft = new Draft(
        file,
        (tr) => host.edited(file as unknown as TFile, draft.editor, [tr]),
        text,
      )
      drafts.add(draft)
      active = draft
      return draft
    },
    close(draft: Draft) {
      drafts.delete(draft)
      if (active === draft) active = undefined
    },
    focus(draft: Draft) {
      active = draft
    },
    command(draft: Draft, checking = false) {
      return check(checking, draft.editor, info(draft) as unknown as MarkdownFileInfo)
    },
    async save(file: Note, text: string) {
      file.text = text
      listeners.get('modify')?.(file)
      await Promise.resolve()
    },
    move(file: Note, path: string) {
      files.delete(file.path)
      file.path = path
      files.set(path, file)
      listeners.get('rename')?.(file)
    },
    moveFolder(folder: Folder, path: string) {
      // Snapshot the affected entries before re-keying the map.
      const moving = [...files].filter(([, file]) => file.parent === folder)
      for (const [filePath, file] of moving) {
        files.delete(filePath)
        file.path = path + filePath.slice(folder.path.length)
        files.set(file.path, file)
      }
      folder.path = path
      listeners.get('rename')?.(folder)
    },
    holdRead() {
      const gate = Promise.withResolvers<void>()
      held = gate.promise
      return async () => {
        gate.resolve()
        await Promise.resolve()
        await Promise.resolve()
      }
    },
    unload() {
      cleanup()
    },
    navigation,
    dom,
    // Headings as [level, text, line] in the metadata cache, then its change event.
    headings(path: string, headings: Array<[number, string, number]>, notify = true) {
      caches.set(path, {
        headings: headings.map(([level, heading, line]) => ({
          level,
          heading,
          position: { start: { line, col: 0, offset: 0 }, end: { line, col: 0, offset: 0 } },
        })),
      })
      const file = files.get(path)
      if (file && notify) changed?.(file)
    },
    fence(path: string, source = '') {
      const el = new Node('div', dom)
      const before = children.length
      processors.get('toc')!(source, el, {
        sourcePath: path,
        addChild: (child: InstanceType<typeof obsidian.MarkdownRenderChild>) => {
          children.push(child)
        },
      })
      return { el, block: children[before] }
    },
    // A Reading or Live Preview pane showing the note, with `el` inside it.
    pane(file: Note, el: Node) {
      const view = Object.assign(new obsidian.MarkdownView(), {
        file,
        containerEl: { contains: (node: Node) => el.contains(node) },
        getMode: () => 'preview',
      })
      leaves.push({
        view,
        setEphemeralState: (state: unknown) => navigation.push(['state', state]),
      })
      return leaves.at(-1)
    },
    failOpen(error?: Error) {
      openFailure = error
    },
  }
}

function click(el: Node, target: Node) {
  const event = new Pointer(target)
  for (const listener of el.listeners.get('click') ?? []) listener(event)
  return event
}

const marked = (heading: string) => `# ${heading}\n\n%% toc %%\n`
const toc = (path: string, heading: string) =>
  `${TOC_BEGIN}\n- [[${path}#${heading}|${heading}]]\n${TOC_END}`

test('manual TOC uses the cursor line and vault path, then refreshes in place without duplicates', () => {
  const f = fixture()
  const draft = f.open(f.note('areas/Work/Plan.md', 'Preface\n# First\n'))
  draft.cursor = 1
  expect(f.command(draft, true)).toBe(true)
  expect(draft.getValue()).toBe('Preface\n# First\n')
  expect(f.command(draft)).toBe(true)
  expect(draft.getValue()).toBe(`Preface\n${toc('areas/Work/Plan', 'First')}\n# First\n`)
  draft.change(draft.getValue().replace('# First', '# Second'))
  draft.cursor = 0
  f.command(draft)
  expect(draft.getValue()).toBe(`Preface\n${toc('areas/Work/Plan', 'Second')}\n# Second\n`)
  f.command(draft)
  expect(draft.writes).toBe(2)
})

test('manual TOC reports missing headings, protected locations, conflicts and failed editor edits', () => {
  const f = fixture()
  const file = f.note('Plan.md', 'No title')
  const draft = f.open(file)
  f.command(draft)
  expect(f.notices.pop()).toBe('This note has no headings.')
  draft.change('# Title\n```text\nhello\n```\n')
  draft.cursor = 2
  f.command(draft)
  expect(f.notices.pop()).toMatch(/move the cursor/i)

  const split = f.open(file, '# Other version')
  f.focus(draft)
  draft.cursor = 0
  f.command(draft)
  expect(f.notices.pop()).toMatch(/conflicting open editors/i)
  f.close(split)
  draft.error = new Error('Editor update failed')
  f.command(draft)
  expect(f.notices.pop()).toBe('Editor update failed')
  expect(draft.getValue()).toBe('# Title\n```text\nhello\n```\n')
})

test('only a real user edit of a Markdown draft can arm a TOC refresh', async () => {
  const f = fixture()
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  await f.save(file, marked('External'))
  draft.change(marked('Plugin'), 'opal-template')
  await f.save(file, draft.getValue())
  draft.change(marked('Remote'), 'input.type', true)
  await f.save(file, draft.getValue())
  draft.change(marked('User'))
  draft.change(marked('Reloaded'), 'setValue')
  await f.save(file, draft.getValue())
  const other = f.open(f.note('Other.md', 'No marker'))
  draft.change(marked('Background'))
  await f.save(file, draft.getValue())
  other.change('# Still no marker')
  await f.save(other.file, other.getValue())
  const nonMarkdown = f.open(f.note('scratch.txt', marked('Text')))
  nonMarkdown.change(marked('Ignored'))
  expect(f.command(nonMarkdown, true)).toBe(false)
  await f.save(nonMarkdown.file, nonMarkdown.getValue())
  expect(f.reads).toEqual([])
  expect(draft.getValue()).toBe(marked('Background'))
})

test('a matching user save expands the marker only in the open editor and never loops', async () => {
  const f = fixture()
  const file = f.note('a/Plan.MD', marked('Before'))
  const draft = f.open(file)
  const split = f.open(file, marked('After'))
  f.focus(draft)
  draft.change(marked('After'), 'input.paste')
  const saved = draft.getValue().replaceAll('\n', '\r\n')
  await f.save(file, saved)
  expect(draft.getValue()).toBe(`# After\n\n${toc('a/Plan', 'After')}\n`)
  expect(split.getValue()).toBe(marked('After'))
  expect(file.text).toBe(saved)
  await f.save(file, draft.getValue())
  await f.save(file, draft.getValue())
  expect(f.reads).toEqual(['a/Plan.MD'])
  expect(draft.writes).toBe(1)

  f.close(split)
  draft.change(draft.getValue().slice('# After\n'.length), 'delete.selection')
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`\n${TOC_BEGIN}\n_(no headings)_\n${TOC_END}\n`)
})

test('undo and redo re-arm the refresh, and a stale undo save cannot consume a newer edit', async () => {
  const f = fixture()
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  draft.change(marked('After'), 'input.type')
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`# After\n\n${toc('Plan', 'After')}\n`)
  expect(draft.writes).toBe(1)

  // Undo restores the unexpanded marker, so the matching save expands it again.
  draft.change(marked('After'), 'undo')
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`# After\n\n${toc('Plan', 'After')}\n`)
  draft.change(marked('Before'), 'undo')
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`# Before\n\n${toc('Plan', 'Before')}\n`)
  draft.change(marked('After'), 'redo')
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`# After\n\n${toc('Plan', 'After')}\n`)

  // The save of an undo target that is no longer the draft must not consume a newer edit.
  draft.change(marked('Before'), 'undo')
  draft.change(marked('Latest'), 'input.type')
  await f.save(file, marked('Before'))
  expect(draft.getValue()).toBe(marked('Latest'))
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toBe(`# Latest\n\n${toc('Plan', 'Latest')}\n`)
})

test('a stale disk save cannot replace a newer draft or consume its later matching save', async () => {
  const f = fixture()
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  draft.change(marked('Current'))
  await f.save(file, marked('Previous'))
  expect(draft.getValue()).toBe(marked('Current'))
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toContain(toc('Plan', 'Current'))
})

test('an older concurrent read can neither overwrite nor cancel a later edited save', async () => {
  const f = fixture()
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  draft.change(marked('First'))
  const release = f.holdRead()
  await f.save(file, draft.getValue())
  draft.change(marked('Second'))
  await f.save(file, draft.getValue())
  await release()
  expect(draft.getValue()).toBe(`# Second\n\n${toc('Plan', 'Second')}\n`)
  expect(draft.writes).toBe(1)
})

test('a split conflict during a read or a closed editing pane cannot redirect a save', async () => {
  const f = fixture()
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  draft.change(marked('First'))
  let release = f.holdRead()
  await f.save(file, draft.getValue())
  const split = f.open(file, marked('Conflicting split'))
  await release()
  expect(f.notices).toEqual(['This note has conflicting open editors.'])
  expect(draft.getValue()).toBe(marked('First'))
  f.close(split)
  f.focus(draft)
  draft.change(marked('Second'))
  release = f.holdRead()
  await f.save(file, draft.getValue())
  f.close(draft)
  const reopened = f.open(file)
  await release()
  expect(reopened.getValue()).toBe(marked('Second'))
  expect(draft.getValue()).toBe(marked('Second'))
})

test('renames discard pre-rename work and new edits link to the new vault path', async () => {
  const f = fixture()
  const folder = f.folder('old')
  const file = f.note('old/Plan.md', marked('Before'))
  const draft = f.open(file)
  draft.change(marked('First'))
  let release = f.holdRead()
  await f.save(file, draft.getValue())
  f.move(file, 'old/Renamed.md')
  f.move(file, 'old/Plan.md')
  await release()
  expect(draft.getValue()).toBe(marked('First'))
  draft.change(marked('Second'))
  release = f.holdRead()
  await f.save(file, draft.getValue())
  f.moveFolder(folder, 'new')
  f.moveFolder(folder, 'old')
  await release()
  expect(draft.getValue()).toBe(marked('Second'))
  f.moveFolder(folder, 'new')
  draft.change(marked('After'))
  await f.save(file, draft.getValue())
  expect(draft.getValue()).toContain(toc('new/Plan', 'After'))
})

test('disabling and unloading invalidate both pending edits and in-flight reads', async () => {
  const f = fixture(false)
  const file = f.note('Plan.md', marked('Before'))
  const draft = f.open(file)
  expect(f.command(draft, true)).toBe(false)
  draft.change(marked('Disabled'))
  await f.save(file, draft.getValue())
  expect(f.reads).toEqual([])
  f.host.setEnabled(true)
  draft.change(marked('Enabled'))
  let release = f.holdRead()
  await f.save(file, draft.getValue())
  f.host.setEnabled(false)
  f.host.setEnabled(true)
  await release()
  expect(draft.getValue()).toBe(marked('Enabled'))
  draft.change(marked('Last'))
  release = f.holdRead()
  await f.save(file, draft.getValue())
  f.unload()
  await release()
  expect(draft.getValue()).toBe(marked('Last'))
  expect(f.command(draft, true)).toBe(false)
})

const LINK = 'a.opal-toc-link'
const depth = (link: Node) => link.css.get('--opal-toc-depth')

test('toc fence lists headings by depth and refreshes only for its own note', () => {
  const f = fixture()
  f.note('Plan.md', '')
  f.note('Other.md', '')
  const { el } = f.fence('Plan.md')
  expect(el.children[0].cls).toBe('opal-toc opal-toc-empty')
  expect(el.children[0].text).toBe('No headings in this note')

  f.headings('Plan.md', [
    [2, 'Intro', 0],
    [3, 'Detail', 3],
    [2, 'End', 6],
  ])
  const [nav] = el.children
  expect(nav.tag).toBe('nav')
  expect(nav.attrs.get('aria-label')).toBe('Table of contents')
  const links = () => el.querySelectorAll(LINK)
  expect(links().map((l) => [l.text, depth(l), l.attrs.get('href')])).toEqual([
    ['Intro', '0', '#'],
    ['Detail', '1', '#'],
    ['End', '0', '#'],
  ])

  f.headings('Other.md', [[1, 'Elsewhere', 0]])
  f.headings('Plan.md', [
    [2, 'Intro', 0],
    [3, 'Detail', 3],
    [2, 'End', 6],
  ])
  expect(el.children[0]).toBe(nav)
  f.headings('Plan.md', [[1, 'Only', 0]])
  expect(links().map((l) => [l.text, depth(l)])).toEqual([['Only', '0']])
})

test('toc fence follows the module toggle and stops with its block and the plugin', () => {
  const f = fixture(false)
  f.note('Plan.md', '')
  f.headings('Plan.md', [[1, 'Intro', 0]])
  const first = f.fence('Plan.md', 'toc source')
  const second = f.fence('Plan.md', 'toc source')
  const shown = (el: Node) => el.children.map((c) => [c.tag, c.children[0]?.text ?? c.text])
  expect(shown(first.el)).toEqual([['pre', 'toc source']])

  f.host.setEnabled(true)
  expect(shown(first.el)).toEqual([['nav', 'Intro']])
  f.host.setEnabled(false)
  expect(shown(first.el)).toEqual([['pre', 'toc source']])
  f.host.setEnabled(true)

  // A pane that discards one block detaches only that block.
  first.block.unload()
  f.headings('Plan.md', [[1, 'Renamed', 0]])
  expect(first.el.querySelectorAll(LINK)[0].text).toBe('Intro')
  expect(second.el.querySelectorAll(LINK)[0].text).toBe('Renamed')

  f.unload()
  expect(shown(second.el)).toEqual([['pre', 'toc source']])
  f.headings('Plan.md', [[1, 'Late', 0]])
  expect(shown(second.el)).toEqual([['pre', 'toc source']])
})

test('toc links open their own heading, even when titles repeat', () => {
  const f = fixture()
  const file = f.note('Plan.md', '')
  f.headings('Plan.md', [
    [1, 'Same', 2],
    [1, 'Same', 8],
  ])
  const { el } = f.fence('Plan.md')
  const [, second] = el.querySelectorAll(LINK)
  const leaf = f.pane(file, el)
  const event = click(el, second)
  expect(event.prevented && event.stopped).toBe(true)
  expect(f.navigation).toEqual([
    ['active', leaf, { focus: true }],
    ['state', { line: 8 }],
  ])
})

test('toc links open the note when the fence is not in its own pane, or in a new tab on request', () => {
  const f = fixture()
  const file = f.note('Plan.md', '')
  f.headings('Plan.md', [[1, 'First', 4]])
  const { el } = f.fence('Plan.md')
  const [link] = el.querySelectorAll(LINK)
  // The note is open elsewhere, but this embed does not belong to that pane.
  f.pane(file, new Node('div', f.dom))
  click(el, link)
  const mod = spyOn(obsidian.Keymap, 'isModEvent').mockReturnValue('tab' as never)
  click(el, link)
  mod.mockRestore()
  const state = { active: true, eState: { line: 4 } }
  expect(f.navigation).toEqual([
    ['open', false, 'Plan.md', state],
    ['open', 'tab', 'Plan.md', state],
  ])
})

test('toc links refuse stale headings, a disabled module, and a missing note', async () => {
  const f = fixture()
  const file = f.note('Plan.md', '')
  f.headings('Plan.md', [
    [1, 'Old', 0],
    [1, 'Second', 5],
  ])
  const { el } = f.fence('Plan.md')
  f.pane(file, el)
  const [old] = el.querySelectorAll(LINK)

  // The note changed and its cache has not announced it yet.
  f.headings('Plan.md', [[1, 'New', 0]], false)
  click(el, old)
  expect(f.navigation).toEqual([])
  expect(el.querySelectorAll(LINK).map((l) => l.text)).toEqual(['New'])

  const [current] = el.querySelectorAll(LINK)
  f.host.setEnabled(false)
  expect(el.querySelectorAll(LINK)).toEqual([])
  click(el, current)
  expect(f.navigation).toEqual([])
  f.host.setEnabled(true)

  f.headings('Gone.md', [[1, 'Away', 0]], false)
  const gone = f.fence('Gone.md')
  click(gone.el, gone.el.querySelectorAll(LINK)[0])
  expect(f.notices).toEqual(['This note no longer exists.'])

  const open = f.fence('Plan.md')
  const lone = fixture()
  lone.note('Plan.md', '')
  lone.headings('Plan.md', [[1, 'Away', 0]])
  const detached = lone.fence('Plan.md')
  lone.failOpen(new Error('offline'))
  click(detached.el, detached.el.querySelectorAll(LINK)[0])
  await Promise.resolve()
  expect(lone.notices).toEqual(['Could not open Plan.md.'])
  expect(open.el.querySelectorAll(LINK)).toHaveLength(1)
})

test('toc fence keeps keyboard focus on the same link position after the outline changes', () => {
  const f = fixture()
  f.note('Plan.md', '')
  f.headings('Plan.md', [
    [1, 'A', 0],
    [1, 'B', 2],
    [1, 'C', 4],
  ])
  const { el } = f.fence('Plan.md')
  el.querySelectorAll(LINK)[1].focus()
  f.headings('Plan.md', [
    [1, 'A', 0],
    [1, 'B2', 2],
    [1, 'C', 4],
    [1, 'D', 6],
  ])
  expect(f.dom.activeElement).toBe(el.querySelectorAll(LINK)[1])
  f.headings('Plan.md', [])
  expect(f.dom.activeElement).toBe(el.children[0])
  expect(el.children[0].tabIndex).toBe(-1)
})
