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

function keyOf(path: string): string {
  return path.replace(/\.md$/i, '').toLowerCase()
}

export function buildResolveIndex(paths: string[]): ResolveIndex {
  const byPath = new Map<string, string>()
  const byName = new Map<string, string[]>()
  for (const path of paths) {
    byPath.set(keyOf(path), path)
    const base = keyOf(nameOf(path))
    const list = byName.get(base)
    if (list) list.push(path)
    else byName.set(base, [path])
  }
  return { byPath, byName }
}

export function resolveLink(target: string, index: ResolveIndex, fromPath = ''): string | null {
  const clean = target
    .split('#')[0]
    .split('^')[0]
    .replace(/^\.?\//, '')
    .trim()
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
