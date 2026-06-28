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

export function revealedCommentLines(state: EditorState, comments: CommentLine[]): boolean[] {
  const reveal = new Array<boolean>(comments.length).fill(false)
  const usedEnd = new Set<number>()

  for (let i = 0; i < comments.length; i++) {
    const comment = comments[i]
    if (!comment.begin) continue
    const endIndex = matchingCommentEnd(comments, usedEnd, i, comment.begin)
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

function matchingCommentEnd(
  comments: CommentLine[],
  usedEnd: Set<number>,
  startIndex: number,
  begin: string,
): number {
  return comments.findIndex((comment, index) => {
    return index > startIndex && !usedEnd.has(index) && comment.end === begin
  })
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
