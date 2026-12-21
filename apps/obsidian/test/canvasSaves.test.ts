/// <reference types="bun" />
import type { CanvasHost } from '@opal/canvas-ui'
import { afterAll, beforeAll, beforeEach, expect, mock, test } from 'bun:test'
import type { TFile, WorkspaceLeaf } from 'obsidian'
import type { OpalCanvasView as CanvasViewClass } from '../src/canvas'
import * as obsidian from './obsidian'

// Disposable in-memory vault. `process` mirrors Vault.process: per-file lock, then
// the callback sees whatever file currently lives at the path.
class Note {
  dir: string
  constructor(
    public path: string,
    public text: string,
  ) {
    this.dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/'
  }
  get name() {
    return this.path.slice(this.path.lastIndexOf('/') + 1)
  }
  get extension() {
    return this.name.slice(this.name.lastIndexOf('.') + 1)
  }
  get basename() {
    return this.name.slice(0, this.name.lastIndexOf('.'))
  }
  get parent() {
    return { path: this.dir }
  }
}

class FakeVault {
  readonly files = new Map<string, Note>()
  readonly writes: string[] = []
  readError?: Error
  writeError?: Error
  createError?: Error
  private gate?: Promise<void>
  private readonly locks = new Map<Note, Promise<unknown>>()
  private readonly listeners: { event: string; fn: (file: Note) => void }[] = []

  note(path: string, text: string) {
    const file = new Note(path, text)
    this.files.set(path, file)
    return file
  }
  hold() {
    const { promise, resolve } = Promise.withResolvers<void>()
    this.gate = promise
    return resolve
  }
  getFileByPath(path: string) {
    return this.files.get(path) ?? null
  }
  getAbstractFileByPath(path: string) {
    return this.files.get(path) ?? null
  }
  on(event: string, fn: (file: Note) => void) {
    const ref = { event, fn }
    this.listeners.push(ref)
    return ref
  }
  async read(file: Note) {
    await Promise.resolve()
    if (this.readError) throw this.readError
    return file.text
  }
  async create(path: string, text: string) {
    await Promise.resolve()
    if (this.createError) throw this.createError
    if (this.files.has(path)) throw new Error('File already exists.')
    const file = this.note(path, text)
    this.emit('create', file)
    return file
  }
  process(file: Note, fn: (text: string) => string) {
    const run = async () => {
      await this.gate
      if (this.writeError) throw this.writeError
      const target = this.files.get(file.path)
      if (!target) throw new Error('ENOENT')
      const next = fn(target.text)
      this.writes.push(next)
      target.text = next
      this.emit('modify', target)
      return next
    }
    const previous = this.locks.get(file) ?? Promise.resolve()
    const result = previous.then(run, run)
    this.locks.set(
      file,
      result.catch(() => {}),
    )
    return result
  }
  // Writes by another app or a sync tool.
  external(file: Note, text: string) {
    file.text = text
    this.emit('modify', file)
  }
  rename(file: Note, path: string) {
    this.files.delete(file.path)
    file.path = path
    file.dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/'
    this.files.set(path, file)
    this.emit('rename', file)
  }
  delete(file: Note) {
    this.files.delete(file.path)
    this.emit('delete', file)
  }
  paths() {
    return [...this.files.keys()].sort()
  }
  private emit(event: string, file: Note) {
    for (const ref of this.listeners) if (ref.event === event) ref.fn(file)
  }
}

interface Stub {
  container: unknown
  sources: string[]
  destroyed: boolean
  readOnly: boolean
  onDestroy?: () => void
  commit(text: string): void
}

const stubs: Stub[] = []
const valid = (source: string) => source.startsWith('canvas:')
let realCanvasUi: Record<string, unknown>
let OpalCanvasView: typeof CanvasViewClass

beforeAll(async () => {
  realCanvasUi = { ...(await import('@opal/canvas-ui')) }
  await mock.module('obsidian', () => obsidian)
  await mock.module('@opal/canvas-ui', () => ({
    mountCanvas(container: unknown, host: CanvasHost) {
      if (!valid(host.source)) throw new Error('Invalid Opal Canvas: expected JSON')
      const stub: Stub = {
        container,
        sources: [host.source],
        destroyed: false,
        readOnly: false,
        commit: (text) => host.onChange(text),
      }
      stubs.push(stub)
      return {
        setSource(next: string) {
          if (!valid(next)) throw new Error('Invalid Opal Canvas: expected JSON')
          stub.sources.push(next)
        },
        setReadOnly(value: boolean) {
          stub.readOnly = value
        },
        destroy() {
          if (stub.destroyed) return
          stub.destroyed = true
          stub.onDestroy?.()
        },
      }
    },
  }))
  // The module mocks must exist before canvas.ts is first evaluated.
  ;({ OpalCanvasView } = await import('../src/canvas'))
})

