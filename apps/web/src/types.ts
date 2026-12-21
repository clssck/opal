// Core domain types for an Opal vault.
//
// Path convention: vault-relative, '/'-separated, NO leading slash.
//   root folder      -> path = ""
//   "notes/foo.md"   -> name "foo.md", basename "foo", ext "md"
// Paths are the stable identity of a file across the store, metadata index,
// and vault adapter.

export interface FileStat {
  /** Size in bytes. */
  size: number
  /** Last-modified time, epoch milliseconds. Used for external-edit conflict detection. */
  mtimeMs: number
  /** Text reads and saves also detect same-size edits with preserved timestamps. */
  textDigest?: string
}

export interface TFile {
  kind: 'file'
  path: string
  name: string
  basename: string
  /** Lowercase extension without the dot, e.g. "md", "png". Empty string if none. */
  ext: string
  stat: FileStat
}

export interface TFolder {
  kind: 'folder'
  path: string
  name: string
  children: TAbstractFile[]
}

export type TAbstractFile = TFile | TFolder

export function isFile(f: TAbstractFile): f is TFile {
  return f.kind === 'file'
}

export function isFolder(f: TAbstractFile): f is TFolder {
  return f.kind === 'folder'
}

/** True for files Opal opens in the markdown editor. */
export function isMarkdown(f: TAbstractFile): f is TFile {
  return f.kind === 'file' && f.ext === 'md'
}
