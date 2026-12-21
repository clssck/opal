// @vitest-environment happy-dom

import {
  acceptCompletion,
  autocompletion,
  currentCompletions,
  selectedCompletion,
  startCompletion,
} from '@codemirror/autocomplete'
import { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { snippetCompletions, snippetOptions, vaultWordCompletions } from '@opal/core/completion'
import {
  DEFAULT_SNIPPETS_TEMPLATE,
  parseSnippets,
  parseSnippetsStrict,
  snippetsProblem,
  validSnippetPath,
} from '@opal/core/snippets'
import { describe, expect, it, vi } from 'vitest'

describe('parseSnippets', () => {
  it('parses a basic single mapping', () => {
    expect(parseSnippets('btw: by the way')).toEqual([{ trigger: 'btw', expansion: 'by the way' }])
  })

  it('ignores comments and blank lines', () => {
    expect(parseSnippets('# ignore me\n\nbtw: by the way\n# also ignored')).toEqual([
      { trigger: 'btw', expansion: 'by the way' },
    ])
  })

  it('trims trailing whitespace on values', () => {
    expect(parseSnippets('btw: by the way  ')).toEqual([
      { trigger: 'btw', expansion: 'by the way' },
    ])
  })

  it('keeps quoted values containing colons', () => {
    expect(parseSnippets('ex: "9:30 sharp"')).toEqual([{ trigger: 'ex', expansion: '9:30 sharp' }])
  })

  it('keeps quoted values containing a hash', () => {
    expect(parseSnippets('tag: "#todo"')).toEqual([{ trigger: 'tag', expansion: '#todo' }])
  })

  it('keeps unquoted urls', () => {
    expect(parseSnippets('gh: https://github.com')).toEqual([
      { trigger: 'gh', expansion: 'https://github.com' },
    ])
  })

  it('coerces non-string scalar values', () => {
    expect(parseSnippets('n: 5\nb: true')).toEqual([
      { trigger: 'n', expansion: '5' },
      { trigger: 'b', expansion: 'true' },
    ])
  })

  it('rejects non-word triggers', () => {
    expect(parseSnippets('"w/": with\n"a b": c\nok: good')).toEqual([
      { trigger: 'ok', expansion: 'good' },
    ])
  })

  it('rejects mapping values', () => {
    expect(parseSnippets('parent:\n  child: value\nok: good')).toEqual([
      { trigger: 'ok', expansion: 'good' },
    ])
  })

  it('returns an empty list for malformed yaml', () => {
    expect(parseSnippets('a: "unterminated')).toEqual([])
  })

  it('keeps the last duplicate and skips invalid expansions in existing files', () => {
    expect(parseSnippets('dup: first\nblank: "  "\narray: [ignored]\nunset:\ndup: last')).toEqual([
      { trigger: 'dup', expansion: 'last' },
    ])
  })
})

describe('parseSnippetsStrict', () => {
  it('accepts empty, comments-only, and empty mapping input', () => {
    expect(parseSnippetsStrict('')).toEqual([])
    expect(parseSnippetsStrict('# no snippets\n  # still empty\n')).toEqual([])
    expect(parseSnippetsStrict('{}')).toEqual([])
  })

  it('accepts the default template and coerces scalar values', () => {
    expect(parseSnippetsStrict(DEFAULT_SNIPPETS_TEMPLATE)).toContainEqual({
      trigger: 'btw',
      expansion: 'by the way',
    })
    expect(parseSnippetsStrict('" n ": 0\nb: false')).toEqual([
      { trigger: 'n', expansion: '0' },
      { trigger: 'b', expansion: 'false' },
    ])
  })

  it.each([
    'valid: text\nbroken: "unterminated',
    '[not, a, map]',
    'not a map',
    'null',
    'valid: first\n---\nother: second',
    'valid: good\n"a b": bad',
    'valid: good\nnested: {child: bad}',
    'valid: good\narray: [bad]',
    'valid: good\nempty: "  "',
    'valid: good\nunset:',
    'dup: first\ndup: second',
    'dup: first\n" dup ": second',
  ])('rejects invalid input %j instead of silently dropping entries', (input) => {
    expect(() => parseSnippetsStrict(input)).toThrow()
  })
})

describe('validSnippetPath', () => {
  it.each(['', 'snippets.yaml', 'Writing/snippets.YML', 'a b/my snippets.yaml', 'x.y.yaml'])(
    'accepts %j',
    (path) => expect(validSnippetPath(path)).toBe(true),
  )

  it.each([
    'snippets',
    'snippets.txt',
    'snippets.yaml.bak',
    '.yaml/x.yaml',
    '.hidden.yaml',
    'dir/.hidden/x.yaml',
    '/abs.yaml',
    'a//b.yaml',
    'dir/',
    '../x.yaml',
    'a/../x.yaml',
    'C:\\x.yaml',
    'c:x.yaml',
    'a\\b.yaml',
    'a/ b.yaml',
    'a /b.yaml',
    ' x.yaml',
    'x.yaml ',
    'x\n.yaml',
    'x.opalcanvas',
  ])('rejects %j', (path) => expect(validSnippetPath(path)).toBe(false))
})

describe('snippetsProblem', () => {
  it('is null for files the editor accepts', () => {
    expect(snippetsProblem('')).toBeNull()
    expect(snippetsProblem(DEFAULT_SNIPPETS_TEMPLATE)).toBeNull()
  })

  it.each([
    ['a: "unterminated', 'end of the stream'],
    ['dup: 1\ndup: 2', 'duplicated mapping key'],
    ['"a b": c', 'Invalid trigger "a b"'],
    ['k:', 'non-empty scalar'],
    ['- x', 'mapping'],
  ])('names the first problem in %j', (text, expected) => {
    const problem = snippetsProblem(text)
    expect(problem).toContain(expected)
    expect(problem).not.toContain('\n')
    expect(problem).not.toMatch(/\.$/)
  })
})

describe('snippetOptions', () => {
  it('maps snippets to text completion options', () => {
    expect(snippetOptions([{ trigger: 'btw', expansion: 'by the way' }])).toEqual([
      { label: 'btw', detail: '→ by the way', type: 'text', apply: 'by the way' },
    ])
  })

  it('preserves literal dollars in plain string apply values', () => {
    expect(snippetOptions([{ trigger: 'price', expansion: '$5' }])).toEqual([
      { label: 'price', detail: '→ $5', type: 'text', apply: '$5' },
    ])
  })
})

describe('snippetCompletions', () => {
  it('does not insert an expansion removed while the popup was open', async () => {
    const snippets = [{ trigger: 't2', expansion: 'old expansion' }]
    const view = new EditorView({
      parent: document.body,
      doc: 't2',
      selection: { anchor: 2 },
      extensions: [
        autocompletion({
          override: [(context) => snippetCompletions(context, () => snippets)],
          interactionDelay: 0,
        }),
      ],
    })
    try {
      startCompletion(view)
      await vi.waitFor(() => expect(selectedCompletion(view.state)?.label).toBe('t2'))
      snippets.pop()
      acceptCompletion(view)
      expect(view.state.doc.toString()).toBe('t2')
      expect(currentCompletions(view.state)).toEqual([])
    } finally {
      view.destroy()
    }
  })

  it('selects an exact snippet when reusing vault results for a growing trigger', async () => {
    const snippets = [{ trigger: 'req', expansion: 'request for review' }]
    const client = { complete: async () => ['REQUEST', 'REQUIREMENT'] }
    const parent = document.createElement('div')
    document.body.append(parent)
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: 'RE',
        selection: { anchor: 2 },
        extensions: [
          autocompletion({
            override: [
              (context) => snippetCompletions(context, () => snippets),
              (context) => vaultWordCompletions(context, client),
            ],
            interactionDelay: 0,
          }),
        ],
      }),
    })
    try {
      startCompletion(view)
      await vi.waitFor(() => {
        expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
          'REQUEST',
          'REQUIREMENT',
          'req',
        ])
        expect(selectedCompletion(view.state)?.label).toBe('REQUEST')
      })

      view.dispatch(view.state.replaceSelection('Q'), { userEvent: 'input.type' })
      expect(currentCompletions(view.state).map(({ label }) => label)).toEqual([
        'REQ',
        'REQUEST',
        'REQUIREMENT',
      ])
      expect(acceptCompletion(view)).toBe(true)
      expect(view.state.doc.toString()).toBe('request for review')
    } finally {
      view.destroy()
      parent.remove()
    }
  })
})
