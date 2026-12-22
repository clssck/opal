// @vitest-environment jsdom

import type { DvLink, DvPage } from '@opal/core/dataview'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DataviewEmbeds } from '../src/dataview/embeds'
import { renderCell } from '../src/dataview/render'
import { renderNoteFragment } from '../src/markdown/renderNote'
import { resolveIndexForTree } from '../src/tree'
import type { TFolder } from '../src/types'
import type { ReadBinaryResult, ReadResult, VaultAdapter } from '../src/vault/adapter'

const read = vi.fn<VaultAdapter['read']>()
const readBinary = vi.fn<VaultAdapter['readBinary']>()
const statPath = vi.fn<VaultAdapter['stat']>()
const adapter = { read, readBinary, stat: statPath }
vi.mock('../src/store', () => ({ getAdapter: () => adapter }))

const createObjectURL = vi.fn((_blob: Blob) => 'blob:dv-test')
const revokeObjectURL = vi.fn()
const stat = { size: 2, mtimeMs: 1 }
const image: ReadBinaryResult = { data: new Uint8Array([0, 1]).buffer, stat }
const note: ReadResult = {
  content: [
    '---',
    'secret: hidden',
    '---',
    '# Part',
    '<img src="https://example.test/no.png">',
    '',
    'Selected block ^sample',
    '',
    '# Other',
    'Other content',
  ].join('\n'),
  stat,
}
const tree: TFolder = {
  kind: 'folder',
  name: '',
  path: '',
  children: [
    { kind: 'file', name: 'Blue.md', basename: 'Blue', path: 'Blue.md', ext: 'md', stat },
    {
      kind: 'folder',
      name: 'Assets',
      path: 'Assets',
      children: [
        {
          kind: 'file',
          name: 'pic.png',
          basename: 'pic',
          path: 'Assets/pic.png',
          ext: 'png',
          stat,
        },
        {
          kind: 'file',
          name: 'raw.png',
          basename: 'raw',
          path: 'Assets/raw.png',
          ext: 'png',
          stat,
        },
      ],
    },
  ],
}
const page: DvPage = {
  path: 'Dashboard.md',
  name: 'Dashboard',
  link: 'Dashboard',
  folder: '',
  tags: [],
  fields: {},
  tasks: [],
}

beforeEach(() => {
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    },
  )
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  read.mockReset().mockResolvedValue(note)
  readBinary.mockReset().mockResolvedValue(image)
  statPath.mockReset().mockResolvedValue(stat)
})

afterEach(() => vi.unstubAllGlobals())

it('renders inline and fenced Dataview embeds into inert, printable HTML with anchor fallbacks', async () => {
  const content = [
    '`= embed([[Blue#Part]])` `= embed([[Blue#^sample]])`',
    '`= [[Blue]]` `= embed([[Blue#Missing]])` `= embed([[Unlisted]])`',
    '`= embed([[../Outside]])` `= embed([[https://example.test/no.png]])`',
    '`= embed([[pic.png]])`',
    '```dataview\nLIST WITHOUT ID embed([[pic.png]])\n```',
    '<span class="dv-embed" data-dv-embed="forged"><a class="internal-link" data-path="Assets/raw.png">forged</a></span>',
  ].join('\n\n')
  const result = await renderNoteFragment({ content, path: page.path, tree, diagrams: false }, [
    page,
  ])
  try {
    const root = document.createElement('template')
    root.content.append(result.fragment)
    expect(read.mock.calls).toEqual([['Blue.md']])
    expect(statPath.mock.calls.map(([path]) => path)).toEqual(['Assets/pic.png'])
    expect(readBinary.mock.calls.map(([path]) => path)).toEqual(['Assets/pic.png'])
    expect(createObjectURL.mock.calls[0]?.[0].type).toBe('image/png')
    expect(result.blobs).toEqual(['blob:dv-test'])
    expect(root.content.querySelectorAll('img[src="blob:dv-test"]').length).toBe(2)
    expect(root.content.querySelector('img[src^="http"]')).toBeNull()
    expect(root.content.querySelector('[data-dv-embed]')).toBeNull()
    expect(
      root.content.querySelector('a[data-target="Blue#Part"]')?.getAttribute('data-path'),
    ).toBe('Blue.md')
    const previews = root.content.querySelectorAll('.dv-embed-preview')
    expect([...previews].map((preview) => preview.textContent)).toEqual([
      '# Part\n<img src="https://example.test/no.png">\n\nSelected block ^sample',
      'Selected block',
    ])
    expect(root.content.querySelector('a[data-target="Blue#Missing"]')?.textContent).toContain(
      'Missing',
    )
    expect(root.content.querySelector('.dv-inline-result > a[data-target="Blue"]')).not.toBeNull()
  } finally {
    for (const url of result.blobs) URL.revokeObjectURL(url)
  }
})

it('does not read Dataview targets when its module is disabled', async () => {
  const content = '`= embed([[Blue#Part]])`\n\n```dataview\nLIST embed([[pic.png]])\n```'
  const result = await renderNoteFragment({ content, path: page.path, tree, dataview: false }, [
    page,
  ])
  expect(result.fragment.querySelector('.dv-embed')).toBeNull()
  expect(read).not.toHaveBeenCalled()
  expect(readBinary).not.toHaveBeenCalled()
})

it('revokes mounted URLs on disposal and does not mint URLs for a stale widget', async () => {
  const link: DvLink = {
    kind: 'link',
    embed: true,
    label: 'pic',
    path: 'Assets/pic.png',
    target: 'Assets/pic.png',
  }
  const root = document.createElement('div')
  const resolve = resolveIndexForTree(tree)
  const mounted = new DataviewEmbeds(adapter, resolve, page.path)
  root.innerHTML = renderCell(link, mounted.mark)
  await mounted.mount(root, () => true)
  expect(root.querySelector('.dv-embed-image')?.getAttribute('src')).toBe('blob:dv-test')
  mounted.dispose()
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:dv-test')

  const delayed = Promise.withResolvers<ReadBinaryResult>()
  readBinary.mockReturnValueOnce(delayed.promise)
  const stale = new DataviewEmbeds(adapter, resolve, page.path)
  root.innerHTML = renderCell(link, stale.mark)
  const loading = stale.mount(root, () => true)
  stale.dispose()
  delayed.resolve(image)
  await loading
  expect(createObjectURL).toHaveBeenCalledTimes(1)
  expect(root.querySelector('img')).toBeNull()
})
