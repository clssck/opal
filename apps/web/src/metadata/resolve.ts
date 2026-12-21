import { nameOf, parentPath } from '../vault/walk'

// Resolves a link target (as written in a note) to an actual vault path, in the
// spirit of Obsidian: exact path, then relative to the source note, then a
// shortest-path basename match. Pure + synchronous so both the worker (md
// links) and the reading view (attachments) can reuse it.

export interface ResolveIndex {
  /** lowercased path without trailing .md -> actual path */
  byPath: Map<string, string>
  /** lowercased basename without .md -> actual paths */
  byName: Map<string, string[]>
}

// Normalize a path or cleaned target to a lookup key: lowercased, no trailing .md.
export function keyOf(value: string): string {
  return value.replace(/\.md$/i, '').toLowerCase()
}

// Strip a link target down to its path. Markdown destinations with URL-encoded
// filename delimiters escape them so they don't become wiki heading/block refs.
export function cleanTarget(target: string): string {
  const subpath = target.search(/(?<!\\)[#^]/)
  const path = subpath < 0 ? target : target.slice(0, subpath)
  return path
    .replace(/^\.?\//, '')
    .trim()
    .replace(/\\([#^])|^\\(\s)/g, '$1$2')
}

// The basename key of a link target. Every link that resolves to a note shares
// that note's basename (exact, relative, and shortest-basename resolution all end
// at the same filename), so backlinks can fetch just the links whose name_key
// matches a note's basename instead of scanning every link in the vault.
export function targetNameKey(target: string): string {
  return keyOf(nameOf(cleanTarget(target)))
}

export function buildResolveIndex(paths: string[]): ResolveIndex {
  const index: ResolveIndex = { byPath: new Map(), byName: new Map() }
  for (const path of paths) addResolvePath(index, path)
  return index
}

export function addResolvePath(index: ResolveIndex, path: string): void {
  index.byPath.set(keyOf(path), path)
  const base = keyOf(nameOf(path))
  const list = index.byName.get(base)
  if (list) list.push(path)
  else index.byName.set(base, [path])
}

export function resolveLink(target: string, index: ResolveIndex, fromPath = ''): string | null {
  const clean = cleanTarget(target)
  if (!clean) return null
  const key = keyOf(clean)

  const exact = index.byPath.get(key)
  if (exact) return exact

  if (fromPath) {
    const dir = parentPath(fromPath)
    if (dir) {
      const rel = index.byPath.get(keyOf(`${dir}/${clean}`))
      if (rel) return rel
    }
  }

  if (!clean.includes('/')) {
    const named = index.byName.get(key)
    if (named && named.length > 0) {
      return named.reduce((a, b) => (b.length < a.length ? b : a))
    }
  }
  return null
}
