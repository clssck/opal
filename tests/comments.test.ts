import { EditorSelection, EditorState } from '@codemirror/state'
import { describe, expect, it } from 'vitest'
import { type CommentLine, revealedCommentLines } from '../src/editor/livePreviewComments'
import { stripComments } from '../src/markdown/obsidian'

function revealComments(
  doc: string,
  comments: CommentLine[],
  anchor: number,
  head = anchor,
): boolean[] {
  const state = EditorState.create({
    doc,
    selection: EditorSelection.range(anchor, head),
  })
  return revealedCommentLines(state, comments)
}

describe('stripComments', () => {
  it('strips a single-line %% comment %% span', () => {
    expect(stripComments('a %% hi %% b')).toBe('a  b')
  })

  it('hides a multi-line block delimited by bare %% lines (no leak)', () => {
    expect(stripComments('%%\nsecret\n%%')).toBe('\n\n')
  })

  it('hides Waypoint markers but keeps the generated list between them', () => {
    const out = stripComments('%% Begin Waypoint %%\n- [[A]]\n%% End Waypoint %%')
    expect(out).not.toContain('Waypoint')
    expect(out).toContain('- [[A]]')
  })

  it('preserves line count so data-line stamps stay aligned', () => {
    expect(stripComments('# H\n%% c %%\ntext').split('\n')).toHaveLength(3)
  })

  it('leaves %% inside inline code untouched', () => {
    expect(stripComments('use `%% raw %%` here')).toBe('use `%% raw %%` here')
  })
})

describe('revealedCommentLines', () => {
  it('reveals paired comment markers when the selection touches the hidden block', () => {
    const begin = '%% Begin Waypoint %%'
    const end = '%% End Waypoint %%'
    const doc = ['before', begin, '- [[A]]', end, 'after'].join('\n')
    const beginFrom = doc.indexOf(begin)
    const bodyFrom = doc.indexOf('- [[A]]')
    const endFrom = doc.indexOf(end)
    const comments: CommentLine[] = [
      { from: beginFrom, to: beginFrom + begin.length, begin: 'waypoint' },
      { from: endFrom, to: endFrom + end.length, end: 'waypoint' },
    ]
    const endTo = comments[1].to

    expect(revealComments(doc, comments, beginFrom - 1)).toEqual([false, false])
    expect(revealComments(doc, comments, beginFrom)).toEqual([true, true])
    expect(revealComments(doc, comments, bodyFrom)).toEqual([true, true])
    expect(revealComments(doc, comments, endTo)).toEqual([true, true])
    expect(revealComments(doc, comments, endTo + 1)).toEqual([false, false])
  })

  it('reveals standalone comments only when a cursor or selection endpoint touches them', () => {
    const marker = '%% waypoint %%'
    const doc = ['before', marker, 'after'].join('\n')
    const from = doc.indexOf(marker)
    const to = from + marker.length
    const comments: CommentLine[] = [{ from, to }]

    expect(revealComments(doc, comments, 0, from - 1)).toEqual([false])
    expect(revealComments(doc, comments, 0, from)).toEqual([true])
    expect(revealComments(doc, comments, to, doc.length)).toEqual([true])
    expect(revealComments(doc, comments, to + 1, doc.length)).toEqual([false])
  })
})
