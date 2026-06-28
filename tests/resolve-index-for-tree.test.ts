import { describe, expect, it } from 'vitest'
import { resolveIndexForTree } from '../src/tree'
import type { TFolder } from '../src/types'

function file(path: string) {
  const name = path.split('/').pop() ?? path
  const dot = name.lastIndexOf('.')
  return {
    kind: 'file' as const,
    path,
    name,
    basename: dot >= 0 ? name.slice(0, dot) : name,
    ext: dot >= 0 ? name.slice(dot + 1) : '',
    stat: { size: 0, mtimeMs: 0 },
  }
}

function folder(path: string, children: TFolder['children']): TFolder {
  return {
    kind: 'folder',
    path,
    name: path.split('/').pop() ?? path,
    children,
  }
}

function vault(paths: string[]): TFolder {
  return {
    kind: 'folder',
    path: '',
    name: 'vault',
    children: paths.map(file),
  }
}

describe('resolveIndexForTree', () => {
  it('reuses the cached index for the same tree object', () => {
    const tree = vault(['a.md', 'b.md'])
    const first = resolveIndexForTree(tree)
    const second = resolveIndexForTree(tree)

    expect(second).toBe(first)
  })

  it('rebuilds when the tree object identity changes', () => {
    const firstTree = vault(['a.md'])
    const secondTree = vault(['a.md'])

    const first = resolveIndexForTree(firstTree)
    const second = resolveIndexForTree(secondTree)

    expect(second).not.toBe(first)
    expect(second.byPath.get('a')).toBe('a.md')
  })

  it('indexes files recursively, including folder notes hidden from the tree UI', () => {
    const tree: TFolder = {
      kind: 'folder',
      path: '',
      name: 'vault',
      children: [
        file('Root.md'),
        folder('Projects', [
          file('Projects/Projects.md'),
          folder('Projects/Sub', [file('Projects/Sub/Deep.md')]),
        ]),
      ],
    }

    const index = resolveIndexForTree(tree)

    expect(index.byPath.get('root')).toBe('Root.md')
    expect(index.byPath.get('projects/projects')).toBe('Projects/Projects.md')
    expect(index.byPath.get('projects/sub/deep')).toBe('Projects/Sub/Deep.md')
    expect(index.byName.get('deep')).toEqual(['Projects/Sub/Deep.md'])
  })

  it('does not leak a previous tree index through the null-tree cache entry', () => {
    resolveIndexForTree(vault(['stale.md']))

    const empty = resolveIndexForTree(null)

    expect(empty.byPath.size).toBe(0)
    expect(empty.byName.size).toBe(0)
    expect(resolveIndexForTree(null)).toBe(empty)
    expect(resolveIndexForTree(vault(['fresh.md'])).byPath.get('fresh')).toBe('fresh.md')
  })
})
