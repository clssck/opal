/// <reference types="bun" />
import { folderHome, projectHome } from '@opal/core/project'
import { getWaypointFlag, WAYPOINT_BEGIN, WAYPOINT_END } from '@opal/core/waypoint'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { Editor, Plugin, TFile } from 'obsidian'
import { NativeWaypoint } from '../src/waypoint'

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const MARKER = '%% Waypoint %%'
const CONFIG = '.obsidian/plugins/waypoint/data.json'

class Folder {
  readonly children: Entry[] = []
  constructor(public path: string) {}
  get name() {
    return this.path.split('/').at(-1)!
  }
  isRoot() {
    return this.path === '/'
  }
}

class Note {
  constructor(
    public path: string,
    public text: string,
  ) {}
  get name() {
    return this.path.split('/').at(-1)!
  }
  get basename() {
    return this.name.slice(0, this.name.lastIndexOf('.'))
  }
  get extension() {
    return this.name.slice(this.name.lastIndexOf('.') + 1)
  }
  asFile() {
    return this as unknown as TFile
  }
}

type Entry = Folder | Note
type VaultEvent = 'create' | 'rename' | 'modify' | 'delete'
type WorkspaceEvent = 'layout-change' | 'editor-change'

const started = new Set<VaultFixture>()
afterEach(() => {
  for (const vault of started) vault.stop()
  started.clear()
})

class VaultFixture {
  readonly root = new Folder('/')
  readonly entries = new Map<string, Entry>([['/', this.root]])
  readonly listeners = new Map<VaultEvent, Set<(entry: Entry, oldPath: string) => void>>()
  readonly workspaceListeners = new Map<
    WorkspaceEvent,
    Set<(editor?: Editor, info?: { file: Note }) => void>
  >()
  readonly drafts = new Map<Note, Editor[]>()
  readonly enabledPlugins = new Set<string>()
  readonly reads: string[] = []
  readonly writes: string[] = []
  readonly attempts: string[] = []
  readonly renameRequests: string[] = []
  readonly configDir = '.obsidian'
  readonly config = new Map<string, string>()
  readonly configReads: string[] = []
  beforeConfig?: (read: number) => Promise<void> | void
  readonly adapter = {
    read: async (path: string) => {
      const read = this.configReads.push(path) - 1
      const text = this.config.get(path)
      await this.beforeConfig?.(read)
      if (text === undefined) throw new Error('ENOENT')
      return text
    },
  }
  readonly afterWrite = new Map<string, () => void>()
  readonly cleanup: (() => void)[] = []
  beforeWrite?: (file: Note) => Promise<void> | void
  beforeRead?: (file: Note) => Promise<void> | void

  stop() {
    for (const cleanup of this.cleanup.splice(0).reverse()) cleanup()
  }

  start(enabled = true) {
    started.add(this)
    const host = new NativeWaypoint(
      {
        app: {
          vault: this,
          workspace: {
            on: (event: WorkspaceEvent, fn: (editor?: Editor, info?: { file: Note }) => void) => {
              const listeners = this.workspaceListeners.get(event) ?? new Set()
              this.workspaceListeners.set(event, listeners)
              listeners.add(fn)
              return () => listeners.delete(fn)
            },
            getLeavesOfType: () =>
              [...this.drafts].flatMap(([file, editors]) =>
                editors.map((editor) => ({ view: { file, editor, getMode: () => 'source' } })),
              ),
            onLayoutReady: (fn: () => void) => fn(),
          },
          fileManager: {
            renameFile: async (entry: Entry, path: string) => {
              if (this.entries.has(path)) throw new Error('Already exists')
              this.renameRequests.push(path)
              this.move(entry, path)
            },
          },
          plugins: { enabledPlugins: this.enabledPlugins },
        },
        register: (fn: () => void) => this.cleanup.push(fn),
        registerEvent: (fn: () => void) => this.cleanup.push(fn),
      } as unknown as Plugin,
      enabled,
    )
    return host
  }

