/// <reference types="bun" />
import { evaluate, parseDql, type DvPage } from '@opal/core/dataview'
import { parseDataviewPage } from '@opal/core/metadata'
import { afterAll, afterEach, beforeAll, expect, test, vi } from 'bun:test'
import type { TFile, Vault } from 'obsidian'
import { DataviewIndex } from '../src/dataviewIndex'
import { FakeVault } from './fakeVault'

// Plugin code schedules through `window`, which Bun does not define.
beforeAll(() => {
  vi.stubGlobal('window', globalThis)
})
afterAll(() => {
  vi.unstubAllGlobals()
})

const indexes: DataviewIndex[] = []

afterEach(() => {
  for (const index of indexes.splice(0)) index.stop()
  vi.useRealTimers()
})

function fixture() {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const snapshots: (readonly DvPage[])[] = []
  const index = new DataviewIndex(vault as unknown as Vault, (pages) => {
    snapshots.push(pages)
  })
  indexes.push(index)
  return { vault, index, snapshots }
}

test('publishes the initial snapshot once all Markdown has loaded, in natural path order', async () => {
  const { vault, index, snapshots } = fixture()
  vault.create('Note 10.md', '---\nrating: 10\n---\n')
  vault.create('note 2.MD', '---\nrating: 2\n---\n')
  vault.create('ignored.txt', '---\nrating: 1\n---\n')
  const slow = vault.holdRead('note 2.MD')

  index.start()
  index.start()
  expect(vault.reads).toEqual([])
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['Note 10.md', 'note 2.MD'])
  expect(snapshots).toEqual([])

  slow()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0].map((page) => [page.path, page.fields.rating])).toEqual([
    ['note 2.MD', 2],
    ['Note 10.md', 10],
  ])
})

test('publishes ordered partial snapshots during a scan without mutating earlier slices', async () => {
  const { vault, index, snapshots } = fixture()
  vault.create('Note 10.md', '')
  const tied = vault.create('note 02.md', '---\nrating: 1\n---')
  vault.create('Note 2.MD', '')
  vault.create('Alpha.md', '')
  const last = vault.holdRead('Alpha.md')
  let clock = 0
  const now = vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
  try {
    index.start()
    await vi.runAllTimersAsync()
    expect(snapshots.map((pages) => pages.map((page) => page.path))).toEqual([
      ['Note 10.md'],
      ['note 02.md', 'Note 10.md'],
      ['note 02.md', 'Note 2.MD', 'Note 10.md'],
    ])
    index.edited(tied as unknown as TFile, '---\nrating: 2\n---')
    last()
    await vi.runAllTimersAsync()
    expect(snapshots.map((pages) => pages.map((page) => page.path))).toEqual([
      ['Note 10.md'],
      ['note 02.md', 'Note 10.md'],
      ['note 02.md', 'Note 2.MD', 'Note 10.md'],
      ['Alpha.md', 'note 02.md', 'Note 2.MD', 'Note 10.md'],
    ])
    expect(snapshots[2][0].fields.rating).toBe(1)
    expect(snapshots[3][1].fields.rating).toBe(2)
  } finally {
    last()
    now.mockRestore()
  }
})

// Each mocked clock read costs 5 ms, so every 4 ms slice indexes exactly one note.
function oneNotePerSlice() {
  let clock = 0
  return vi.spyOn(performance, 'now').mockImplementation(() => (clock += 5))
}

// One fake-timer step runs two slices, so n steps index 2n notes.
async function scanNotes(steps: number) {
  for (let i = 0; i < steps; i++) await vi.advanceTimersToNextTimerAsync()
}

function createNotes(vault: FakeVault, count: number) {
  return Array.from({ length: count }, (_, i) =>
    vault.create(
      `Note ${String(i).padStart(3, '0')}.md`,
      `---\nrating: ${i}\n---\n- [ ] Task ${i}`,
    ),
  )
}

