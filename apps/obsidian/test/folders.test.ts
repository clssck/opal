/// <reference types="bun" />
import { renderTemplate } from '@opal/core/templates'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { Editor, TFile, TFolder, Vault, Workspace } from 'obsidian'
import { AutomaticTemplates, captureTemplateSelection } from '../src/automaticTemplates'
import { childPath, ensureFolderNote, explorerNote } from '../src/folderNotes'

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})
afterEach(() => vi.useRealTimers())

class Note {
  constructor(
    public path: string,
    public text: string,
  ) {}

  get extension() {
    return this.path.split('.').at(-1)!
  }

  get basename() {
    return this.path.split('/').at(-1)!.replace(/\.md$/i, '')
  }
}

function fixture() {
  vi.useFakeTimers()
  const files = new Map<string, Note>()
  const folders = new Map<string, TFolder>()
  const addFolder = (path: string) => {
    const folder = {
      path: path || '/',
      name: path.split('/').at(-1),
      isRoot: () => !path,
    } as TFolder
    folders.set(path, folder)
    return folder
  }
  const root = addFolder('')
  const addNote = (path: string, text = '') => {
    const file = new Note(path, text)
    files.set(path, file)
    return file
  }
  const rename = (file: Note, path: string) => {
    files.delete(file.path)
    file.path = path
    files.set(path, file)
  }
  const castFile = (file: Note) => file as unknown as TFile
  const errors: unknown[] = []
  let editor: { file: TFile; editor: Editor } | null = null
  let beforeProcess: (() => void) | undefined
  let readError: Error | undefined
  let processError: Error | undefined
  const leaves: { view: { file: TFile; editor: Editor; getMode: () => string } }[] = []
  let answer = async (_label: string, initial: string) => initial as string | null
  const vault = {
    getFileByPath: (path: string) => files.get(path) ?? null,
    getAbstractFileByPath: (path: string) => files.get(path) ?? folders.get(path) ?? null,
    getFolderByPath: (path: string) => folders.get(path) ?? null,
    getRoot: () => root,
    async create(path: string, text: string) {
      if (files.has(path) || folders.has(path)) throw new Error('Already exists')
      return addNote(path, text)
    },
    async read(file: Note) {
      if (readError) throw readError
      return file.text
    },
    async cachedRead(file: Note) {
      return file.text
    },
    async process(file: Note, transform: (text: string) => string) {
      beforeProcess?.()
      if (processError) throw processError
      file.text = transform(file.text)
    },
  } as unknown as Vault
  const workspace = {
    get activeEditor() {
      return editor
    },
    getLeavesOfType: () => leaves,
  } as unknown as Workspace
  const automatic = new AutomaticTemplates(vault, workspace, {
    settings: () => ({
      folder: 'Templates',
      rules: [
        { folder: 'Projects', template: 'Templates/Parent.md' },
        { folder: 'Projects/Team', template: 'Templates/Team.md' },
      ],
    }),
    render: (source, path) => renderTemplate(source, { path }, answer),
    retitling: () => false,
    error: (error) => errors.push(error),
  })
  addNote('Templates/Parent.md', 'Parent: {{title}}')
  addNote('Templates/Team.md', 'Team {{title}} in {{folder}}')
  return {
    errors,
    automatic,
    addFolder,
    addNote,
    rename,
    vault,
    root,
    castFile,
    create: (file: Note) => automatic.created(castFile(file)),
    setEditor: (file: Note, buffer: Editor) => {
      editor = { file: castFile(file), editor: buffer }
    },
    answer: (prompt: typeof answer) => {
      answer = prompt
    },
    beforeProcess: (callback: () => void) => {
      beforeProcess = callback
    },
    remove: (file: Note) => files.delete(file.path),
    failReads: (error: Error | undefined) => {
      readError = error
    },
    failWrites: (error: Error | undefined) => {
      processError = error
    },
    openPane: (file: Note, buffer: Editor) =>
      leaves.push({ view: { file: castFile(file), editor: buffer, getMode: () => 'source' } }),
  }
}

test('native folder homes prefer same-named Markdown, preserve index fallbacks and never replace them with dashboards', async () => {
  const { vault, root, addFolder, addNote, castFile } = fixture()
  const docs = addFolder('Docs')
  const sub = addFolder('Docs/Project')
  const rootIndex = addNote('index.md', 'My vault')
  const fallback = addNote('Docs/index.md', 'Existing index')
  expect(await ensureFolderNote(vault, root, true)).toBe(castFile(rootIndex))
  expect(await ensureFolderNote(vault, docs, true)).toBe(castFile(fallback))
  expect(fallback.text).toBe('Existing index')
  const sameNamed = addNote('Docs/Docs.md', '# Handwritten title')
  expect(await ensureFolderNote(vault, docs, false)).toBe(castFile(sameNamed))
  const dashboard = await ensureFolderNote(vault, sub, true)
  expect(dashboard.path).toBe('Docs/Project/Project.md')
  expect(await vault.read(dashboard)).toContain('## Recent changes')
  expect(await vault.read(dashboard)).toContain('## Open tasks & deadlines')
  expect(childPath(vault, docs, 'Meeting.md', true)).toBe('Docs/Meeting.md')
  expect(() => childPath(vault, docs, '../Escape', true)).toThrow('valid name')
  expect(() => childPath(vault, docs, 'Docs.md', true)).toThrow('already exists')
})

