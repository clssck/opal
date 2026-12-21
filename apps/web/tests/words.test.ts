import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete'
import { markdown } from '@codemirror/lang-markdown'
import { EditorSelection, EditorState } from '@codemirror/state'
import {
  isWritingContext,
  noteWordCompletions,
  snippetCompletions,
  vaultWordCompletions,
} from '@opal/core/completion'
import { NgramModel } from '@opal/core/ngram'
import { describe, expect, it, vi } from 'vitest'

// The sources are pure CompletionContext -> CompletionResult functions, so they
// can be exercised without a DOM/EditorView. The completion is requested at the
// end of `doc` (i.e. right after the final token the user is typing).
function contextAtEnd(doc: string, explicit = false) {
  return new CompletionContext(EditorState.create({ doc }), doc.length, explicit)
}

function completeAtEnd(doc: string, explicit = false) {
  return noteWordCompletions(contextAtEnd(doc, explicit))
}

describe('noteWordCompletions', () => {
  it('suggests a distinctive word already present in the document', () => {
    const res = completeAtEnd('Polymorphism rocks\nPoly')
    expect(res).not.toBeNull()
    expect(res?.options.map((o) => o.label)).toContain('Polymorphism')
    // anchored at the start of the token being typed, so accepting replaces it
    expect(res?.from).toBe('Polymorphism rocks\n'.length)
  })

  it('excludes stopwords and the exact word being typed', () => {
    const labels = completeAtEnd('the theorem\ntheo')?.options.map((o) => o.label) ?? []
    expect(labels).toContain('theorem')
    expect(labels).not.toContain('the') // stopword
    expect(labels).not.toContain('theo') // the token under the cursor
  })

  it('deduplicates repeated words case-insensitively', () => {
    const labels = completeAtEnd('Apple apple APPLE\nApp')?.options.map((o) => o.label) ?? []
    expect(labels.filter((l) => l.toLowerCase() === 'apple')).toHaveLength(1)
  })

  it('keeps the first spelling of a repeated word, in document order', () => {
    const labels = completeAtEnd('Zebra zebra ZEBRA Quokka quokka\nque')?.options.map(
      (o) => o.label,
    )
    expect(labels).toEqual(['Zebra', 'Quokka'])
  })

  it('scans from the start after a call that stopped at the option cap', () => {
    const many = Array.from({ length: 1200 }, (_, i) => `word${i.toString(36)}x`).join(' ')
    expect(completeAtEnd(`${many}\nwor`)?.options).toHaveLength(1000)
    // The capped scan broke out mid-document; the next call must not resume there.
    expect(completeAtEnd('Alpha Bravo Charlie\nAl')?.options.map((o) => o.label)).toEqual([
      'Alpha',
      'Bravo',
      'Charlie',
    ])
  })

  it('returns null inside an unclosed wikilink (that popup owns it)', () => {
    expect(completeAtEnd('Polymorphism\n[[Poly')).toBeNull()
  })

  it('needs at least two typed chars unless completion is explicit', () => {
    expect(completeAtEnd('hello world\nh')).toBeNull()
    expect(completeAtEnd('hello world\nh', true)).not.toBeNull()
  })
})

describe('writing completion contexts', () => {
  const snippets = [{ trigger: 'rep', expansion: 'report' }]

  it.each([
    ['inline code', 'report `rep|`'],
    ['fenced code', 'report\n\n```ts\nconst rep|\n```'],
    ['fenced code with no prefix', 'report\n\n```\nrep |\n```'],
    ['indented code', 'report\n\n    rep|'],
    ['a wikilink with closers', 'report [[rep|]]'],
    ['a wikilink longer than the match window', `report [[${'a'.repeat(260)} rep|]]`],
  ])('suppresses all writing sources inside %s', async (_label, markedDoc) => {
    const pos = markedDoc.indexOf('|')
    const doc = markedDoc.replace('|', '')
    const state = EditorState.create({ doc, selection: { anchor: pos }, extensions: [markdown()] })
    const context = new CompletionContext(state, pos, true)
    const client = { complete: vi.fn(async () => ['report']) }
    expect(isWritingContext(context)).toBe(false)
    expect(noteWordCompletions(context)).toBeNull()
    expect(snippetCompletions(context, () => snippets)).toBeNull()
    expect(await vaultWordCompletions(context, client)).toBeNull()
    expect(client.complete).not.toHaveBeenCalled()
  })

  it('suppresses completion when any cursor has selected text', async () => {
    const doc = 'report\nrep'
    const state = EditorState.create({
      doc,
      selection: EditorSelection.create(
        [EditorSelection.range(0, 6), EditorSelection.cursor(doc.length)],
        1,
      ),
      extensions: [EditorState.allowMultipleSelections.of(true)],
    })
    const context = new CompletionContext(state, doc.length, true)
    const client = { complete: vi.fn(async () => ['report']) }
    expect(isWritingContext(context)).toBe(false)
    expect(noteWordCompletions(context)).toBeNull()
    expect(snippetCompletions(context, () => snippets)).toBeNull()
    expect(await vaultWordCompletions(context, client)).toBeNull()
    expect(client.complete).not.toHaveBeenCalled()
  })

  it('offers completions in prose after closed code and wikilinks', () => {
    const doc = 'report `code` [[link]] rep'
    const state = EditorState.create({ doc, extensions: [markdown()] })
    const context = new CompletionContext(state, doc.length, false)
    expect(isWritingContext(context)).toBe(true)
    expect(noteWordCompletions(context)?.options.map(({ label }) => label)).toContain('report')
    expect(snippetCompletions(context, () => snippets)?.options[0]?.detail).toContain('report')
  })
})

