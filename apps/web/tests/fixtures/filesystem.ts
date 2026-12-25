export type MemoryTree = { [name: string]: string | Uint8Array | MemoryTree }

type FileNode = {
  kind: 'file'
  name: string
  data: Uint8Array
  mtime: number
  parent: DirectoryNode
}

type DirectoryNode = {
  kind: 'directory'
  name: string
  children: Map<string, FileNode | DirectoryNode>
  parent: DirectoryNode | null
}

interface FailureHooks {
  write?: (path: string) => void
  remove?: (path: string) => void
  beforeCreate?: (path: string) => void
  beforeCreateAsync?: (path: string) => Promise<void>
  beforeGetFile?: (path: string) => Promise<void>
}

export class MemoryFileSystem {
  readonly rootNode: DirectoryNode
  readonly root: FileSystemDirectoryHandle
  forbidArrayBuffer = false
  nativeMove = false
  failures: FailureHooks = {}
  private clock = 100

  constructor(tree: MemoryTree = {}, rootName = 'vault') {
    this.rootNode = { kind: 'directory', name: rootName, children: new Map(), parent: null }
    this.seed(this.rootNode, tree)
    this.root = new MemoryDirectoryHandle(
      this,
      this.rootNode,
    ) as unknown as FileSystemDirectoryHandle
  }

  pathOf(node: FileNode | DirectoryNode): string {
    const parts: string[] = []
    let current: FileNode | DirectoryNode | null = node
    while (current?.parent) {
      parts.push(current.name)
      current = current.parent
    }
    return parts.reverse().join('/')
  }

  tick(): number {
    return ++this.clock
  }

  exists(path: string): boolean {
    return this.lookup(path) !== null
  }

  text(path: string): string {
    const node = this.lookup(path)
    if (node?.kind !== 'file') throw new Error(`Missing file: ${path}`)
    return new TextDecoder().decode(node.data)
  }
  touch(path: string): void {
    const node = this.lookup(path)
    if (node?.kind !== 'file') throw new Error(`Missing file: ${path}`)
    node.mtime = this.tick()
  }
  putText(path: string, content: string, preserveMtime = false): void {
    const slash = path.lastIndexOf('/')
    const parentPath = slash === -1 ? '' : path.slice(0, slash)
    const name = slash === -1 ? path : path.slice(slash + 1)
    const parent = this.lookup(parentPath)
    if (parent?.kind !== 'directory') throw new Error(`Missing directory: ${parentPath}`)
    const existing = parent.children.get(name)
    if (existing?.kind === 'directory') throw new Error(`Path is a directory: ${path}`)
    const data = new TextEncoder().encode(content)
    if (existing) {
      existing.data = data
      if (!preserveMtime) existing.mtime = this.tick()
    } else {
      parent.children.set(name, { kind: 'file', name, data, mtime: this.tick(), parent })
    }
  }

  remove(path: string): void {
    const node = this.lookup(path)
    if (!node?.parent) throw new DOMException('Not found', 'NotFoundError')
    node.parent.children.delete(node.name)
  }

  private lookup(path: string): FileNode | DirectoryNode | null {
    let node: FileNode | DirectoryNode = this.rootNode
    for (const segment of path.split('/').filter(Boolean)) {
      if (node.kind !== 'directory') return null
      const child = node.children.get(segment)
      if (!child) return null
      node = child
    }
    return node
  }

  private seed(parent: DirectoryNode, tree: MemoryTree): void {
    for (const [name, value] of Object.entries(tree)) {
      if (typeof value === 'string' || value instanceof Uint8Array) {
        const data = typeof value === 'string' ? new TextEncoder().encode(value) : value
        parent.children.set(name, { kind: 'file', name, data, mtime: this.tick(), parent })
      } else {
        const directory: DirectoryNode = {
          kind: 'directory',
          name,
          children: new Map(),
          parent,
        }
        parent.children.set(name, directory)
        this.seed(directory, value)
      }
    }
  }
}

class MemoryDirectoryHandle {
  readonly kind = 'directory' as const

  constructor(
    private readonly fs: MemoryFileSystem,
    readonly node: DirectoryNode,
  ) {}

  get name(): string {
    return this.node.name
  }

  async *values(): AsyncGenerator<FileSystemHandle> {
    for (const child of this.node.children.values()) {
      yield (child.kind === 'directory'
        ? new MemoryDirectoryHandle(this.fs, child)
        : new MemoryFileHandle(this.fs, child)) as unknown as FileSystemHandle
    }
  }

  async *keys(): AsyncGenerator<string> {
    for (const child of this.node.children.values()) yield child.name
  }