test.each([1, 10, 64])(
  'a cold scan of %i notes publishes geometrically spaced previews and a complete final snapshot',
  async (count) => {
    const { vault, index, snapshots } = fixture()
    createNotes(vault, count)
    const now = oneNotePerSlice()
    try {
      index.start()
      await vi.runAllTimersAsync()
    } finally {
      now.mockRestore()
    }
    const sizes = snapshots.map((pages) => pages.length)
    expect(sizes.at(-1)).toBe(count)
    expect(sizes).toEqual([...new Set(sizes)].sort((a, b) => a - b))
    // Every preview must grow by at least half again, so total consumer work stays
    // linear instead of rerunning queries and the planner after every slice.
    for (let i = 2; i < sizes.length - 1; i++) {
      expect(sizes[i]).toBeGreaterThanOrEqual(sizes[i - 1] * 1.5)
    }
    if (count === 64) expect(sizes.length).toBeLessThanOrEqual(12)
    expect(snapshots.at(-1)?.flatMap((page) => page.tasks.map((task) => task.text))).toEqual(
      Array.from({ length: count }, (_, i) => `Task ${i}`),
    )
    expect(vault.reads).toHaveLength(count)
  },
)

test('a live edit during a cold scan publishes at the next slice instead of waiting for the next preview', async () => {
  const { vault, index, snapshots } = fixture()
  const notes = createNotes(vault, 40)
  const now = oneNotePerSlice()
  try {
    index.start()
    await scanNotes(5)
    // Previews were published at 1, 2, 3, 5 and 8 notes, so 10 is below the next threshold.
    // Ten notes are indexed; eight more reads are already in flight ahead of the scan.
    expect(vault.reads).toHaveLength(18)
    expect(snapshots.map((pages) => pages.length)).toEqual([1, 2, 3, 5, 8])

    index.edited(notes[0] as unknown as TFile, '---\nrating: 100\n---\n- [ ] Edited')
    await vi.advanceTimersToNextTimerAsync()
    expect(snapshots).toHaveLength(6)
    expect(snapshots[5]).toHaveLength(10)
    expect(snapshots[5][0].tasks[0].text).toBe('Edited')
    expect(snapshots[4][0].tasks[0].text).toBe('Task 0')

    await vi.runAllTimersAsync()
    expect(snapshots.at(-1)).toHaveLength(40)
    expect(snapshots.at(-1)?.[0].tasks[0].text).toBe('Edited')
    expect(vault.reads).toHaveLength(40)
  } finally {
    now.mockRestore()
  }
})

test('a restarted cold scan previews from its first slice and never publishes the stopped scan', async () => {
  const { vault, index, snapshots } = fixture()
  createNotes(vault, 30)
  const now = oneNotePerSlice()
  try {
    index.start()
    await scanNotes(5)
    expect(snapshots.map((pages) => pages.length)).toEqual([1, 2, 3, 5, 8])
    index.stop()
    const stopped = snapshots.length

    index.start()
    await vi.advanceTimersToNextTimerAsync()
    expect(snapshots.length).toBeGreaterThan(stopped)
    expect(snapshots[stopped]).toHaveLength(1)

    await vi.runAllTimersAsync()
    expect(snapshots.at(-1)).toHaveLength(30)
    expect(snapshots.slice(0, stopped).map((pages) => pages.length)).toEqual([1, 2, 3, 5, 8])
  } finally {
    now.mockRestore()
  }
})

test('coalesces repeated edits in collator ties without changing the prior snapshot', async () => {
  const { vault, index, snapshots } = fixture()
  const first = vault.create('note 02.md', '---\nrating: 1\n---')
  const second = vault.create('Note 2.MD', '---\nrating: 2\n---')
  vault.create('Note 10.md', '---\nrating: 10\n---')
  index.start()
  await vi.runAllTimersAsync()
  const initial = snapshots.at(-1)!
  const published = snapshots.length

  const hold = vault.holdRead(second.path)
  index.edited(first as unknown as TFile, '---\nrating: 3\n---')
  vault.modify(second, '---\nrating: 4\n---')
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(published)

  index.edited(first as unknown as TFile, '---\nrating: 5\n---')
  hold()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(published + 1)
  const updated = snapshots.at(-1)!
  expect(updated.map((page) => [page.path, page.fields.rating])).toEqual([
    ['note 02.md', 5],
    ['Note 2.MD', 4],
    ['Note 10.md', 10],
  ])
  expect(updated[2]).toBe(initial[2])
  expect(initial.map((page) => page.fields.rating)).toEqual([1, 2, 10])
})