test('only unmodified explorer folder title clicks with a homepage take over native folder handling', () => {
  const { vault, addFolder, addNote, castFile } = fixture()
  addFolder('Docs')
  addFolder('Empty')
  const home = addNote('Docs/index.md')
  const click = (path: string, kind: 'label' | 'arrow' | 'rename', modifier = {}) => {
    const row = { dataset: { path } }
    const target = {
      isContentEditable: kind === 'rename',
      closest(selector: string) {
        if (
          selector.startsWith('[data-type="file-explorer"]') &&
          selector.includes('.nav-folder-title[data-path]')
        )
          return row
        if (selector === '.nav-folder-title-content' && kind === 'label') return this
        if (selector.includes('.collapse-icon') && kind === 'arrow') return this
        return null
      },
    }
    return { target, button: 0, ...modifier } as unknown as MouseEvent
  }
  expect(explorerNote(vault, click('Docs', 'label'))).toBe(castFile(home))
  expect(explorerNote(vault, click('Docs', 'arrow'))).toBeUndefined()
  expect(explorerNote(vault, click('Docs', 'rename'))).toBeUndefined()
  expect(explorerNote(vault, click('Docs', 'label', { shiftKey: true }))).toBeUndefined()
  expect(explorerNote(vault, click('Docs', 'label', { metaKey: true }))).toBeUndefined()
  expect(explorerNote(vault, click('Docs', 'label', { button: 1 }))).toBeUndefined()
  expect(explorerNote(vault, click('Empty', 'label'))).toBeNull()
})

test('automatically seed an Untitled note only after its rename and resolve the final scoped rule', async () => {
  const { automatic, addNote, rename, create, errors } = fixture()
  const fresh = addNote('Projects/Untitled.md')
  const existing = addNote('Projects/Preexisting.md')
  const library = addNote('Templates/Blank.md')
  const neighbor = addNote('Projects-archive/Blank.md')
  create(fresh)
  create(library)
  create(neighbor)
  rename(fresh, 'Projects/Team/Roadmap.md')
  rename(existing, 'Projects/Team/Renamed.md')
  automatic.renamed()
  await vi.runAllTimersAsync()
  expect(fresh.text).toBe('Team Roadmap in Projects/Team')
  expect(existing.text).toBe('')
  expect(library.text).toBe('')
  expect(neighbor.text).toBe('')
  expect(errors).toEqual([])
})

test('automatic rules leave existing disk content, dirty buffers and explicit creations untouched', async () => {
  const { automatic, addNote, castFile, create, setEditor, errors } = fixture()
  const disk = addNote('Projects/Copied.md', 'Existing source')
  const dirty = addNote('Projects/Draft.md')
  const manual = addNote('Projects/Explicitly blank.md')
  const buffer = { getValue: () => 'Unsaved source' } as Editor
  setEditor(dirty, buffer)
  automatic.ignore(castFile(manual))
  create(disk)
  create(dirty)
  create(manual)
  await vi.runAllTimersAsync()
  expect(disk.text).toBe('Existing source')
  expect(dirty.text).toBe('')
  expect(manual.text).toBe('')
  expect(errors).toEqual([])
})

test('typing or disabling during a template prompt cannot seed a stale note', async () => {
  for (const change of ['dirty', 'disabled', 'cancelled']) {
    const { automatic, addNote, castFile, create, answer, errors } = fixture()
    const opened = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<string | null>()
    addNote('Templates/Parent.md', 'Welcome, {{prompt:Name|Reader}}')
    const note = addNote('Projects/First.md')
    answer(() => {
      opened.resolve()
      return reply.promise
    })
    create(note)
    await vi.runAllTimersAsync()
    await opened.promise
    if (change === 'dirty')
      automatic.edited(castFile(note), { getValue: () => '# Draft' } as Editor)
    if (change === 'disabled') automatic.stop()
    reply.resolve(change === 'cancelled' ? null : 'Taylor')
    await vi.runAllTimersAsync()
    expect(note.text).toBe('')
    expect(errors).toEqual([])
  }
})

test('a rename during a prompt seeds only the final path with fresh answers', async () => {
  const { automatic, addNote, rename, create, answer, errors } = fixture()
  addNote('Templates/Parent.md', '{{title}}: {{prompt:Name}}')
  const note = addNote('Projects/Old.md')
  const original = Promise.withResolvers<string | null>()
  const renamed = Promise.withResolvers<string | null>()
  let count = 0
  answer(() => (count++ === 0 ? original.promise : renamed.promise))
  create(note)
  await vi.runAllTimersAsync()
  rename(note, 'Projects/Final.md')
  automatic.renamed()
  await vi.runAllTimersAsync()
  original.resolve('Stale')
  await vi.runAllTimersAsync()
  expect(note.text).toBe('')
  renamed.resolve('Latest')
  await vi.runAllTimersAsync()
  expect(note.text).toBe('Final: Latest')
  expect(errors).toEqual([])
})