  async getDirectoryHandle(
    name: string,
    options: FileSystemGetDirectoryOptions = {},
  ): Promise<FileSystemDirectoryHandle> {
    let existing = this.node.children.get(name)
    if (existing?.kind === 'directory') {
      return new MemoryDirectoryHandle(this.fs, existing) as unknown as FileSystemDirectoryHandle
    }
    if (existing || !options.create) throw new DOMException('Not found', 'NotFoundError')
    const parentPath = this.fs.pathOf(this.node)
    const path = parentPath ? `${parentPath}/${name}` : name
    await this.fs.failures.beforeCreateAsync?.(path)
    this.fs.failures.beforeCreate?.(path)
    existing = this.node.children.get(name)
    if (existing?.kind === 'directory') {
      return new MemoryDirectoryHandle(this.fs, existing) as unknown as FileSystemDirectoryHandle
    }
    if (existing) throw new DOMException('Path type changed', 'TypeMismatchError')
    const directory: DirectoryNode = {
      kind: 'directory',
      name,
      children: new Map(),
      parent: this.node,
    }
    this.node.children.set(name, directory)
    return new MemoryDirectoryHandle(this.fs, directory) as unknown as FileSystemDirectoryHandle
  }

  async getFileHandle(
    name: string,
    options: FileSystemGetFileOptions = {},
  ): Promise<FileSystemFileHandle> {
    let existing = this.node.children.get(name)
    if (existing?.kind === 'file') {
      return new MemoryFileHandle(this.fs, existing) as unknown as FileSystemFileHandle
    }
    if (existing || !options.create) throw new DOMException('Not found', 'NotFoundError')
    const parentPath = this.fs.pathOf(this.node)
    const path = parentPath ? `${parentPath}/${name}` : name
    await this.fs.failures.beforeCreateAsync?.(path)
    this.fs.failures.beforeCreate?.(path)
    existing = this.node.children.get(name)
    if (existing?.kind === 'file') {
      return new MemoryFileHandle(this.fs, existing) as unknown as FileSystemFileHandle
    }
    if (existing) throw new DOMException('Path type changed', 'TypeMismatchError')
    const file: FileNode = {
      kind: 'file',
      name,
      data: new Uint8Array(),
      mtime: this.fs.tick(),
      parent: this.node,
    }
    this.node.children.set(name, file)
    return new MemoryFileHandle(this.fs, file) as unknown as FileSystemFileHandle
  }

  async removeEntry(name: string): Promise<void> {
    const child = this.node.children.get(name)
    if (!child) throw new DOMException('Not found', 'NotFoundError')
    this.fs.failures.remove?.(this.fs.pathOf(child))
    this.node.children.delete(name)
  }
}

class MemoryFileHandle {
  readonly kind = 'file' as const
  readonly move?: (destination: FileSystemDirectoryHandle, name?: string) => Promise<void>

  constructor(
    private readonly fs: MemoryFileSystem,
    readonly node: FileNode,
  ) {
    if (fs.nativeMove) {
      this.move = async (destination, name = node.name) => {
        const target = (destination as unknown as MemoryDirectoryHandle).node
        if (target.children.has(name)) throw new DOMException('Exists', 'InvalidModificationError')
        node.parent.children.delete(node.name)
        node.parent = target
        node.name = name
        target.children.set(name, node)
      }
    }
  }

  get name(): string {
    return this.node.name
  }

  async getFile(): Promise<File> {
    await this.fs.failures.beforeGetFile?.(this.fs.pathOf(this.node))
    const file = new File([this.node.data], this.node.name, { lastModified: this.node.mtime })
    if (this.fs.forbidArrayBuffer) {
      Object.defineProperty(file, 'arrayBuffer', {
        value: () => {
          throw new Error('arrayBuffer() must not be used')
        },
      })
    }
    return file
  }

  async createWritable(): Promise<FileSystemWritableFileStream> {
    const chunks: Uint8Array[] = []
    const write = async (value: FileSystemWriteChunkType): Promise<void> => {
      this.fs.failures.write?.(this.fs.pathOf(this.node))
      if (typeof value === 'string') chunks.push(new TextEncoder().encode(value))
      else if (value instanceof Blob) chunks.push(new Uint8Array(await value.arrayBuffer()))
      else if (ArrayBuffer.isView(value)) {
        chunks.push(
          new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)),
        )
      } else if (value instanceof ArrayBuffer) chunks.push(new Uint8Array(value.slice(0)))
      else throw new Error('Unsupported fake write command')
    }
    const close = async (): Promise<void> => {
      const length = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
      const data = new Uint8Array(length)
      let offset = 0
      for (const chunk of chunks) {
        data.set(chunk, offset)
        offset += chunk.byteLength
      }
      this.node.data = data
      this.node.mtime = this.fs.tick()
    }
    return {
      write,
      close,
      abort: async () => undefined,
    } as unknown as FileSystemWritableFileStream
  }
}
