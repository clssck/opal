import { describe, expect, it } from 'vitest'
import {
  closeTab,
  deleteTabPaths,
  limitTabs,
  type OpenTab,
  openTab,
  pinTab,
  renameTabPaths,
} from '../src/tabs'

const tab = (path: string, lastActiveAt: number, preview = false): OpenTab => ({
  path,
  preview,
  lastActiveAt,
})

describe('openTab', () => {
  it('reuses an existing tab without duplicating or changing pinned tabs to preview', () => {
    const tabs = [tab('a.md', 1), tab('b.md', 2)]

    expect(
      openTab(tabs, {
        path: 'a.md',
        preview: true,
        reusePreview: true,
        activePath: 'b.md',
        activatedAt: 3,
        limit: { enabled: false, limit: 1 },
      }),
    ).toEqual([tab('a.md', 3), tab('b.md', 2)])
  })

  it('replaces an existing preview tab when preview reuse is enabled', () => {
    const tabs = [tab('scratch.md', 1, true), tab('pinned.md', 2)]

    expect(
      openTab(tabs, {
        path: 'next.md',
        preview: true,
        reusePreview: true,
        activePath: 'scratch.md',
        activatedAt: 3,
        limit: { enabled: false, limit: 1 },
      }),
    ).toEqual([tab('next.md', 3, true), tab('pinned.md', 2)])
  })

  it('opens a new pinned tab when preview reuse is disabled', () => {
    const tabs = [tab('a.md', 1, true)]

    expect(
      openTab(tabs, {
        path: 'b.md',
        preview: false,
        reusePreview: false,
        activePath: 'a.md',
        activatedAt: 2,
        limit: { enabled: false, limit: 1 },
      }),
    ).toEqual([tab('a.md', 1, true), tab('b.md', 2)])
  })

  it('keeps ordinary opens pinned when preview reuse is disabled and later re-enabled', () => {
    const opened = openTab([], {
      path: 'ordinary.md',
      preview: false,
      reusePreview: false,
      activePath: null,
      activatedAt: 1,
      limit: { enabled: false, limit: 1 },
    })

    expect(
      openTab(opened, {
        path: 'preview.md',
        preview: true,
        reusePreview: true,
        activePath: 'ordinary.md',
        activatedAt: 2,
        limit: { enabled: false, limit: 1 },
      }),
    ).toEqual([tab('ordinary.md', 1), tab('preview.md', 2, true)])
  })
})

describe('pinTab', () => {
  it('pins only the requested preview tab', () => {
    expect(pinTab([tab('a.md', 1, true), tab('b.md', 2, true)], 'a.md')).toEqual([
      tab('a.md', 1),
      tab('b.md', 2, true),
    ])
  })
})

describe('closeTab', () => {
  const tabs = [tab('a.md', 1), tab('b.md', 4), tab('c.md', 3)]

  it('selects the right neighbor for right close behavior', () => {
    expect(closeTab(tabs, 'b.md', 'b.md', 'right')).toEqual({
      tabs: [tab('a.md', 1), tab('c.md', 3)],
      nextPath: 'c.md',
    })
  })

  it('selects the left neighbor for left close behavior', () => {
    expect(closeTab(tabs, 'b.md', 'b.md', 'left')).toEqual({
      tabs: [tab('a.md', 1), tab('c.md', 3)],
      nextPath: 'a.md',
    })
  })

  it('selects the most recently active remaining tab for recent close behavior', () => {
    expect(closeTab(tabs, 'b.md', 'b.md', 'recent')).toEqual({
      tabs: [tab('a.md', 1), tab('c.md', 3)],
      nextPath: 'c.md',
    })
  })

  it('keeps the active tab when closing an inactive tab', () => {
    expect(closeTab(tabs, 'a.md', 'b.md', 'right')).toEqual({
      tabs: [tab('b.md', 4), tab('c.md', 3)],
      nextPath: 'b.md',
    })
  })
})

describe('renameTabPaths', () => {
  it('renames exact paths and folder descendants', () => {
    expect(
      renameTabPaths(
        [tab('notes.md', 1), tab('Folder/a.md', 2), tab('Folder/Sub/b.md', 3), tab('Other.md', 4)],
        'Folder',
        'Archive',
      ),
    ).toEqual([
      tab('notes.md', 1),
      tab('Archive/a.md', 2),
      tab('Archive/Sub/b.md', 3),
      tab('Other.md', 4),
    ])
  })
})

describe('deleteTabPaths', () => {
  it('removes exact paths and folder descendants', () => {
    expect(
      deleteTabPaths(
        [tab('Folder.md', 1), tab('Folder/a.md', 2), tab('Folder/Sub/b.md', 3), tab('Other.md', 4)],
        'Folder',
        'Folder/a.md',
        'right',
      ),
    ).toEqual({
      tabs: [tab('Folder.md', 1), tab('Other.md', 4)],
      nextPath: 'Other.md',
    })
  })
})

describe('limitTabs', () => {
  it('does not evict tabs when the explicit open limit is disabled', () => {
    const tabs = [tab('a.md', 1), tab('b.md', 2), tab('c.md', 3)]

    expect(limitTabs(tabs, 'c.md', { enabled: false, limit: 2 })).toEqual(tabs)
  })

  it('trims least-recent inactive tabs only when the explicit open limit is enabled', () => {
    expect(
      limitTabs([tab('old.md', 1), tab('active.md', 2), tab('new.md', 3)], 'active.md', {
        enabled: true,
        limit: 2,
      }),
    ).toEqual([tab('active.md', 2), tab('new.md', 3)])
  })
})