test('keeps vault insertion order on tied renames, same-path replacement and restart', async () => {
  const { vault, index, snapshots } = fixture()
  const first = vault.create('zz-old.md', '')
  vault.create('note 02.MD', '')
  index.start()
  await vi.runAllTimersAsync()
  const initial = snapshots.at(-1)!

  vault.rename(first, 'Note 2.md')
  vault.create('note 002.md', '')
  await vi.runAllTimersAsync()
  const renamed = snapshots.at(-1)!
  expect(renamed.map((page) => page.path)).toEqual(['Note 2.md', 'note 02.MD', 'note 002.md'])

  vault.delete(first)
  vault.create('Note 2.md', '---\nrating: 2\n---')
  await vi.runAllTimersAsync()
  const replaced = snapshots.at(-1)!
  expect(replaced.map((page) => page.path)).toEqual(['note 02.MD', 'note 002.md', 'Note 2.md'])
  expect(replaced[2].fields.rating).toBe(2)

  index.stop()
  index.start()
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)).toEqual(replaced)
  expect(renamed.map((page) => page.path)).toEqual(['Note 2.md', 'note 02.MD', 'note 002.md'])
  expect(initial.map((page) => page.path)).toEqual(['note 02.MD', 'zz-old.md'])
})

test('Dataview can join and leave the Tasks index without rescanning or dropping the live snapshot', async () => {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const file = vault.create('Note.md', '- [ ] Before')
  const index = new DataviewIndex(vault as unknown as Vault)
  indexes.push(index)
  const tasks: (readonly DvPage[])[] = []
  const queries: (readonly DvPage[])[] = []
  const stopTasks = index.subscribe((pages) => {
    tasks.push(pages)
  })
  await vi.runAllTimersAsync()
  const stopQueries = index.subscribe((pages) => {
    queries.push(pages)
  })
  expect(queries[0]).toBe(tasks[0])

  index.edited(file as unknown as TFile, '- [x] Unsaved')
  await vi.runAllTimersAsync()
  expect(queries.at(-1)).toBe(tasks.at(-1))
  expect(tasks.at(-1)?.[0].tasks[0]).toMatchObject({ text: 'Unsaved', checked: true })
  expect(vault.reads).toEqual(['Note.md'])

  stopQueries()
  const rename = 'Moved.md'
  vault.rename(file, rename)
  await vi.runAllTimersAsync()
  expect(tasks.at(-1)?.[0].tasks[0].path).toBe(rename)
  expect(queries.at(-1)?.[0].path).toBe('Note.md')
  stopTasks()
  vault.modify(file, '- [ ] Changed while disabled')
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['Note.md'])
  expect(tasks.at(-1)?.[0].tasks[0].text).toBe('Unsaved')

  const stopQueriesAlone = index.subscribe((pages) => {
    queries.push(pages)
  })
  expect(queries.at(-1)?.[0].path).toBe('Note.md')
  await vi.runAllTimersAsync()
  expect(queries.at(-1)?.[0].tasks[0].text).toBe('Changed while disabled')
  expect(vault.reads).toEqual(['Note.md', rename])
  stopQueriesAlone()
})

test('an unsaved editor update supersedes an in-flight vault read', async () => {
  vi.useFakeTimers()
  const vault = new FakeVault()
  const file = vault.create('Note.md', '- [ ] Old')
  const index = new DataviewIndex(vault as unknown as Vault)
  indexes.push(index)
  const snapshots: (readonly DvPage[])[] = []
  const held = vault.holdRead(file.path)
  const stop = index.subscribe((pages) => {
    snapshots.push(pages)
  })
  await vi.runAllTimersAsync()
  index.edited(file as unknown as TFile, '- [x] Current')
  held()
  await vi.runAllTimersAsync()
  expect(
    snapshots.flatMap((pages) => pages.flatMap((page) => page.tasks.map(({ text }) => text))),
  ).toEqual(['Current'])
  stop()
})

test('publishes an empty initial vault without notifications for irrelevant files', async () => {
  const { vault, index, snapshots } = fixture()
  index.start()
  await vi.runAllTimersAsync()
  expect(snapshots).toEqual([[]])

  const image = vault.create('asset.png', '')
  vault.rename(image, 'pic.png')
  vault.delete(image)
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual([])
  expect(snapshots).toEqual([[]])
})

test('batches edits, skips unchanged metadata, and does not reread neighboring notes', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('book.md', '---\nrating: 1\n---\n')
  const neighbor = vault.create('other.md', 'untouched')
  index.start()
  await vi.runAllTimersAsync()

  vault.modify(file, '---\nrating: 2\n---\n')
  vault.modify(file, '---\nrating: 3\nauthor: {names: [Ada, Grace]}\n---\n')
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(2)
  expect(snapshots[1][0].fields).toEqual({ rating: 3, author: { names: ['Ada', 'Grace'] } })
  expect(snapshots[1][1]).toBe(snapshots[0][1])
  expect(vault.reads).toEqual(['book.md', 'other.md', 'book.md'])

  vault.modify(file, '---\nauthor: {names: [Ada, Grace]}\nrating: 3\n---\nOther prose.')
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(2)
  vault.delete(file)
  vault.delete(neighbor)
  await vi.runAllTimersAsync()
  expect(snapshots.slice(2)).toEqual([[]])
  expect(vault.reads).toEqual(['book.md', 'other.md', 'book.md', 'book.md'])
})

