import type { EditorState } from '@codemirror/state'
import type { TextRange } from './blockMath'

export interface CommentLine extends TextRange {
  begin?: string
  end?: string
}

function selectionTouchesRange(state: EditorState, from: number, to: number): boolean {
  for (const range of state.selection.ranges) {
    if (range.from <= to && range.to >= from) return true
  }
  return false
}

function indexCommentEnds(comments: CommentLine[]): Map<string, number[]> {
  const endIndices = new Map<string, number[]>()
  for (let i = 0; i < comments.length; i++) {
    const end = comments[i].end
    if (!end) continue
    const indices = endIndices.get(end)
    if (indices) indices.push(i)
    else endIndices.set(end, [i])
  }
  return endIndices
}

export function revealedCommentLines(state: EditorState, comments: CommentLine[]): boolean[] {
  const reveal = new Array<boolean>(comments.length).fill(false)
  const usedEnd = new Set<number>()
  const endIndices = indexCommentEnds(comments)
  const nextEnd = new Map<string, number>()

  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]
    if (!comment.begin) continue
    const indices = endIndices.get(comment.begin)
    let cursor = nextEnd.get(comment.begin) ?? 0
    while (indices && cursor < indices.length && indices[cursor] <= i) cursor++
    const endIndex = indices?.[cursor] ?? -1
    nextEnd.set(comment.begin, endIndex >= 0 ? cursor + 1 : cursor)
    if (endIndex >= 0) {
      usedEnd.add(endIndex)
      if (selectionTouchesRange(state, comment.from, comments[endIndex].to)) {
        reveal[i] = true
        reveal[endIndex] = true
      }
    } else if (selectionTouchesRange(state, comment.from, comment.to)) {
      reveal[i] = true
    }
  }

  revealStandaloneComments(state, comments, usedEnd, reveal)
  return reveal
}

function revealStandaloneComments(
  state: EditorState,
  comments: CommentLine[],
  usedEnd: Set<number>,
  reveal: boolean[],
): void {
  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]
    if (comment.begin || usedEnd.has(i)) continue
    if (selectionTouchesRange(state, comment.from, comment.to)) reveal[i] = true
  }
}
