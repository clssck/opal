import { describe, expect, it } from 'vitest'
import {
  childNameTaken,
  collectFiles,
  collectFolders,
  entryNameError,
  findEntry,
  findFolder,
  firstMarkdown,
  flattenTree,
  folderNotePath,
  markdownFilesForTree,
  openableFilesForTree,
  uniqueChildName,
} from '../src/tree'
import type { TFolder } from '../src/types'
import { ensureCanvasExt, ensureMdExt } from '../src/vault/walk'

const tree: TFolder = {
  kind: 'folder',
  path: '',
  name: 'vault',
  children: [
    {
      kind: 'folder',
      path: 'notes',
      name: 'notes',
      children: [
        {
          kind: 'file',
          path: 'notes/a.md',
          name: 'a.md',
          basename: 'a',
          ext: 'md',
          stat: { size: 0, mtimeMs: 0 },
        },
        {
          kind: 'file',
          path: 'notes/pic.png',
          name: 'pic.png',
          basename: 'pic',
          ext: 'png',
          stat: { size: 0, mtimeMs: 0 },
        },
      ],
    },
    {
      kind: 'file',
      path: 'root.md',
      name: 'root.md',
      basename: 'root',
      ext: 'md',
      stat: { size: 0, mtimeMs: 0 },
    },
  ],
}

const mdFile = (path: string) => {
  const name = path.split('/').pop() ?? path
  return {
    kind: 'file' as const,
    path,
    name,
    basename: name.replace(/\.md$/i, ''),
    ext: 'md',
    stat: { size: 0, mtimeMs: 0 },
  }
}

const folderNotesTree: TFolder = {
  kind: 'folder',
  path: '',
  name: 'vault',
  children: [
    mdFile('index.md'),
    {
      kind: 'folder',
      path: 'Projects',
      name: 'Projects',
      children: [
        mdFile('Projects/Projects.md'),
        mdFile('Projects/index.md'),
        mdFile('Projects/overview.md'),
      ],
    },
    {
      kind: 'folder',
      path: 'Daily',
      name: 'Daily',
      children: [mdFile('Daily/index.md'), mdFile('Daily/log.md')],
    },
    {
      kind: 'folder',
      path: 'Empty',
      name: 'Empty',
      children: [],
    },
  ],
}

describe('flattenTree', () => {
  it('shows only top-level rows when nothing is expanded', () => {
    expect(flattenTree(tree, {}).map((r) => [r.entry.path, r.depth])).toEqual([
      ['notes', 0],
      ['root.md', 0],
    ])
  })

  it('includes a folder\u2019s children (with depth) when it is expanded', () => {
    expect(flattenTree(tree, { notes: true }).map((r) => [r.entry.path, r.depth])).toEqual([
      ['notes', 0],
      ['notes/a.md', 1],
      ['notes/pic.png', 1],
      ['root.md', 0],
    ])
  })

  it('hides a folder’s own folder note while keeping regular children', () => {
    expect(
      flattenTree(folderNotesTree, { Projects: true, Daily: true }).map((r) => r.entry.path),
    ).toEqual(['index.md', 'Projects', 'Projects/overview.md', 'Daily', 'Daily/log.md', 'Empty'])
  })

  it('reuses row objects for entries shared by a newer snapshot', () => {
    const before = flattenTree(tree, { notes: true })
    const added = { ...tree, children: [...tree.children, { ...tree.children[1], path: 'z.md' }] }
    const after = flattenTree(added, { notes: true })
    // Unchanged entries keep their row object, so keyed explorer rows don't re-render.
    expect(after.slice(0, before.length)).toEqual(before)
    for (let index = 0; index < before.length; index++) expect(after[index]).toBe(before[index])
    expect(after.at(-1)?.entry.path).toBe('z.md')
  })

  it('counts siblings without hidden folder notes and repositions only shifted rows', () => {
    const counts = new Map<string, number>()
    const expanded = { Projects: true, Daily: true, Empty: true }
    const before = flattenTree(folderNotesTree, expanded, counts)
    expect(before.map((r) => [r.entry.path, r.positionInSet])).toEqual([
      ['index.md', 1],
      ['Projects', 2],
      ['Projects/overview.md', 1],
      ['Daily', 3],
      ['Daily/log.md', 1],
      ['Empty', 4],
    ])
    expect(Object.fromEntries(counts)).toEqual({ '': 4, Projects: 1, Daily: 1, Empty: 0 })

    const prepended = {
      ...folderNotesTree,
      children: [mdFile('new.md'), ...folderNotesTree.children],
    }
    const after = flattenTree(prepended, expanded)
    expect(after.find((r) => r.entry.path === 'Daily')?.positionInSet).toBe(4)
    // The earlier snapshot's row is not mutated; rows that did not move are reused.
    expect(before[3]?.positionInSet).toBe(3)
    expect(after.find((r) => r.entry.path === 'Daily/log.md')).toBe(before[4])
  })
})

