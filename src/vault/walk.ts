import type { TAbstractFile, TFolder } from '../types'

// Dot-prefixed names (.git, .obsidian, .trash, .opal, ...) are skipped wholesale;
// node_modules is the one non-dot dir worth ignoring.
export function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules'
}

// Leading-dot files (".env") have no extension; only a dot past index 0 splits.
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function basenameOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

// Append a markdown extension unless the name already ends in .md (case-insensitive).
export function ensureMdExt(name: string): string {
  return /\.md$/i.test(name) ? name : `${name}.md`
}

// Vault path convention: '/'-joined, no leading slash, "" for root.
export function joinPath(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name
}

export function parentPath(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export function nameOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? path : path.slice(slash + 1)
}

function compareEntries(a: TAbstractFile, b: TAbstractFile): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
}

// Enumerate the directory structure only — no file contents are read, and
// per-file stats are left as placeholders (hydrated by read()/write()). Keeps
// "open vault" instant even on a 10k-note vault.
export async function buildTree(root: FileSystemDirectoryHandle): Promise<TFolder> {
  return buildFolder(root, '', root.name || 'vault')
}

async function buildFolder(
  dir: FileSystemDirectoryHandle,
  path: string,
  name: string,
): Promise<TFolder> {
  const children: TAbstractFile[] = []
  for await (const entry of dir.values()) {
    if (isIgnoredName(entry.name)) continue
    const childPath = joinPath(path, entry.name)
    if (entry.kind === 'directory') {
      // kind === 'directory' guarantees a directory handle; the base
      // FileSystemHandle type is a union the compiler can't narrow by kind.
      const sub = entry as FileSystemDirectoryHandle
      children.push(await buildFolder(sub, childPath, entry.name))
    } else {
      children.push({
        kind: 'file',
        path: childPath,
        name: entry.name,
        basename: basenameOf(entry.name),
        ext: extOf(entry.name),
        stat: { size: 0, mtimeMs: 0 },
      })
    }
  }
  children.sort(compareEntries)
  return { kind: 'folder', path, name, children }
}

// Recursively yield every (non-ignored) file handle with its vault path.
export async function* walkFiles(
  dir: FileSystemDirectoryHandle,
  prefix = '',
): AsyncGenerator<{ path: string; handle: FileSystemFileHandle }> {
  for await (const entry of dir.values()) {
    if (isIgnoredName(entry.name)) continue
    const childPath = joinPath(prefix, entry.name)
    if (entry.kind === 'directory') {
      const sub = entry as FileSystemDirectoryHandle
      yield* walkFiles(sub, childPath)
    } else {
      const file = entry as FileSystemFileHandle
      yield { path: childPath, handle: file }
    }
  }
}

export async function resolveDir(
  root: FileSystemDirectoryHandle,
  path: string,
  create = false,
): Promise<FileSystemDirectoryHandle> {
  let dir = root
  for (const seg of path.split('/')) {
    if (!seg) continue
    dir = await dir.getDirectoryHandle(seg, { create })
  }
  return dir
}

export async function resolveFile(
  root: FileSystemDirectoryHandle,
  path: string,
  create = false,
  createParents = create,
): Promise<FileSystemFileHandle> {
  const dir = await resolveDir(root, parentPath(path), createParents)
  return dir.getFileHandle(nameOf(path), { create })
}