  getRoot() {
    return this.root
  }
  getFileByPath(path: string) {
    const entry = this.entries.get(path)
    return entry instanceof Note ? entry : null
  }
  getFolderByPath(path: string) {
    const entry = this.entries.get(path)
    return entry instanceof Folder ? entry : null
  }
  getAbstractFileByPath(path: string) {
    return this.entries.get(path) ?? null
  }
  getMarkdownFiles() {
    return [...this.entries.values()].filter(
      (entry) => entry instanceof Note && entry.extension === 'md',
    )
  }
  on(event: VaultEvent, fn: (entry: Entry, oldPath: string) => void) {
    const listeners = this.listeners.get(event) ?? new Set()
    this.listeners.set(event, listeners)
    listeners.add(fn)
    return () => listeners.delete(fn)
  }
  async cachedRead(file: Note) {
    this.reads.push(file.path)
    const text = file.text
    await this.beforeRead?.(file)
    return text
  }
  async process(file: Note, update: (text: string) => string) {
    this.attempts.push(file.path)
    await this.beforeWrite?.(file)
    const text = update(file.text)
    // Emulate the unfriendly case where even a no-op transaction emits modify.
    this.writes.push(file.path)
    this.modify(file, text)
    this.afterWrite.get(file.path)?.()
    return text
  }
  modify(file: Note, text: string) {
    file.text = text
    this.emit('modify', file)
  }
  create(path: string, text?: string) {
    const entry = text === undefined ? new Folder(path) : new Note(path, text)
    this.entries.set(path, entry)
    this.parent(path).children.push(entry)
    this.emit('create', entry)
    return entry
  }
  note(path: string, text = '') {
    return this.create(path, text) as Note
  }
  move(entry: Entry, path: string) {
    const old = entry.path
    this.detach(entry)
    const descend = (item: Entry, to: string) => {
      this.entries.delete(item.path)
      item.path = to
      this.entries.set(to, item)
      if (item instanceof Folder)
        for (const child of item.children) descend(child, `${to}/${child.name}`)
    }
    descend(entry, path)
    this.parent(path).children.push(entry)
    this.emit('rename', entry, old)
  }
  remove(entry: Entry) {
    this.detach(entry)
    for (const path of this.entries.keys()) {
      if (path === entry.path || path.startsWith(`${entry.path}/`)) this.entries.delete(path)
    }
    this.emit('delete', entry)
  }
  draft(file: Note, initial: string) {
    let text = initial
    const editor = {
      getValue: () => text,
      offsetToPos: (offset: number) => offset,
      replaceRange: (change: string, from: number, to: number) => {
        text = text.slice(0, from) + change + text.slice(to)
        this.editorChange(file, editor)
      },
    } as unknown as Editor
    this.drafts.set(file, [...(this.drafts.get(file) ?? []), editor])
    return editor
  }
  editorChange(file: Note, editor: Editor) {
    for (const fn of this.workspaceListeners.get('editor-change') ?? []) fn(editor, { file })
  }
  layoutChange() {
    for (const fn of this.workspaceListeners.get('layout-change') ?? []) fn()
  }
  private parent(path: string) {
    return this.getFolderByPath(path.slice(0, Math.max(0, path.lastIndexOf('/')))) ?? this.root
  }
  private detach(entry: Entry) {
    const { children } = this.parent(entry.path)
    children.splice(children.indexOf(entry), 1)
  }
  private emit(event: VaultEvent, file: Entry, oldPath = file.path) {
    for (const fn of this.listeners.get(event) ?? []) fn(file, oldPath)
  }
}

test('native startup builds nested indexes and a vault burst writes only affected ancestor maps', async () => {
  const vault = new VaultFixture()
  const root = vault.note('index.md', `# Root\n\n${MARKER}`)
  vault.create('Project')
  const project = vault.note('Project/Project.md', `${MARKER}\n\n## Outside block`)
  vault.note('Project/First.md')
  vault.create('Other')
  const other = vault.note('Other/index.md', MARKER)
  const initial = Promise.withResolvers<void>()
  vault.afterWrite.set(other.path, initial.resolve)
  const host = vault.start()
  await initial.promise
  await host.refresh('')
  expect(root.text).toContain('[[Project/Project|Project]]')
  expect(root.text).not.toContain('Project/First')
  expect(project.text).toContain('[[Project/First|First]]')
  expect(project.text).toEndWith('## Outside block')
  expect(vault.reads).not.toContain('Project/First.md')

  vault.writes.length = 0
  vault.attempts.length = 0
  const refreshed = Promise.withResolvers<void>()
  vault.afterWrite.set(project.path, refreshed.resolve)
  const moved = vault.note('Project/Second.md')
  vault.note('Project/Third.md')
  vault.move(moved, 'Project/Revised.md')
  expect(vault.writes).toEqual([])
  await refreshed.promise
  await host.refresh('Project')
  expect(vault.writes).toEqual([project.path])
  expect(vault.attempts).toEqual([project.path])
  expect(project.text).toContain('[[Project/Revised|Revised]]')
  expect(project.text).toContain('[[Project/Third|Third]]')
  expect(project.text).not.toContain('Second')
})

