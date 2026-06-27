import { describe, expect, it } from 'vitest'
import type { TFile, TFolder } from '../src/types'
import { generateWaypointList, updateWaypointInContent, WAYPOINT_END } from '../src/waypoint'

function file(path: string): TFile {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return {
    kind: 'file',
    path,
    name,
    basename: name.replace(/\.md$/, ''),
    ext: 'md',
    stat: { size: 0, mtimeMs: 0 },
  }
}

const tree: TFolder = {
  kind: 'folder',
  path: 'Area',
  name: 'Area',
  children: [
    {
      kind: 'folder',
      path: 'Area/Sub',
      name: 'Sub',
      children: [file('Area/Sub/Sub.md'), file('Area/Sub/Note B.md')],
    },
    file('Area/Area.md'),
    file('Area/Note A.md'),
  ],
}

describe('generateWaypointList', () => {
  it('nests folders (linked to their folder note) and omits folder notes', () => {
    expect(generateWaypointList(tree)).toBe(
      '- **[[Area/Sub/Sub|Sub]]**\n\t- [[Area/Sub/Note B|Note B]]\n- [[Area/Note A|Note A]]',
    )
  })
})

describe('updateWaypointInContent', () => {
  it('expands the bare flag into a Begin/End block', () => {
    const out = updateWaypointInContent('intro\n%% Waypoint %%\nrest', 'LIST')
    expect(out).toBe('intro\n%% Begin Waypoint %%\nLIST\n%% End Waypoint %%\nrest')
  })

  it('replaces an existing generated block', () => {
    const existing = 'top\n%% Begin Waypoint %%\nOLD\n%% End Waypoint %%\nbottom'
    const out = updateWaypointInContent(existing, 'NEW')
    expect(out).toContain('NEW')
    expect(out).not.toContain('OLD')
    expect((out ?? '').endsWith('bottom')).toBe(true)
    expect((out?.match(new RegExp(WAYPOINT_END, 'g')) ?? []).length).toBe(1)
  })

  it('returns null when there is no waypoint marker', () => {
    expect(updateWaypointInContent('just a note', 'LIST')).toBeNull()
  })
})

describe('generateWaypointList at root', () => {
  it('excludes the root index.md folder note', () => {
    const root: TFolder = {
      kind: 'folder',
      path: '',
      name: 'vault',
      children: [file('index.md'), file('Home.md')],
    }
    expect(generateWaypointList(root)).toBe('- [[Home|Home]]')
  })
})

describe('generateWaypointList with duplicate basenames', () => {
  it('emits distinct full-path targets for same-named notes', () => {
    const dup: TFolder = {
      kind: 'folder',
      path: 'Area',
      name: 'Area',
      children: [
        { kind: 'folder', path: 'Area/Sub', name: 'Sub', children: [file('Area/Sub/Plan.md')] },
        file('Area/Plan.md'),
      ],
    }
    const list = generateWaypointList(dup)
    expect(list).toContain('[[Area/Plan|Plan]]')
    expect(list).toContain('[[Area/Sub/Plan|Plan]]')
  })
})
