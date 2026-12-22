import { evaluate, parseDql } from '@opal/core/dataview'
import {
  inlineFieldRanges,
  localCsvPaths,
  parseCsvPage,
  parseDataviewPage,
  parseIndexedMetadata,
  parseLists,
  parseMetadata,
} from '@opal/core/metadata'
import { describe, expect, it } from 'bun:test'

function note(yaml: string, body: string): string {
  return `---\n${yaml}\n---\n${body}`
}

describe('parseDataviewPage', () => {
  it('distinguishes explicit multilingual tags from their implied parent tags', () => {
    const page = parseDataviewPage('本.MD', '- [ ] Read #本/読書 #本/新着 #123')
    expect(page.tasks[0].tags).toEqual(['本/読書', '本/新着'])
    expect(page.tasks[0].queryTags).toEqual(['本/読書', '本/新着', '123'])
    const query = parseDql(
      'TABLE WITHOUT ID file.ext, file.tags, file.etags FROM #本 WHERE contains(file.tags, "#本")',
    )
    expect(evaluate(query, [page])).toMatchObject({
      rows: [['MD', ['#本', '#本/読書', '#本/新着'], ['#本/読書', '#本/新着']]],
    })
    expect(
      evaluate(parseDql('LIST FROM #本/読書 WHERE econtains(file.etags, "#本")'), [page]),
    ).toEqual({
      kind: 'list',
      items: [],
    })
    expect(
      evaluate(parseDql('LIST WITHOUT ID file.name WHERE contains(file.etags, "#本")'), [page]),
    ).toEqual({ kind: 'list', items: ['本'] })
  })

  it('keeps adjacent tag boundaries without accepting malformed or embedded hashes', () => {
    const text = '#first(#second>#third #123 # ##bad #fourth#bad word#bad #last'
    const expected = ['first', 'second', 'third', 'fourth', 'last']
    expect(parseMetadata(text).tags).toEqual(expected)
    expect(parseLists(`- ${text}`)[0].tags).toEqual(expected)
  })

  it('recognizes Unicode whitespace, letters and marks but not embedded or numeric-only tags', () => {
    const text = '本#bad\u00a0#本/読書\t#cafe\u0301 #１２３ #𐐀2 #本/読書'
    expect(parseMetadata(text).tags).toEqual(['本/読書', 'cafe\u0301', '𐐀2'])
  })

  it('projects mixed-case paths, typed YAML, overriding inline fields, tags and tasks', () => {
    const yaml = [
      'Status: draft',
      'priority: 3',
      'active: true',
      'due: 2026-03-04',
      'details: {reviewers: [Kim, Pat], estimate: 1.5}',
      'tags: ["#team", work/deep, "#team"]',
    ].join('\n')
    const page = parseDataviewPage(
      'Library/Archive.v2/Current.Plan.Md',
      note(yaml, 'Status:: open\nText [Owner:: Kai] #team #review\n- [/] Start 📅 2026-03-04'),
    )

    expect(page).toMatchObject({
      path: 'Library/Archive.v2/Current.Plan.Md',
      name: 'Current.Plan',
      folder: 'Library/Archive.v2',
      link: 'Library/Archive.v2/Current.Plan',
      tags: ['team', 'work/deep', 'review'],
      fields: {
        status: 'open',
        owner: 'Kai',
        priority: 3,
        active: true,
        due: '2026-03-04',
        details: { reviewers: ['Kim', 'Pat'], estimate: 1.5 },
      },
    })
    expect(page.fields).not.toHaveProperty('Status')
    expect(page.tasks).toMatchObject([
      {
        line: 10,
        path: page.path,
        status: 'doing',
        checked: false,
        due: '2026-03-04',
        text: 'Start',
      },
    ])
  })

  it('ignores mismatched fence markers, shorter fences, and multi-backtick code', () => {
    const page = parseDataviewPage(
      'Example.md',
      [
        '````markdown',
        '```',
        '~~~',
        'Hidden:: bad #backtick',
        '- [ ] Code task',
        '```` still inside',
        '`````',
        '~~~~',
        '~~~',
        'Other:: bad #tilde',
        '- [x] More code',
        '~~~~',
        'Literal `` ` [Fake:: no] #code `` followed by [Real:: yes] #real',
        '- [ ] Real task',
      ].join('\r\n'),
    )
    expect(page.fields).toEqual({ real: 'yes' })
    expect(page.tags).toEqual(['real'])
    expect(page.tasks.map(({ line, text }) => [line, text])).toEqual([[13, 'Real task']])
  })

  it('preserves ordered fields, outgoing anchors, aliases and nested multiline list metadata', () => {
    const lines = [
      '---',
      'aliases: [Shelf, "Top Shelf"]',
      'see: "[[Front#^block|label]]"',
      '---',
      '# Library',
      'Owner:: first',
      'Text [Owner:: [[Target#Header|name]]] (owner:: `raw :: code`) [empty::]',
      '1. List [weight:: 3]',
      '   - [!] Pending 📅 2026-07-04 [due:: 2026-07-05] ^pending',
      '     continued [stage:: second] #work/deep',
      '     - [x] Child ✅ 2026-07-03',
      '',
      '## Appendix',
      '+ Other [local](./A%20note.md#Title) ![[Pic.png|Caption]]',
      '',
      '## Examples',
      '    - [x] Indented code',
      '    [Nope:: literal]',
    ]
    const content = lines.join('\r\n')
    const page = parseDataviewPage('Book.md', content)
    expect(page.frontmatter?.aliases).toEqual(['Shelf', 'Top Shelf'])
    expect(page.outlinks).toEqual(['Front#^block', 'Target#Header', './A note.md#Title', 'Pic.png'])
    expect(page.inline).toEqual({
      Owner: ['first', '[[Target#Header|name]]', '`raw :: code`'],
      empty: [''],
      weight: ['3'],
    })
    expect(page.lists?.slice(0, 3)).toMatchObject([
      {
        line: 7,
        symbol: '1.',
        section: 'Library',
        text: 'List [weight:: 3]',
        inline: { weight: ['3'] },
      },
      {
        line: 8,
        lineCount: 2,
        parent: 7,
        status: '!',
        raw: 'Pending 📅 2026-07-04 [due:: 2026-07-05] ^pending',
        blockId: 'pending',
        text: 'Pending 📅 2026-07-04 [due:: 2026-07-05]\ncontinued [stage:: second] #work/deep',
        tags: ['work/deep'],
        inline: { due: ['2026-07-04', '2026-07-05'], stage: ['second'] },
        position: {
          start: { line: 8, col: 3, offset: content.indexOf('- [!]') },
          end: { line: 9, col: lines[9].length, offset: content.indexOf('\r\n     - [x]') },
        },
      },
      { line: 10, parent: 8, status: 'x', inline: { completion: ['2026-07-03'] } },
    ])
    expect(page.lists?.[3]).toMatchObject({ line: 13, section: 'Appendix', symbol: '+' })
    expect(page.tasks).toMatchObject([
      {
        line: 8,
        marker: '!',
        heading: 'Library',
        blockLink: '^pending',
        due: '2026-07-05',
        isSubItem: true,
        raw: 'Pending 📅 2026-07-04 [due:: 2026-07-05] ^pending',
      },
      { line: 10, parent: 8, raw: 'Child ✅ 2026-07-03' },
    ])
  })

  it('does not turn code, comments or escaped wrappers into metadata', () => {
    const source = [
      '    [Ignored:: indented code]',
      '    - [x] Not a task',
      '',
      '> ~~~~md',
      '> ```dataview',
      '> TABLE FROM csv("sample.csv")',
      '> ```',
      '> ~~~~',
      '- ```md',
      '  [Ignored:: list code]',
      '  ```',
      '<!-- [Ignored:: comment] [[Comment]] -->',
      '`[Ignored:: code]` then \\[Ignored:: escaped]',
      '[keep:: yes]',
    ].join('\n')
    const metadata = parseMetadata(source, undefined, 'Demo.md')
    expect(metadata.inline).toEqual({ keep: ['yes'] })
    expect(metadata.csvSources).toEqual([])
    expect(metadata.outlinks).toEqual([])
    expect(metadata.tasks).toEqual([])
    expect(metadata.lists).toEqual([])
  })

  it('keeps hostile keys as own data properties, not prototypes', () => {
    const page = parseDataviewPage(
      'constructor/hasOwnProperty.MD',
      note(
        '__proto__: {injected: true}\nconstructor: value\nNested: {__proto__: {injected: true}}',
        '__proto__:: overridden\nHasOwnProperty:: data',
      ),
    )
    expect(page.name).toBe('hasOwnProperty')
    expect(page.folder).toBe('constructor')
    expect(Object.getPrototypeOf(page.fields)).toBe(Object.prototype)
    expect(Object.hasOwn(page.fields, '__proto__')).toBe(true)
    expect(page.fields['__proto__']).toBe('overridden')
    expect(page.fields['constructor']).toBe('value')
    expect(page.fields.hasownproperty).toBe('data')
    const nested = page.fields.Nested as Record<string, unknown>
    expect(Object.getPrototypeOf(nested)).toBe(Object.prototype)
    expect(nested.injected).toBeUndefined()
    expect(nested['__proto__']).toEqual({ injected: true })
  })

  it('matches JSON storage for nonfinite numbers and supports ordinary aliases', () => {
    const page = parseDataviewPage(
      'Values.md',
      note('base: &base [.inf, .nan, -.inf, 1, false]\ncopy: *base', 'Value:: body'),
    )
    expect(page.fields).toEqual({
      base: [null, null, null, 1, false],
      copy: [null, null, null, 1, false],
      value: 'body',
    })
  })

  it('falls back to the body for invalid, cyclic, overdeep, or alias-explosive YAML', () => {
    const bomb = ['a0: &a0 [leaf]']
    for (let i = 1; i < 17; i++) bomb.push(`a${i}: &a${i} [*a${i - 1}, *a${i - 1}]`)
    for (const yaml of [
      'broken: [unterminated',
      'seq: &a [*a]',
      `deep: ${'['.repeat(150)}0${']'.repeat(150)}`,
      bomb.join('\n'),
      '[not, a, mapping]',
    ]) {
      const page = parseDataviewPage('Fallback.md', note(yaml, 'Body:: kept #kept\n- [x] Done'))
      expect(page.fields).toEqual({ body: 'kept #kept' })
      expect(page.tags).toEqual(['kept'])
      expect(page.tasks.map((task) => task.text)).toEqual(['Done'])
    }
  })
})