test('remaps descendants and task paths on folder moves without rereading them', async () => {
  const { vault, index, snapshots } = fixture()
  vault.create('Moved-sibling/keep.md', 'untouched')
  index.start()
  await vi.runAllTimersAsync()
  const file = vault.createFolder('Old', 'Nested/Note.md', '- [ ] Follow up')
  await vi.runAllTimersAsync()
  const original = snapshots[1].find((page) => page.path === file.path)

  vault.renameFolder('Old', 'Moved')
  await vi.runAllTimersAsync()
  const moved = snapshots[2].find((page) => page.path === file.path)
  expect(moved).toMatchObject({
    path: 'Moved/Nested/Note.md',
    name: 'Note',
    folder: 'Moved/Nested',
    link: 'Moved/Nested/Note',
    tasks: [{ path: 'Moved/Nested/Note.md', text: 'Follow up' }],
  })
  expect(original?.path).toBe('Old/Nested/Note.md')
  expect(original?.tasks[0].path).toBe('Old/Nested/Note.md')

  vault.deleteFolder('Moved')
  await vi.runAllTimersAsync()
  expect(snapshots[3].map((page) => page.path)).toEqual(['Moved-sibling/keep.md'])
  expect(vault.reads).toEqual(['Moved-sibling/keep.md', 'Old/Nested/Note.md'])
})

test('indexes native file stats and updates changed list data without rereading other notes', async () => {
  const { vault, index, snapshots } = fixture()
  const file = Object.assign(vault.create('Book.md', '# Part\n- [!] Review [age:: 3] ^item'), {
    stat: { ctime: 10, mtime: 20, size: 33 },
  })
  vault.create('Other.md', 'untouched')
  index.start()
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)?.[0]).toMatchObject({
    ctime: 10,
    mtime: 20,
    size: 33,
    lists: [{ line: 1, section: 'Part', status: '!', inline: { age: ['3'] }, blockId: 'item' }],
  })
  file.stat.mtime = 30
  vault.modify(file, '# Part\n- [!] Review [age:: 4] ^item')
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)?.[0]).toMatchObject({
    ctime: 10,
    mtime: 30,
    lists: [{ inline: { age: ['4'] } }],
  })
  expect(snapshots[0][0].mtime).toBe(20)
  expect(vault.reads).toEqual(['Book.md', 'Other.md', 'Book.md'])
})

const listNotes: Record<string, string> = {
  'Books/Plain.md': [
    '---',
    'rating: 4',
    '---',
    '# Reading',
    '- Chapter one [kind:: prose] ^c1',
    '  continues with [pages:: 12] and [[Linked Note]]',
    '  - Nested #idea',
    '- [ ] Review [due:: 2026-02-03] 📅 2026-02-04 ^r1',
    '  - [x] Child ✅ 2026-02-05',
    '',
    '## Later',
    '1. Numbered [kind:: list]',
  ].join('\n'),
  'Books/Empty.md': '---\nrating: 1\n---\nNo lists here.',
  // Far more text than its single item is worth keeping, so the tree is built.
  'Books/Prose.md': `- Only bullet [kind:: lone]\n${'prose '.repeat(600)}`,
  'Tasks.md': '- [ ] One\n- [/] Two [reminder:: 2026-03-01]\n  - Plain child [x:: 1]',
}

const listQueries = [
  'TABLE length(file.lists) AS n, file.lists.text AS items, file.lists.kind AS kinds, kind FROM "Books" SORT file.path',
  'TABLE file.lists.position AS positions, file.lists.outlinks AS links, file.tasks.text AS tasks',
  'LIST WITHOUT ID file.name WHERE rating',
  'TASK WHERE due OR reminder OR completed',
  'TASK',
]