test('an occupied or replaced path at the vault lock never gets seeded', async () => {
  for (const race of ['populated', 'replaced']) {
    const { addNote, create, beforeProcess, errors } = fixture()
    const note = addNote('Projects/Race.md')
    let target = note
    beforeProcess(() => {
      if (race === 'populated') note.text = 'Already here'
      else target = addNote(note.path, 'Already here')
    })
    create(note)
    await vi.runAllTimersAsync()
    expect(target.text).toBe('Already here')
    if (race === 'replaced') expect(note.text).toBe('')
    expect(errors).toEqual([])
  }
})

test('a newly opened empty editor receives the template instead of a competing disk write', async () => {
  const { addNote, create, setEditor, beforeProcess, errors } = fixture()
  const note = addNote('Projects/Editor.md')
  let draft = ''
  beforeProcess(() => {
    setEditor(note, {
      getValue: () => draft,
      offsetToPos: (offset: number) => ({ line: 0, ch: offset }),
      replaceRange(text: string) {
        draft = text
      },
    } as unknown as Editor)
  })
  create(note)
  await vi.runAllTimersAsync()
  expect(draft).toBe('Parent: Editor')
  expect(note.text).toBe('')
  expect(errors).toEqual([])
})

test('template insertion keeps the sampled selection and refuses later cursor movement or draft edits', () => {
  let source = 'Around the selected text.'
  let anchor = { line: 0, ch: 11 }
  let head = { line: 0, ch: 24 }
  const editor = {
    listSelections: () => [{ anchor, head }],
    getSelection: () => source.slice(anchor.ch, head.ch),
    getValue: () => source,
    replaceSelection(text: string) {
      source = source.slice(0, anchor.ch) + text + source.slice(head.ch)
    },
  } as unknown as Editor
  const original = captureTemplateSelection(editor)!
  expect(original.selection).toBe('selected text')
  anchor = { line: 0, ch: 12 }
  expect(original.insert('new')).toBe(false)
  anchor = { line: 0, ch: 11 }
  const stale = captureTemplateSelection(editor)!
  source += ' A draft.'
  expect(stale.insert('new')).toBe(false)
  expect(captureTemplateSelection(editor)!.insert('replacement')).toBe(true)
  expect(source).toBe('Around the replacement. A draft.')
})

test('deleting the note or its template during a prompt writes nothing and resurrects nothing', async () => {
  for (const victim of ['note', 'template']) {
    const { automatic, addNote, vault, remove, create, answer, errors, castFile } = fixture()
    const template = addNote('Templates/Parent.md', 'Hi {{prompt:Name|Reader}}')
    const note = addNote('Projects/Gone.md')
    const opened = Promise.withResolvers<void>()
    const reply = Promise.withResolvers<string | null>()
    answer(() => {
      opened.resolve()
      return reply.promise
    })
    create(note)
    await vi.runAllTimersAsync()
    await opened.promise
    remove(victim === 'note' ? note : template)
    automatic.deleted()
    reply.resolve('Taylor')
    await vi.runAllTimersAsync()
    expect(note.text).toBe('')
    expect(vault.getFileByPath('Projects/Gone.md')).toBe(victim === 'note' ? null : castFile(note))
    expect(errors).toEqual([])
  }
})

test('lost read or write permission is reported once and leaves the new note empty', async () => {
  for (const denied of ['read', 'write']) {
    const { addNote, create, failReads, failWrites, errors } = fixture()
    const note = addNote('Projects/Locked.md')
    const failure = new Error(`EACCES: ${denied} denied`)
    if (denied === 'read') failReads(failure)
    else failWrites(failure)
    create(note)
    await vi.runAllTimersAsync()
    expect(errors).toEqual([failure])
    expect(note.text).toBe('')
    create(note)
    await vi.runAllTimersAsync()
    expect(errors).toEqual([failure])
  }
})

test('split panes with diverging buffers are never seeded', async () => {
  const { addNote, create, openPane, errors } = fixture()
  const note = addNote('Projects/Split.md')
  openPane(note, { getValue: () => '' } as Editor)
  openPane(note, { getValue: () => 'Typed in the other pane' } as Editor)
  create(note)
  await vi.runAllTimersAsync()
  expect(note.text).toBe('')
  expect(errors).toEqual([])
})

test('simultaneous folder-note creation, or a sync tool winning the race, opens the one winning note', async () => {
  const { vault, addFolder } = fixture()
  const docs = addFolder('Docs')
  const original = vault.create.bind(vault)
  Object.assign(vault, {
    async create(path: string, text: string) {
      await Promise.resolve()
      await Promise.resolve()
      return original(path, text)
    },
  })
  const [first, second] = await Promise.all([
    ensureFolderNote(vault, docs, true),
    ensureFolderNote(vault, docs, false),
  ])
  expect(second).toBe(first)
  expect(first.path).toBe('Docs/Docs.md')
})