afterAll(async () => {
  await mock.module('@opal/canvas-ui', () => realCanvasUi)
})

beforeEach(() => {
  stubs.length = 0
  obsidian.notices.length = 0
  obsidian.recovered.length = 0
})

// Yield the event loop (no wall-clock wait) until every queued save step has settled.
const idle = async () => {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}

type View = InstanceType<typeof OpalCanvasView>

async function openView(vault: FakeVault, file: Note, enabled = true) {
  const app = { vault } as never
  const view = new OpalCanvasView({ app } as unknown as WorkspaceLeaf, () => enabled)
  ;(view as unknown as { app: unknown }).app = app
  view.onload()
  await view.onLoadFile(file as unknown as TFile)
  return view
}

const editorOf = (view: View) => {
  const stub = stubs.findLast((candidate) => candidate.container === view.contentEl)
  if (!stub) throw new Error('No editor is mounted')
  return stub
}

const content = (view: View) => view.contentEl as unknown as obsidian.Content
// `onClose` is protected in the Obsidian typings; the host calls it when a pane closes.
const close = (view: View) => {
  const closable = view as unknown as { onClose(): Promise<void> }
  return closable.onClose()
}

async function board(text = 'canvas:1') {
  const vault = new FakeVault()
  const file = vault.note('Boards/Plan.opalcanvas', text)
  const view = await openView(vault, file)
  return { vault, file, view, editor: editorOf(view) }
}