test('a new marker changes nesting only on the canonical homepage and deletion reveals the fallback', async () => {
  const vault = new VaultFixture()
  const root = vault.note('index.md', MARKER)
  vault.create('Nested')
  const home = vault.note('Nested/Nested.md')
  const index = vault.note('Nested/index.md', MARKER)
  vault.note('Nested/Child.md')
  const host = vault.start()
  await host.refresh('Nested')
  expect(root.text).toContain('[[Nested/Child|Child]]')
  expect(index.text).toBe(MARKER)

  vault.modify(home, `# Heading\n${MARKER}`)
  await host.refresh('Nested')
  expect(root.text).not.toContain('Nested/Child')
  expect(home.text).toContain('[[Nested/Child|Child]]')
  vault.remove(home)
  await host.refresh('')
  expect(root.text).toContain('[[Nested/index|Nested]]')
  expect(index.text).toContain('[[Nested/Child|Child]]')
  vault.modify(index, '# No waypoint now')
  await host.refresh('')
  expect(root.text).toContain('[[Nested/Child|Child]]')
  vault.remove(vault.getFolderByPath('Nested')!)
  await host.refresh('')
  expect(root.text).toBe(`${WAYPOINT_BEGIN}\n_(empty)_\n${WAYPOINT_END}`)
})

test('folder moves update both branches; safe homepage rename follows the folder without overwriting', async () => {
  const vault = new VaultFixture()
  vault.create('Left')
  vault.create('Right')
  const left = vault.note('Left/Left.md', MARKER)
  const right = vault.note('Right/Right.md', MARKER)
  const folder = vault.create('Left/Old')
  const home = vault.note('Left/Old/Old.md', MARKER)
  const child = vault.note('Left/Old/Child.md')
  const host = vault.start()
  await host.rebuild()
  vault.move(folder, 'Right/Revised')
  await host.refresh('Right')
  expect(vault.renameRequests).toEqual(['Right/Revised/Revised.md'])
  expect(vault.getFileByPath('Right/Revised/Revised.md')).toBe(home)
  expect(left.text).not.toContain('Left/Old')
  expect(right.text).toContain('[[Right/Revised/Revised|Revised]]')
  expect(right.text).not.toContain('Child')
  expect(home.text).toContain('[[Right/Revised/Child|Child]]')

  vault.move(child, 'Left/Child.md')
  await host.refresh('Right')
  expect(home.text).not.toContain('Child')
  expect(left.text).toContain('[[Left/Child|Child]]')
  const collision = vault.note('Right/Revised/Collision.md', '# Existing note')
  vault.move(folder, 'Right/Collision')
  await host.refresh('Right')
  expect(vault.renameRequests).toEqual(['Right/Revised/Revised.md'])
  expect(home.path).toBe('Right/Collision/Revised.md')
  expect(collision.text).toBe('# Existing note')
  expect(right.text).toContain('[[Right/Collision/Collision|Collision]]')
})

test('a saved read cannot erase an open draft and conflicting source buffers are left alone', async () => {
  const vault = new VaultFixture()
  vault.create('Work')
  const home = vault.note('Work/Work.md', `# Saved\n${MARKER}\nTail`)
  vault.note('Work/Plan.md')
  const host = vault.start()
  const draft = '# Unsaved heading\n%% Waypoint %%\nUnsaved tail'
  const first = vault.draft(home, draft)
  const second = vault.draft(home, `${draft}\nDivergent draft`)
  await host.rebuild()
  expect(first.getValue()).toBe(draft)
  expect(second.getValue()).toEndWith('Divergent draft')
  expect(vault.attempts).toEqual([])
  vault.drafts.set(home, [first])
  vault.layoutChange()
  await host.refresh('')
  expect(first.getValue()).toStartWith('# Unsaved heading\n')
  expect(first.getValue()).toContain('[[Work/Plan|Plan]]')
  expect(first.getValue()).toEndWith('Unsaved tail')
  expect(home.text).toBe(`# Saved\n${MARKER}\nTail`)
  expect(vault.writes).toEqual([])
})

