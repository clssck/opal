import {
  generateWaypointList,
  getWaypointFlag,
  hasWaypoint,
  setWaypointFlag,
  updateWaypointInContent,
  WAYPOINT_END,
  type WaypointFolder,
} from '@opal/core/waypoint'
import { describe, expect, it } from 'bun:test'
import MarkdownIt from 'markdown-it'

function file(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return {
    kind: 'file' as const,
    path,
    basename: name.replace(/\.md$/, ''),
    ext: 'md',
  }
}

const tree: WaypointFolder = {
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

  it('leaves examples in YAML, code, HTML and prose untouched', () => {
    const examples = [
      '---\nexample: |\n  %% Waypoint %%\n  %% Begin Waypoint %%\n  %% End Waypoint %%\n...\n',
      '````markdown\n```\n%% Waypoint %%\n%% Begin Waypoint %%\n%% End Waypoint %%\n```\n````',
      '~~~text\n%% Waypoint %%\n~~~',
      '    %% Waypoint %%\n\t%% Begin Waypoint %%\n    %% End Waypoint %%',
      'Write `%% Waypoint %%` on its own line.',
      'This is a `multiline example\n%% Waypoint %%\ninside code` in prose.',
      'A sentence mentions %% Begin Waypoint %% or %% End Waypoint %% as examples.',
      '> %% Waypoint %%',
      '<!--\n%% Waypoint %%\n-->',
      'An inline comment <!--\n%% Waypoint %%\n--> is also an example.',
      '<pre>\n%% Waypoint %%\n</pre>',
      'An inline code sample <code>\n%% Waypoint %%\n</code> can span lines.',
      '%%\nAn Obsidian comment\n\n%% Waypoint %%\n\n%%',
    ].join('\n\n')

    expect(hasWaypoint(examples)).toBe(false)
    expect(updateWaypointInContent(examples, 'LIST')).toBeNull()

    const real = '\n\n%% Waypoint %%\n\nUnrelated text'
    expect(hasWaypoint(examples + real)).toBe(true)
    expect(updateWaypointInContent(examples + real, 'LIST')).toBe(
      `${examples}\n\n%% Begin Waypoint %%\nLIST\n%% End Waypoint %%\n\nUnrelated text`,
    )
  })

  it('cannot take an end marker from an example outside a generated block', () => {
    const note = '%% Begin Waypoint %%\nold list\n\n```\n%% End Waypoint %%\n```\n\nKeep this'
    expect(hasWaypoint(note)).toBe(false)
    expect(updateWaypointInContent(note, 'LIST')).toBeNull()
  })

  it('does not replace malformed or nested marker sequences', () => {
    const malformed = [
      '%% Begin Waypoint %%\nOld\nKeep this\n',
      '%% End Waypoint %%\nKeep this\n%% Waypoint %%',
      '%% Begin Waypoint %%\nOld\n%% Begin Waypoint %%\nKeep this\n%% End Waypoint %%\n%% End Waypoint %%',
      '%% Begin Waypoint %%\n%% Waypoint %%\nKeep this\n%% End Waypoint %%',
      '%% Begin Waypoint %%\nOld\n%% End Waypoint %% example\nKeep this',
    ]
    for (const note of malformed) {
      expect(hasWaypoint(note)).toBe(false)
      expect(updateWaypointInContent(note, 'LIST')).toBeNull()
    }
  })

  it('preserves CRLF, surrounding whitespace and the BOM on repeated refreshes', () => {
    const note = '\uFEFF  %% WAYPOINT %%  \r\nKeep this\r\n'
    const list = '- One\n\t- Two\r\n- Three'
    const expected =
      '\uFEFF  %% Begin Waypoint %%\r\n- One\r\n\t- Two\r\n- Three\r\n%% End Waypoint %%  \r\nKeep this\r\n'

    expect(updateWaypointInContent(note, list)).toBe(expected)
    expect(hasWaypoint(expected)).toBe(true)
    expect(updateWaypointInContent(expected, list)).toBe(expected)
  })

  it('accepts a literal, case-insensitive custom flag on its own line', () => {
    const previous = getWaypointFlag()
    try {
      setWaypointFlag('<!-- Waypoint [custom] -->')
      expect(updateWaypointInContent('<!-- waypoint [CUSTOM] -->', 'LIST')).toBe(
        '%% Begin Waypoint %%\nLIST\n%% End Waypoint %%',
      )
      expect(hasWaypoint('Type <!-- waypoint [custom] --> in your note.')).toBe(false)
    } finally {
      setWaypointFlag(previous)
    }
  })
})