describe('parseIndexedMetadata', () => {
  const text = [
    '---',
    'tags: [fm]',
    'rating: 3',
    '---',
    '# Part',
    '- plain [kind:: a] ^plain',
    '  continued [more:: b] [[Linked]]',
    '  - nested #tag [kind:: c]',
    '- [ ] Task [due:: 2026-01-02] 📅 2026-01-03 [[Task link]] #todo ^t1',
    '  - [x] Child ✅ 2026-01-04 [owner:: me]',
    '',
    '## Second',
    '1. Numbered [Key:: one]',
    '```dataview',
    'LIST FROM csv("Data.csv")',
    '```',
    '- `[skipped:: x]` and [[Last]]',
    '> - quoted [q:: 1]',
  ].join('\n')

  it('defers only the list tree and keeps every page-level result', () => {
    const { lists, ...page } = parseMetadata(text, undefined, 'Note.md')
    const indexed = parseIndexedMetadata(text, 'Note.md')
    expect(lists.length).toBeGreaterThan(5)
    expect(Object.hasOwn(indexed, 'lists')).toBe(false)
    expect(indexed).toEqual({ ...page, listSource: text })
    expect(page.inline).toMatchObject({ kind: ['a', 'c'], more: ['b'], Key: ['one'], q: ['1'] })
    expect(page.csvSources).toEqual(['Data.csv'])
    expect(parseLists(text)).toEqual(lists)
    expect(parseLists('---\nbroken: [\n---\n' + text)).toEqual(
      parseMetadata('---\nbroken: [\n---\n' + text).lists,
    )
  })

  it('builds the tree when the note is large next to its list, or has no list', () => {
    const large = `- one [k:: v]\n${'prose '.repeat(500)}`
    const eager = parseMetadata(large, undefined, 'Large.md')
    expect(parseIndexedMetadata(large, 'Large.md')).toEqual(eager)
    expect(parseIndexedMetadata('Just text', 'Plain.md')).toEqual(
      parseMetadata('Just text', undefined, 'Plain.md'),
    )
    // Looks like a list to a line count, but is code.
    const fenced = '```\n- not a list\n```'
    const indexed = parseIndexedMetadata(fenced, 'Fence.md')
    expect(indexed.lists).toEqual([])
    expect(indexed.listSource).toBeUndefined()
    const mixed = `- real\n\`\`\`\n${'- sample\n'.repeat(300)}\`\`\``
    expect(parseIndexedMetadata(mixed, 'Mixed.md')).toEqual(
      parseMetadata(mixed, undefined, 'Mixed.md'),
    )
  })
})