// Mirrors the native editor's prose() gate: frontmatter, math, hashtags and links.
describe('non-prose completion contexts', () => {
  const snippets = [{ trigger: 'rep', expansion: 'report' }]
  const at = (markedDoc: string) => {
    const pos = markedDoc.indexOf('|')
    const doc = markedDoc.replace('|', '')
    const state = EditorState.create({ doc, selection: { anchor: pos }, extensions: [markdown()] })
    return new CompletionContext(state, pos, true)
  }

  it.each([
    ['frontmatter', '---\ntags: rep|\n---\nbody'],
    ['frontmatter on its first line', '---|\ntitle: x\n---'],
    ['frontmatter closed with trailing blanks', '---\ntitle: rep|\n---  \nbody'],
    ['inline math', 'see $x + rep|$ here'],
    ['inline math after a closed pair', '$a$ and $b rep|$'],
    ['block math', '$$\nrep|\n$$'],
    ['block math opened on the cursor line', '$$ x + rep|\n$$'],
    ['block math inside a blockquote', '> $$\n> rep|\n> $$'],
    ['same-line block math', '$$ rep| $$'],
    ['a hashtag', 'note #rep|'],
    ['a hashtag at the line start', '#rep|'],
    ['a parenthesised hashtag', 'see (#rep|)'],
    ['the middle of a hashtag', 'note #rep| tail'],
    ['a nested hashtag', 'note #area/rep|'],
    ['a link destination', '[docs](https://example.com/rep|)'],
    ['an autolink', '<https://example.com/rep|>'],
  ])('suppresses all writing sources inside %s', async (_label, markedDoc) => {
    const context = at(markedDoc)
    const client = { complete: vi.fn(async () => ['report']) }
    expect(isWritingContext(context)).toBe(false)
    expect(noteWordCompletions(context)).toBeNull()
    expect(snippetCompletions(context, () => snippets)).toBeNull()
    expect(await vaultWordCompletions(context, client)).toBeNull()
    expect(client.complete).not.toHaveBeenCalled()
  })

  it.each([
    ['text after frontmatter', '---\ntags: x\n---\nrep|'],
    ['text after an unclosed leading rule', '---\nrep|'],
    ['text after closed inline math', '$x$ rep|'],
    ['text after a currency dollar', 'costs $5 rep|'],
    ['text after an escaped dollar pair', 'cost \\$a\\$ rep|'],
    ['text after closed block math', '$$\nx\n$$\nrep|'],
    ['text after an unclosed block opener', 'intro\n$$\nrep|'],
    ['text after block math in a fence', '```\n$$\n```\nrep|'],
    ['an empty inline pair', '$ $ rep|'],
    ['a heading', '# rep|'],
    ['a pound sign inside a word', 'a#rep|'],
    ['text after a numeric hash', 'issue #12 rep|'],
    ['text after a link', '[docs](https://example.com) rep|'],
    ['the link label', '[rep|](https://example.com)'],
  ])('offers completions in %s', (_label, markedDoc) => {
    const context = at(markedDoc)
    expect(isWritingContext(context)).toBe(true)
    expect(snippetCompletions(context, () => snippets)?.options[0]?.detail).toContain('report')
  })

  it('checks a large note without scanning the syntax tree for math or frontmatter', () => {
    const body = 'plain words without dollars\n'.repeat(60_000)
    const doc = `---\ntitle: x\n---\n${body}$$\nx\n$$\nrep`
    const state = EditorState.create({ doc, extensions: [markdown()] })
    const context = new CompletionContext(state, doc.length, true)
    const started = performance.now()
    expect(isWritingContext(context)).toBe(true)
    expect(isWritingContext(new CompletionContext(state, doc.indexOf('x\n$$'), true))).toBe(false)
    expect(performance.now() - started).toBeLessThan(250)
  })
})

function vaultModel(...notes: string[]) {
  const model = new NgramModel()
  for (const note of notes) model.add(note)
  return model
}