describe('collectFiles', () => {
  it('collects every file, optionally filtered by extension', () => {
    expect(
      collectFiles(tree)
        .map((f) => f.path)
        .sort(),
    ).toEqual(['notes/a.md', 'notes/pic.png', 'root.md'])
    expect(
      collectFiles(tree, 'md')
        .map((f) => f.path)
        .sort(),
    ).toEqual(['notes/a.md', 'root.md'])
  })
})

describe('findEntry / findFolder / firstMarkdown', () => {
  it('finds entries and folders by path', () => {
    expect(findEntry(tree, 'notes/a.md')?.name).toBe('a.md')
    expect(findFolder(tree, 'notes')?.kind).toBe('folder')
    expect(findFolder(tree, '')).toBe(tree)
    expect(findFolder(tree, 'notes/a.md')).toBeNull()
  })

  it('prefers a shallow markdown file', () => {
    expect(firstMarkdown(tree)?.path).toBe('root.md')
  })
})

describe('ensureMdExt', () => {
  it('adds .md only when missing (case-insensitive)', () => {
    expect(ensureMdExt('foo')).toBe('foo.md')
    expect(ensureMdExt('foo.md')).toBe('foo.md')
    expect(ensureMdExt('foo.MD')).toBe('foo.MD')
  })
})

describe('canvas files', () => {
  it('recognizes existing suffixes and checks collisions on the final file name', () => {
    const name = 'API.v2.OpalCanvas'
    const file = { ...mdFile(name), basename: 'API.v2', ext: 'opalcanvas' }
    const root = { ...tree, children: [...tree.children, file] }
    expect(ensureCanvasExt('API.v2')).toBe('API.v2.opalcanvas')
    expect(ensureCanvasExt(name)).toBe(name)
    expect(entryNameError(root, 'canvas', ' api.v2 ')).toMatch(/exists/i)
    expect(entryNameError(root, 'canvas', 'root')).toBeNull()
    expect(entryNameError(root, 'canvas', '.hidden')).toMatch(/hidden/i)
    expect(entryNameError(root, 'canvas', 'nested/board')).toMatch(/slash/i)
    expect(openableFilesForTree(root).map((entry) => entry.path)).toEqual([
      name,
      'root.md',
      'notes/a.md',
    ])
    expect(markdownFilesForTree(root).map((entry) => entry.path)).toEqual(['root.md', 'notes/a.md'])
  })
})

describe('collectFolders', () => {
  it('lists folder paths excluding root, sorted', () => {
    expect(collectFolders(tree)).toEqual(['notes'])
    expect(collectFolders(null)).toEqual([])
  })
})

describe('uniqueChildName', () => {
  it('returns the base name when free', () => {
    expect(uniqueChildName(findFolder(tree, ''), 'Untitled', 'md')).toBe('Untitled.md')
  })
  it('suffixes to avoid a collision (case-insensitive)', () => {
    expect(uniqueChildName(findFolder(tree, 'notes'), 'a', 'md')).toBe('a 1.md')
  })
  it('omits the dot when ext is empty', () => {
    expect(uniqueChildName(findFolder(tree, ''), 'New folder', '')).toBe('New folder')
  })
})

describe('childNameTaken', () => {
  it('matches case-insensitively on the full child name', () => {
    expect(childNameTaken(findFolder(tree, 'notes'), 'A.MD')).toBe(true)
    expect(childNameTaken(findFolder(tree, 'notes'), 'b.md')).toBe(false)
  })
})

describe('entryNameError', () => {
  const notes = () => findFolder(tree, 'notes')
  it('rejects empty, slashes, hidden, and collisions', () => {
    expect(entryNameError(notes(), 'note', '   ')).toMatch(/name/i)
    expect(entryNameError(notes(), 'note', 'x/y')).toMatch(/slash/i)
    expect(entryNameError(notes(), 'folder', '.hidden')).toMatch(/hidden/i)
    expect(entryNameError(notes(), 'note', 'a')).toMatch(/exists/i)
  })
  it('accepts a fresh, valid name', () => {
    expect(entryNameError(notes(), 'note', 'fresh')).toBeNull()
    expect(entryNameError(notes(), 'folder', 'Archive')).toBeNull()
  })
  it('rejects a missing destination folder', () => {
    expect(entryNameError(null, 'note', 'fresh')).toMatch(/folder/i)
    expect(entryNameError(findFolder(tree, 'gone'), 'folder', 'x')).toMatch(/folder/i)
  })
})

describe('folderNotePath', () => {
  it('resolves root and folder note candidates in priority order', () => {
    expect(folderNotePath(folderNotesTree, '')).toBe('index.md')
    expect(folderNotePath(folderNotesTree, 'Projects')).toBe('Projects/Projects.md')
    expect(folderNotePath(folderNotesTree, 'Daily')).toBe('Daily/index.md')
  })

  it('returns null when there is no folder note candidate', () => {
    expect(folderNotePath(folderNotesTree, 'Empty')).toBeNull()
    expect(folderNotePath(folderNotesTree, 'Projects/overview.md')).toBeNull()
    expect(folderNotePath(folderNotesTree, 'Missing')).toBeNull()
  })
})