test('edits made while a write is in flight coalesce, and the echo of our own write never clobbers them', async () => {
  const { vault, file, view, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  editor.commit('canvas:3')
  editor.commit('canvas:4')
  release()
  await idle()
  expect(file.text).toBe('canvas:4')
  expect(vault.writes).toEqual(['canvas:2', 'canvas:4'])
  expect(editor.sources).toEqual(['canvas:1'])
  expect(editorOf(view)).toBe(editor)
  expect(vault.paths()).toEqual(['Boards/Plan.opalcanvas'])
})

test('an interrupted write keeps the disk intact, saves the edits next to it and recovers editing', async () => {
  const { vault, file, view, editor } = await board()
  vault.writeError = new Error('EIO: write interrupted')
  editor.commit('canvas:2')
  await idle()
  expect(file.text).toBe('canvas:1')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:2')
  expect(obsidian.notices.at(-1)).toContain('EIO: write interrupted')
  expect(obsidian.notices.at(-1)).toContain('Boards/Plan (recovered).opalcanvas')
  expect(editor.destroyed).toBe(true)
  const fresh = editorOf(view)
  expect(fresh).not.toBe(editor)
  expect(fresh.sources).toEqual(['canvas:1'])
  vault.writeError = undefined
  fresh.commit('canvas:3')
  await idle()
  expect(file.text).toBe('canvas:3')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:2')
})

test('lost write and create permissions surface the exact unsaved canvas for copying', async () => {
  const { vault, file, editor } = await board()
  vault.writeError = new Error('EACCES: permission denied')
  vault.createError = new Error('EACCES: permission denied')
  editor.commit('canvas:secret')
  await idle()
  expect(file.text).toBe('canvas:1')
  expect(obsidian.recovered).toEqual(['canvas:secret'])
  expect(vault.paths()).toEqual(['Boards/Plan.opalcanvas'])
})

test('an external write during a held save wins; the local edit becomes a recovered copy', async () => {
  const { vault, file, view, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:local')
  await idle()
  vault.external(file, 'canvas:external')
  release()
  await idle()
  expect(file.text).toBe('canvas:external')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:local')
  expect(editorOf(view).sources).toEqual(['canvas:external'])
})

test('a clean pane follows saves from another pane; simultaneous edits never overwrite each other', async () => {
  const { vault, file, view: first, editor: a } = await board()
  const second = await openView(vault, file)
  const b = editorOf(second)
  a.commit('canvas:A')
  await idle()
  expect(b.sources).toEqual(['canvas:1', 'canvas:A'])
  b.commit('canvas:B')
  await idle()
  expect(file.text).toBe('canvas:B')
  expect(a.sources).toEqual(['canvas:1', 'canvas:B'])
  expect(vault.paths()).toEqual(['Boards/Plan.opalcanvas'])

  const release = vault.hold()
  a.commit('canvas:A2')
  b.commit('canvas:B2')
  release()
  await idle()
  expect(file.text).toBe('canvas:A2')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:B2')
  expect(editorOf(second).sources.at(-1)).toBe('canvas:A2')
  expect(editorOf(first)).toBe(a)
  expect(a.destroyed).toBe(false)
})

test('renaming away from the canvas extension during an edit leaves the renamed file untouched', async () => {
  const { vault, file, view, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  vault.rename(file, 'Boards/Plan.txt')
  const renamed = view.onRename(file as unknown as TFile)
  release()
  await renamed
  await idle()
  expect(file.text).toBe('canvas:1')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:2')
})

test('a rename to another canvas path keeps saving to the same file', async () => {
  const { vault, file, view, editor } = await board()
  vault.rename(file, 'Archive/Plan.opalcanvas')
  await view.onRename(file as unknown as TFile)
  editor.commit('canvas:2')
  await idle()
  expect(file.text).toBe('canvas:2')
  expect(vault.paths()).toEqual(['Archive/Plan.opalcanvas'])
})

test('deleting the canvas during an edit never resurrects it and preserves the edit', async () => {
  const { vault, file, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  vault.delete(file)
  release()
  await idle()
  expect(vault.getFileByPath('Boards/Plan.opalcanvas')).toBeNull()
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:2')
})

test('a replacement created at the deleted path is never overwritten by the stale session', async () => {
  const { vault, file, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  vault.delete(file)
  const replacement = vault.note('Boards/Plan.opalcanvas', 'canvas:other')
  release()
  await idle()
  expect(replacement.text).toBe('canvas:other')
  expect(vault.files.get('Boards/Plan (recovered).opalcanvas')?.text).toBe('canvas:2')
})

test('closing a pane drains the in-flight write and the edit committed while it unmounts', async () => {
  const { vault, file, view, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  editor.onDestroy = () => editor.commit('canvas:3')
  let closed = false
  const closing = close(view).then(() => (closed = true))
  await idle()
  expect(closed).toBe(false)
  release()
  await closing
  expect(file.text).toBe('canvas:3')
  expect(editor.destroyed).toBe(true)
  expect(vault.paths()).toEqual(['Boards/Plan.opalcanvas'])
})

test('switching a pane to another canvas mid-write saves the first file only and mounts the second', async () => {
  const { vault, file, view, editor } = await board()
  const other = vault.note('Boards/Other.opalcanvas', 'canvas:other')
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  const loading = view.onLoadFile(other as unknown as TFile)
  release()
  await loading
  await idle()
  expect(file.text).toBe('canvas:2')
  expect(other.text).toBe('canvas:other')
  expect(editorOf(view).sources).toEqual(['canvas:other'])
})

test('lost read permission shows a retryable error and never mounts partial data', async () => {
  const vault = new FakeVault()
  const file = vault.note('Boards/Plan.opalcanvas', 'canvas:1')
  vault.readError = new Error('EACCES: permission denied')
  const view = await openView(vault, file)
  expect(stubs).toHaveLength(0)
  expect(content(view).message).toContain('EACCES: permission denied')
  vault.readError = undefined
  content(view).button?.onclick?.()
  await idle()
  expect(editorOf(view).sources).toEqual(['canvas:1'])
})

test('a half-written external file shows an error until the complete file arrives', async () => {
  const { vault, file, view, editor } = await board()
  vault.external(file, 'canv')
  await idle()
  expect(editor.destroyed).toBe(true)
  expect(content(view).message).toContain('Invalid Opal Canvas')
  vault.external(file, 'canvas:2')
  await idle()
  expect(editorOf(view).sources).toEqual(['canvas:2'])
})

test('disabling the module mid-edit still lands the committed edit', async () => {
  const { vault, file, view, editor } = await board()
  const release = vault.hold()
  editor.commit('canvas:2')
  await idle()
  view.refreshModule(false)
  release()
  await idle()
  expect(file.text).toBe('canvas:2')
  expect(editor.destroyed).toBe(true)
  expect(content(view).message).toContain('disabled')
  expect(vault.paths()).toEqual(['Boards/Plan.opalcanvas'])
})