test('native list trees are built on demand, once, and match full parsing without rereading', async () => {
  const { vault, index, snapshots } = fixture()
  for (const [path, text] of Object.entries(listNotes)) vault.create(path, text)
  index.start()
  await vi.runAllTimersAsync()
  const pages = snapshots.at(-1)!
  const expected = Object.entries(listNotes)
    .map(([path, text]) => parseDataviewPage(path, text))
    .sort((a, b) => a.path.localeCompare(b.path))
  const reads = vault.reads.length

  expect(
    evaluate(parseDql('TABLE WITHOUT ID rating WHERE rating SORT rating'), pages),
  ).toMatchObject({ rows: [[1], [4]] })

  for (const query of listQueries) {
    const ast = parseDql(query)
    const result = evaluate(ast, pages)
    expect(result).toEqual(evaluate(ast, expected))
  }
  expect(evaluate(parseDql(listQueries[0]), pages)).toMatchObject({
    rows: [
      [expect.anything(), 0, [], [], null],
      [
        expect.anything(),
        5,
        [
          'Chapter one [kind:: prose]\ncontinues with [pages:: 12] and [[Linked Note]]',
          'Nested #idea',
          'Review [due:: 2026-02-03] 📅 2026-02-04',
          'Child ✅ 2026-02-05',
          'Numbered [kind:: list]',
        ],
        ['prose', null, null, null, 'list'],
        ['prose', 'list'],
      ],
      [expect.anything(), 1, [expect.stringMatching(/^Only bullet/)], ['lone'], 'lone'],
    ],
  })
  expect(evaluate(parseDql('TASK'), pages)).toMatchObject({
    tasks: expect.arrayContaining([expect.objectContaining({ task: expect.anything() })]),
  })
  expect(pages.map((page) => page.lists)).toEqual(expected.map((page) => page.lists))
  expect(pages.map((page) => ({ ...page }))).toEqual(expected)
  for (const page of pages) expect(page.lists).toBe(page.lists)
  expect(pages.find((page) => page.path === 'Books/Plain.md')?.lists?.[0]).toMatchObject({
    text: 'Chapter one [kind:: prose]\ncontinues with [pages:: 12] and [[Linked Note]]',
    blockId: 'c1',
    inline: { kind: ['prose'], pages: ['12'] },
    outlinks: [{ target: 'Linked Note' }],
  })
  expect(vault.reads).toHaveLength(reads)
})

test('a list-only edit replaces the page and leaves earlier snapshots with their own lists', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '# Part\n- one\n  - nested')
  vault.create('Other.md', '- other')
  index.start()
  await vi.runAllTimersAsync()
  const before = snapshots.at(-1)!

  // Nothing but the list differs: no field, tag, link, task or CSV source changes.
  vault.modify(file, '# Part\n- two\n  - nested')
  await vi.runAllTimersAsync()
  const after = snapshots.at(-1)!
  expect(snapshots).toHaveLength(2)
  expect(after[0]).not.toBe(before[0])
  expect(after[1]).toBe(before[1])
  expect(after[0].lists?.map((item) => item.text)).toEqual(['two', 'nested'])
  expect(before[0].lists?.map((item) => item.text)).toEqual(['one', 'nested'])

  vault.modify(file, '# Part\n- two\n  - nested')
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(2)
  expect(snapshots.at(-1)![0]).toBe(after[0])
})

test('unread lists survive a folder move and bookmark-style copies', async () => {
  const { vault, index, snapshots } = fixture()
  const text = '- [ ] Follow up [due:: 2026-01-02]\n- Plain [kind:: x]\n  - Child'
  vault.createFolder('Old', 'Note.md', text)
  index.start()
  await vi.runAllTimersAsync()
  const original = snapshots.at(-1)![0]

  vault.renameFolder('Old', 'Moved')
  await vi.runAllTimersAsync()
  const moved = snapshots.at(-1)![0]
  expect(moved.path).toBe('Moved/Note.md')
  expect(moved.lists).toEqual(parseDataviewPage('Moved/Note.md', text).lists)
  expect(original.lists).toEqual(moved.lists)
  expect(moved.tasks[0].path).toBe('Moved/Note.md')

  const starred = { ...moved, starred: true }
  const ast = parseDql('TABLE file.lists.text AS items, file.starred AS starred')
  const copy = evaluate(ast, [starred])
  expect(copy).toEqual(
    evaluate(ast, [{ ...parseDataviewPage('Moved/Note.md', text), starred: true }]),
  )
  expect(copy).toMatchObject({
    rows: [
      [expect.anything(), ['Follow up [due:: 2026-01-02]', 'Plain [kind:: x]', 'Child'], true],
    ],
  })
})

