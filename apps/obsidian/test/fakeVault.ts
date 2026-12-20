/// <reference types="bun" />
class FakeFile {
  constructor(
    public path: string,
    public text: string,
  ) {}

  get extension() {
    return this.path.slice(this.path.lastIndexOf('.') + 1)
  }
}

type VaultEvent = 'create' | 'modify' | 'delete' | 'rename'
type VaultEntry = FakeFile | { path: string }
type Listener = (file: VaultEntry, oldPath: string) => void

export class FakeVault {
  private readonly files = new Map<string, FakeFile>()
  private readonly listeners = new Set<{ event: VaultEvent; listener: Listener }>()
  private readonly held = new Map<string, (text: string) => Promise<string>>()
  readonly reads: string[] = []

  getMarkdownFiles() {
    return [...this.files.values()].filter((file) => file.extension.toLowerCase() === 'md')
  }

  getFileByPath(path: string) {
    return this.files.get(path) ?? null
  }

  on(event: VaultEvent, listener: Listener) {
    const ref = { event, listener }
    this.listeners.add(ref)
    return ref
  }

  offref(ref: { event: VaultEvent; listener: Listener }) {
    this.listeners.delete(ref)
  }

  cachedRead(file: FakeFile) {
    this.reads.push(file.path)
    const hold = this.held.get(file.path)
    this.held.delete(file.path)
    return hold ? hold(file.text) : Promise.resolve(file.text)
  }

  holdRead(path: string) {
    const { promise: release, resolve } = Promise.withResolvers<void>()
    this.held.set(path, (text) => release.then(() => text))
    return resolve
  }

  create(path: string, text: string) {
    const file = new FakeFile(path, text)
    this.files.set(path, file)
    this.emit('create', file)
    return file
  }

  modify(file: FakeFile, text: string) {
    file.text = text
    this.emit('modify', file)
  }

  rename(file: FakeFile, path: string) {
    const oldPath = file.path
    this.move(file, path)
    this.emit('rename', file, oldPath)
  }

  delete(file: FakeFile) {
    this.files.delete(file.path)
    this.emit('delete', file)
  }

  createFolder(path: string, fileName: string, text: string) {
    const file = new FakeFile(`${path}/${fileName}`, text)
    this.files.set(file.path, file)
    this.emit('create', { path })
    return file
  }

  renameFolder(oldPath: string, path: string) {
    for (const file of this.files.values()) {
      if (file.path.startsWith(`${oldPath}/`)) {
        this.move(file, path + file.path.slice(oldPath.length))
      }
    }
    this.emit('rename', { path }, oldPath)
  }

  deleteFolder(path: string) {
    for (const file of this.files.values()) {
      if (file.path.startsWith(`${path}/`)) this.files.delete(file.path)
    }
    this.emit('delete', { path })
  }

  private move(file: FakeFile, path: string) {
    this.files.delete(file.path)
    file.path = path
    this.files.set(path, file)
  }

  private emit(event: VaultEvent, file: VaultEntry, oldPath = file.path) {
    for (const ref of this.listeners) {
      if (ref.event === event) ref.listener(file, oldPath)
    }
  }
}