describe('NgramModel', () => {
  it('ranks words by what follows the previous words, then by frequency', () => {
    const model = vaultModel(
      'Project planning matters. Project planning again.',
      'The weekly project review is on Friday.',
      'Planning poker, planning poker, planning poker.',
      'Report report report.',
    )
    // Without context the most frequent "pl…" word wins.
    expect(model.complete([], 'pl', 3)[0]).toBe('planning')
    // After "weekly project" the trigram outranks the more frequent "report".
    expect(model.complete(['weekly', 'project'], 're', 3)).toEqual(['review', 'report'])
    expect(model.complete(['project'], 'p', 3)[0]).toBe('planning')
  })

  it('never links words across sentence punctuation', () => {
    const model = vaultModel('Alpha bravo. Charlie delta.')
    expect(model.complete(['bravo'], '', 5)).toEqual([])
    expect(model.complete(['charlie'], '', 5)).toEqual(['delta'])
  })

  it('forgets a removed note', () => {
    const first = 'Zebra crossing ahead.'
    const model = vaultModel(first, 'Zeppelin flight.')
    model.remove(first)
    expect(model.complete([], 'ze', 5)).toEqual(['Zeppelin'])
    expect(model.complete(['zebra'], '', 5)).toEqual([])
  })

  it('ignores frontmatter, code and math blocks', () => {
    const model = vaultModel(
      '---\ntags: [frontmatterword]\n---\nVisible prose.\n```js\nconst codeword = 1\n```\n$$\n\\mathword\n$$\nInline `inlinecodeword` here.',
    )
    expect(model.complete([], 'fr', 5)).toEqual([])
    expect(model.complete([], 'co', 5)).toEqual([])
    expect(model.complete([], 'inlinec', 5)).toEqual([])
    expect(model.complete([], 'vi', 5)).toEqual(['Visible'])
  })

  it('never suggests a spelling that disappeared with a removed note', () => {
    const model = vaultModel('Azalea', 'AZALEA')
    model.remove('AZALEA')
    expect(model.complete([], 'az', 5)).toEqual(['Azalea'])
    model.add('Azalea')
    model.add('AZALEA')
    model.add('AzaLea')
    model.remove('AzaLea')
    model.remove('Azalea')
    expect(model.complete([], 'az', 5)).toEqual(['AZALEA'])
    model.remove('AZALEA')
    expect(model.complete([], 'az', 5)).toEqual(['Azalea'])
    model.remove('Azalea')
    model.add('azalea')
    expect(model.complete([], 'az', 5)).toEqual(['azalea'])
  })

  it('keeps names capitalized and follows the typed casing', () => {
    const model = vaultModel('Obsidian is great. I use Obsidian daily. obsolete code.')
    expect(model.complete([], 'obs', 5)).toEqual(['Obsidian', 'obsolete'])
    expect(model.complete([], 'Obso', 5)).toEqual(['Obsolete'])
    expect(model.complete([], 'OBSO', 5)).toEqual(['OBSOLETE'])
  })
})

// CM orders same-quality matches by boost, so this is the order the user sees.
function ranked(res: CompletionResult | null): string[] {
  return [...(res?.options ?? [])]
    .sort((a, b) => (b.boost ?? 0) - (a.boost ?? 0))
    .map((o) => (typeof o.apply === 'string' ? o.apply : o.label))
}

describe('vaultWordCompletions', () => {
  const model = vaultModel(
    'Weekly project review today.',
    'Weekly project report and project release. Project release.',
    'Obsidian notes, Obsidian vaults.',
  )
  const client = {
    async complete(context: string[], prefix: string, limit: number) {
      return model.complete(context, prefix, limit)
    },
  }

  it('sends the words before the cursor as context and keeps the model order', async () => {
    const res = await vaultWordCompletions(contextAtEnd('Our weekly project re'), client)
    expect(res?.from).toBe('Our weekly project '.length)
    expect(ranked(res)).toEqual(['report', 'review', 'release'])
  })

  it('predicts the next word on explicit completion after a space', async () => {
    const res = await vaultWordCompletions(contextAtEnd('Our project ', true), client)
    expect(res?.from).toBe('Our project '.length)
    expect(ranked(res)[0]).toBe('release')
    expect(await vaultWordCompletions(contextAtEnd('Our project '), client)).toBeNull()
  })

  it('drops context across sentence punctuation', async () => {
    const res = await vaultWordCompletions(contextAtEnd('Weekly project. re'), client)
    expect(ranked(res)).toEqual(['release', 'report', 'review'])
  })

  it('matches what was typed but inserts the vault spelling', async () => {
    const res = await vaultWordCompletions(contextAtEnd('I use obs'), client)
    expect(res?.options[0]).toMatchObject({ label: 'obsidian', apply: 'Obsidian' })
  })

  it('keeps narrowing locally until the typed text is a finished word', async () => {
    const res = await vaultWordCompletions(contextAtEnd('Our weekly project re'), client)
    const validFor = res?.validFor
    if (typeof validFor !== 'function') throw new Error('expected a validFor function')
    const state = EditorState.create()
    expect(validFor('rep', 0, 3, state)).toBe(true)
    expect(validFor('report', 0, 6, state)).toBe(false)
    expect(validFor('re ', 0, 3, state)).toBe(false)
  })
})