describe('generateWaypointList at root', () => {
  it('excludes the root index.md folder note', () => {
    const root: WaypointFolder = {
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
    const dup: WaypointFolder = {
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

describe('folder waypoint links', () => {
  it('selects the named home before index in either order and links index as the fallback', () => {
    const index = file('Area/Sub/index.md')
    const named = file('Area/Sub/Sub.md')
    const child = file('Area/Sub/Plan.md')
    const render = (children: WaypointFolder['children'], ownWaypoint = false) =>
      generateWaypointList(
        { ...tree, children: [{ kind: 'folder', path: 'Area/Sub', name: 'Sub', children }] },
        ownWaypoint ? new Set(['Area/Sub']) : undefined,
      )

    const expected = '- **[[Area/Sub/Sub|Sub]]**\n\t- [[Area/Sub/Plan|Plan]]'
    expect(render([index, named, child])).toBe(expected)
    expect(render([named, index, child])).toBe(expected)
    expect(render([index, child])).toBe('- **[[Area/Sub/index|Sub]]**\n\t- [[Area/Sub/Plan|Plan]]')
    expect(render([index, named, child], true)).toBe('- **[[Area/Sub/Sub|Sub]]**')
  })

  it('keeps empty folders visible and uses the empty message when there are no entries', () => {
    const root: WaypointFolder = {
      kind: 'folder',
      path: '',
      name: 'vault',
      children: [file('index.md')],
    }
    const empty: WaypointFolder = {
      kind: 'folder',
      path: 'Empty **[folder]**',
      name: 'Empty **[folder]**',
      children: [],
    }
    expect(generateWaypointList(root)).toBe('_(empty)_')
    expect(generateWaypointList({ ...root, children: [...root.children, empty] })).toBe(
      '- **Empty \\*\\*\\[folder\\]\\*\\***',
    )
  })

  it('renders standard links with literal labels and exact one-decode destinations', () => {
    const folderName = 'R&D [β] | #plan ^ 100% (draft)'
    const folder = `Area/${folderName}`
    const home = `${folder}/${folderName}.md`
    const note = 'Area/Note ]]\\ #^ %2F (draft).md'
    const output = generateWaypointList({
      ...tree,
      children: [
        { kind: 'folder', name: folderName, path: folder, children: [file(home)] },
        file(note),
      ],
    })
    const spans = new MarkdownIt().parse(output, {}).flatMap((token) => token.children ?? [])
    const links = spans.filter((token) => token.type === 'link_open')
    expect(links.map((token) => decodeURIComponent(String(token.attrGet('href') ?? '')))).toEqual([
      home,
      note,
    ])
    expect(links.map((token) => token.attrGet('href'))).toEqual([
      'Area/R%26D%20%5B%CE%B2%5D%20%7C%20%23plan%20%5E%20100%25%20%28draft%29/R%26D%20%5B%CE%B2%5D%20%7C%20%23plan%20%5E%20100%25%20%28draft%29.md',
      'Area/Note%20%5D%5D%5C%20%23%5E%20%252F%20%28draft%29.md',
    ])
    const labels = spans.filter((token) => token.type === 'text' && token.content)
    expect(labels.map((token) => token.content)).toEqual([folderName, 'Note ]]\\ #^ %2F (draft)'])
  })
})