test('an editor opening during a transaction receives the update instead of the saved text', async () => {
  const vault = new VaultFixture()
  vault.create('Work')
  const home = vault.note('Work/Work.md', MARKER)
  vault.note('Work/Plan.md')
  const host = vault.start()
  let editor: Editor | undefined
  vault.beforeWrite = () => {
    editor ??= vault.draft(home, `## Typing now\n${MARKER}`)
  }
  await host.rebuild()
  expect(editor?.getValue()).toStartWith('## Typing now\n')
  expect(editor?.getValue()).toContain('[[Work/Plan|Plan]]')
  expect(home.text).toBe(MARKER)
  expect(vault.writes).toEqual([])
})

test('an in-flight membership read is superseded by a marker removal', async () => {
  const vault = new VaultFixture()
  const root = vault.note('index.md', MARKER)
  vault.create('Child')
  const home = vault.note('Child/index.md', MARKER)
  vault.note('Child/Descendant.md')
  const host = vault.start()
  const read = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  vault.beforeRead = (file) => {
    if (file !== home) return
    read.resolve()
    return release.promise
  }
  const refreshed = host.rebuild()
  await read.promise
  vault.modify(home, 'Marker removed while its old content was being read.')
  release.resolve()
  await refreshed
  expect(root.text).toContain('[[Child/Descendant|Descendant]]')
  expect(home.text).toBe('Marker removed while its old content was being read.')
  expect(vault.writes).toEqual([root.path])
})

test('the Waypoint plugin marker from the vault config drives detection, updates and new homes', async () => {
  const vault = new VaultFixture()
  vault.config.set(CONFIG, JSON.stringify({ waypointFlag: '<!-- map -->' }))
  vault.create('Work')
  const home = vault.note('Work/Work.md', '# Work\n<!-- map -->')
  vault.note('Work/Plan.md')
  vault.create('Plain')
  const plain = vault.note('Plain/Plain.md', MARKER)
  vault.note('Plain/Other.md')
  const host = vault.start()
  try {
    // The default marker must stay inert until the config has been read.
    await host.rebuild()
    expect(vault.configReads).toEqual([CONFIG])
    expect(getWaypointFlag()).toBe('<!-- map -->')
    expect(home.text).toContain('[[Work/Plan|Plan]]')
    expect(home.text).toStartWith('# Work\n' + WAYPOINT_BEGIN)
    expect(plain.text).toBe(MARKER)
    expect(folderHome('Work')).toContain('\n<!-- map -->\n')
    expect(projectHome('Work')).toContain('## Documents\n\n<!-- map -->\n')
  } finally {
    host.setEnabled(false)
  }
  expect(getWaypointFlag()).toBe(MARKER)
})

test('missing, malformed or blank Waypoint config keeps the default marker and nothing leaks across hosts', async () => {
  const configs = [
    undefined,
    'not json',
    'null',
    '[]',
    '{}',
    '{"waypointFlag":7}',
    '{"waypointFlag":"  "}',
  ]
  for (const config of configs) {
    const vault = new VaultFixture()
    const first = new VaultFixture()
    first.config.set(CONFIG, '{"waypointFlag":"%% Other %%"}')
    const earlier = first.start()
    await earlier.markerReady
    expect(getWaypointFlag()).toBe('%% Other %%')
    earlier.setEnabled(false)
    if (config !== undefined) vault.config.set(CONFIG, config)
    const host = vault.start()
    try {
      await host.markerReady
      expect(getWaypointFlag(), String(config)).toBe(MARKER)
    } finally {
      host.setEnabled(false)
    }
  }
  const idle = new VaultFixture()
  idle.config.set(CONFIG, '{"waypointFlag":"%% Other %%"}')
  const disabled = idle.start(false)
  expect(disabled.markerReady).toBeUndefined()
  expect(idle.configReads).toEqual([])
  expect(getWaypointFlag()).toBe(MARKER)
})

