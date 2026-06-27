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
})