test('loads only the nearest requested CSV and replaces or discards its snapshot on changes', async () => {
  const { vault, index, snapshots } = fixture()
  vault.create('Notes/Source.md', '```dataview\nTABLE FROM csv("Data.CSV")\n```')
  const fallback = vault.create('Data.CSV', 'name,value\nfallback,3')
  const preferred = vault.create('Notes/Data.CSV', 'name,value\npreferred,1')
  vault.create('Never read.csv', 'unused,data')
  index.start()
  await vi.runAllTimersAsync()

  expect(snapshots.at(-1)?.filter((page) => page.csv)).toMatchObject([
    { path: 'Notes/Data.CSV', csv: [{ name: 'preferred', value: '1' }] },
  ])
  expect(vault.reads).toEqual(['Notes/Source.md', 'Notes/Data.CSV'])

  vault.modify(preferred, 'name,value\nchanged,2')
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)?.find((page) => page.csv)?.csv).toEqual([{ name: 'changed', value: '2' }])

  vault.delete(preferred)
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)?.find((page) => page.csv)).toMatchObject({
    path: 'Data.CSV',
    csv: [{ name: 'fallback', value: '3' }],
  })

  vault.rename(fallback, 'Moved.CSV')
  await vi.runAllTimersAsync()
  expect(snapshots.at(-1)?.map((page) => page.path)).toEqual(['Notes/Source.md'])
  expect(vault.reads).toEqual(['Notes/Source.md', 'Notes/Data.CSV', 'Notes/Data.CSV', 'Data.CSV'])
})

test('indexes notes moved across extensions without retaining stale pages', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('draft.txt', '---\nscore: 1\n---\n')
  index.start()
  await vi.runAllTimersAsync()

  vault.rename(file, 'draft.md')
  await vi.runAllTimersAsync()
  vault.rename(file, 'sub/renamed.md')
  await vi.runAllTimersAsync()
  vault.rename(file, 'shared.txt')
  await vi.runAllTimersAsync()

  expect(snapshots.map((pages) => pages.map((page) => page.link))).toEqual([
    [],
    ['draft'],
    ['sub/renamed'],
    [],
  ])
  expect(vault.reads).toEqual(['draft.md'])
})

test('does not publish the slow revision of a note renamed and edited during its read', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '---\nrevision: original\n---\n')
  index.start()
  await vi.runAllTimersAsync()

  const slow = vault.holdRead(file.path)
  vault.modify(file, '---\nrevision: stale\n---\n')
  await vi.runAllTimersAsync()
  const recent = vault.holdRead('Renamed.md')
  vault.rename(file, 'Renamed.md')
  vault.modify(file, '---\nrevision: latest\n---\n')
  slow()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(1)

  recent()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(2)
  expect(snapshots[1]).toHaveLength(1)
  expect(snapshots[1][0]).toMatchObject({ path: 'Renamed.md', fields: { revision: 'latest' } })
})

test('drops a pending read when its file is deleted and replaced at the same path', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '- [ ] Removed')
  const slow = vault.holdRead(file.path)
  index.start()
  await vi.runAllTimersAsync()

  vault.delete(file)
  vault.create('Note.md', '- [ ] Replacement')
  slow()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0]).toHaveLength(1)
  expect(snapshots[0][0].tasks.map((task) => task.text)).toEqual(['Replacement'])
  expect(vault.reads).toEqual(['Note.md', 'Note.md'])
})

test('cancels scheduled work and ignores stopped reads while a restarted scan is pending', async () => {
  const { vault, index, snapshots } = fixture()
  const file = vault.create('Note.md', '---\nversion: old\n---\n')
  index.start()
  index.stop()
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual([])

  const old = vault.holdRead(file.path)
  index.start()
  await vi.runAllTimersAsync()
  index.stop()
  index.stop()
  vault.modify(file, '---\nversion: new\n---\n')
  await vi.runAllTimersAsync()
  expect(vault.reads).toEqual(['Note.md'])
  expect(snapshots).toEqual([])

  const newest = vault.holdRead(file.path)
  index.start()
  await vi.runAllTimersAsync()
  old()
  await vi.runAllTimersAsync()
  expect(snapshots).toEqual([])

  newest()
  await vi.runAllTimersAsync()
  expect(snapshots).toHaveLength(1)
  expect(snapshots[0][0].fields.version).toBe('new')
  expect(vault.reads).toEqual(['Note.md', 'Note.md'])
})