describe('metadata field display and CSV sources', () => {
  it('provides exclusive source ranges for both field wrappers outside code', () => {
    const line = '`[ignore:: x]` [Ref:: [[Page#Heading|text]]] (Secret:: a (b)) \\[escape:: no]'
    expect(
      inlineFieldRanges(line).map(({ from, to, ...field }) => ({
        text: line.slice(from, to),
        ...field,
      })),
    ).toEqual([
      {
        text: '[Ref:: [[Page#Heading|text]]]',
        key: 'Ref',
        value: '[[Page#Heading|text]]',
        hidden: false,
      },
      { text: '(Secret:: a (b))', key: 'Secret', value: 'a (b)', hidden: true },
    ])
  })

  it('collects DQL CSV references and normalizes only candidate paths within the vault', () => {
    const text = [
      '```dataviewjs',
      'const ignored = csv("Ignored.csv")',
      '```',
      '```dataview example',
      'LIST FROM csv("fake.csv")',
      '```',
      '> ```opal-dataview',
      '> TABLE "csv(\\"Literal.csv\\")"',
      `> FROM csv("../Shared.CSV") OR csv('Local.csv') // ignore csv("hidden.csv")`,
      '> ```',
    ].join('\n')
    expect(parseMetadata(text).csvSources).toEqual(['../Shared.CSV', 'Local.csv'])
    expect(localCsvPaths('../Shared.CSV', 'Notes/Example.md')).toEqual(['Shared.CSV'])
    expect(localCsvPaths('Local.csv', 'Notes/Example.md')).toEqual(['Notes/Local.csv', 'Local.csv'])
    expect(localCsvPaths('/Local.csv', 'Notes/Example.md')).toEqual(['Local.csv'])
    for (const path of [
      '../../Outside.csv',
      '//remote/data.csv',
      'https://remote/data.csv',
      ' https://remote/data.csv',
      '/C:/Data/List.csv',
      '../file:/Data/List.csv',
      'file:///Local.csv',
      '..\\Outside.csv',
      'local.md',
    ]) {
      expect(localCsvPaths(path, 'Notes/Example.md')).toEqual([])
    }
  })

  it('parses quoted CSV, BOM, newlines and duplicate or unsafe column names as data', () => {
    const page = parseCsvPage(
      'Data/Records.CSV',
      '\ufeffname,name,__proto__,amount\r\n# comment\r\n"one, two","line 1\r\nline 2",kept,007\r\n\r\n',
    )
    expect(page).toMatchObject({ name: 'Records', folder: 'Data', tasks: [], tags: [], fields: {} })
    const [row] = page.csv ?? []
    expect(Object.keys(row)).toEqual(['name', 'name_1', '__proto__', 'amount'])
    expect(row.name).toBe('one, two')
    expect(row.name_1).toBe('line 1\r\nline 2')
    expect(row.__proto__).toBe('kept')
    expect(row.amount).toBe('007')
    expect(parseCsvPage('Empty.csv', '').csv).toEqual([])
  })
})