test('Waypoint writes wait for the config read and stale reads cannot change the marker', async () => {
  const vault = new VaultFixture()
  vault.config.set(CONFIG, '{"waypointFlag":"%% First %%"}')
  const home = vault.note('index.md', '%% First %%')
  vault.note('Note.md')
  const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
  vault.beforeConfig = (read) => gates[read]?.promise
  const host = vault.start()
  try {
    const rebuilt = host.rebuild()
    for (let turn = 0; turn < 50; turn++) await Promise.resolve()
    expect(vault.reads).toEqual([])
    expect(vault.attempts).toEqual([])
    expect(getWaypointFlag()).toBe(MARKER)
    gates[0].resolve()
    await rebuilt
    expect(getWaypointFlag()).toBe('%% First %%')
    expect(home.text).toContain('[[Note|Note]]')

    // A superseded read resolves last and must not replace the newer marker.
    host.setEnabled(false)
    expect(getWaypointFlag()).toBe(MARKER)
    vault.config.set(CONFIG, '{"waypointFlag":"%% Stale %%"}')
    vault.configReads.length = 0
    vault.beforeConfig = (read) => (read === 0 ? gates[1].promise : undefined)
    host.setEnabled(true)
    expect(vault.configReads).toEqual([CONFIG])
    host.setEnabled(false)
    vault.config.set(CONFIG, '{"waypointFlag":"%% Second %%"}')
    host.setEnabled(true)
    await host.markerReady
    expect(getWaypointFlag()).toBe('%% Second %%')
    gates[1].resolve()
    for (let turn = 0; turn < 50; turn++) await Promise.resolve()
    expect(getWaypointFlag()).toBe('%% Second %%')
  } finally {
    host.setEnabled(false)
  }
})

test('disabling or unloading while the config is being read discards it', async () => {
  for (const stop of ['disable', 'unload'] as const) {
    const vault = new VaultFixture()
    vault.config.set(CONFIG, '{"waypointFlag":"%% Late %%"}')
    const gate = Promise.withResolvers<void>()
    vault.beforeConfig = () => gate.promise
    const host = vault.start()
    const pending = host.markerReady
    if (stop === 'disable') host.setEnabled(false)
    else vault.stop()
    gate.resolve()
    await pending
    for (let turn = 0; turn < 50; turn++) await Promise.resolve()
    expect(getWaypointFlag(), stop).toBe(MARKER)
    expect(host.markerReady).toBeUndefined()
    // An unloaded plugin can never be re-enabled; a disabled one reads afresh.
    host.setEnabled(true)
    expect(getWaypointFlag()).toBe(MARKER)
    if (stop === 'unload') expect(host.markerReady).toBeUndefined()
    else {
      await host.markerReady
      expect(getWaypointFlag()).toBe('%% Late %%')
      host.setEnabled(false)
    }
  }
})

test('an installed Waypoint plugin keeps ownership of writes while Opal still seeds homes with its marker', async () => {
  const vault = new VaultFixture()
  vault.config.set(CONFIG, '{"waypointFlag":"%% Mine %%"}')
  vault.enabledPlugins.add('waypoint')
  const home = vault.note('index.md', '%% Mine %%')
  vault.note('Note.md')
  const host = vault.start()
  try {
    await host.markerReady
    expect(getWaypointFlag()).toBe('%% Mine %%')
    expect(folderHome('Docs')).toContain('\n%% Mine %%\n')
    await host.rebuild()
    expect(await host.update(home.asFile())).toBe(false)
    expect(vault.reads).toEqual([])
    expect(vault.attempts).toEqual([])

    vault.enabledPlugins.delete('waypoint')
    vault.layoutChange()
    expect(await host.update(home.asFile())).toBe(true)
    expect(home.text).toContain('[[Note|Note]]')
    expect(vault.configReads).toEqual([CONFIG])
  } finally {
    host.setEnabled(false)
  }
})

test('native waypoint honors external ownership and disabling during an atomic write', async () => {
  const vault = new VaultFixture()
  const home = vault.note('index.md', MARKER)
  vault.note('Note.md')
  vault.enabledPlugins.add('waypoint')
  const host = vault.start()
  await host.rebuild()
  expect(await host.update(home.asFile())).toBe(false)
  expect(vault.attempts).toEqual([])
  expect(vault.reads).toEqual([])

  vault.enabledPlugins.delete('waypoint')
  vault.layoutChange()
  vault.beforeWrite = () => host.setEnabled(false)
  await host.rebuild()
  expect(home.text).toBe(MARKER)
  expect(vault.attempts).toEqual([home.path])
  expect(vault.writes).toEqual([])
  expect(await host.update(home.asFile())).toBe(false)

  vault.beforeWrite = undefined
  host.setEnabled(true)
  expect(await host.update(home.asFile())).toBe(true)
  expect(home.text).toContain('[[Note|Note]]')
  expect(await host.update(home.asFile())).toBe(false)
  expect(vault.writes).toEqual([home.path])
  vault.stop()
  vault.note('Later.md')
  await host.rebuild()
  expect(home.text).not.toContain('Later')
})
