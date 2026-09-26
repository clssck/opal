import type { Line, Text } from '@codemirror/state'

export interface TextRange {
  from: number
  to: number
}

export interface BlockMathRange extends TextRange {
  tex: string
}

export interface CollectBlockMathOptions {
  isLineSkipped?: (line: Line) => boolean
  /** Called only once a `$$` opener is found, so callers can compute it lazily. */
  protectedRanges?: () => readonly TextRange[]
}

interface BlockMathOpener {
  openerOffset: number
  contentStartOffset: number
  quoteDepth: number
}

interface SameLineBlockMathMatch {
  range: BlockMathRange | null
}

interface MultilineBlockMathMatch extends SameLineBlockMathMatch {
  nextLineNumber: number
}

const MATH_MARKER = '$$'
const EMPTY_RANGES: readonly TextRange[] = []

function skipHorizontalWhitespace(text: string, offset: number): number {
  let next = offset
  while (text[next] === ' ' || text[next] === '\t') next++
  return next
}

function parseBlockMathOpener(text: string): BlockMathOpener | null {
  let offset = skipHorizontalWhitespace(text, 0)
  let quoteDepth = 0
  while (text[offset] === '>') {
    quoteDepth++
    offset = skipHorizontalWhitespace(text, offset + 1)
  }

  if (!text.startsWith(MATH_MARKER, offset)) return null
  return {
    openerOffset: offset,
    contentStartOffset: offset + MATH_MARKER.length,
    quoteDepth,
  }
}

function stripBlockquotePrefix(text: string, quoteDepth: number): string | null {
  let offset = skipHorizontalWhitespace(text, 0)
  for (let depth = 0; depth < quoteDepth; depth++) {
    if (text[offset] !== '>') return null
    offset = skipHorizontalWhitespace(text, offset + 1)
  }
  return text.slice(offset)
}

function isEscaped(text: string, index: number): boolean {
  let slashCount = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashCount++
  return slashCount % 2 === 1
}

function findUnescapedDoubleDollar(text: string, from: number): number {
  for (
    let index = text.indexOf(MATH_MARKER, from);
    index >= 0;
    index = text.indexOf(MATH_MARKER, index + 1)
  ) {
    if (!isEscaped(text, index)) return index
  }
  return -1
}

function hasOnlyTrailingWhitespace(text: string, from: number): boolean {
  for (let index = from; index < text.length; index++) {
    if (text[index] !== ' ' && text[index] !== '\t') return false
  }
  return true
}

function blockMathOpenerOverlapsProtected(
  line: Line,
  openerOffset: number,
  protectedRanges: readonly TextRange[],
): boolean {
  const openerFrom = line.from + openerOffset
  const openerTo = openerFrom + MATH_MARKER.length
  return protectedRanges.some((range) => openerFrom < range.to && openerTo > range.from)
}

function collectSameLineBlockMath(
  line: Line,
  opener: BlockMathOpener,
): SameLineBlockMathMatch | null {
  const sameLineClose = findUnescapedDoubleDollar(line.text, opener.contentStartOffset)
  if (
    sameLineClose < 0 ||
    !hasOnlyTrailingWhitespace(line.text, sameLineClose + MATH_MARKER.length)
  ) {
    return null
  }

  const tex = line.text.slice(opener.contentStartOffset, sameLineClose).trim()
  return { range: tex ? { from: line.from, to: line.to, tex } : null }
}

function collectMultilineBlockMath(
  doc: Text,
  line: Line,
  lineNumber: number,
  opener: BlockMathOpener,
): MultilineBlockMathMatch | null {
  const parts = [line.text.slice(opener.contentStartOffset)]
  let closeTo: number | null = null
  let nextLineNumber = lineNumber + 1
  for (; nextLineNumber <= doc.lines; nextLineNumber++) {
    const closeLine = doc.line(nextLineNumber)
    const mathLine =
      opener.quoteDepth > 0
        ? stripBlockquotePrefix(closeLine.text, opener.quoteDepth)
        : closeLine.text
    if (mathLine === null) return null

    const closeOffset = findUnescapedDoubleDollar(mathLine, 0)
    if (closeOffset >= 0 && hasOnlyTrailingWhitespace(mathLine, closeOffset + MATH_MARKER.length)) {
      parts.push(mathLine.slice(0, closeOffset))
      closeTo = closeLine.to
      break
    }
    parts.push(mathLine)
  }

  if (closeTo === null) return null
  const tex = parts.join('\n').trim()
  return {
    range: tex ? { from: line.from, to: closeTo, tex } : null,
    nextLineNumber,
  }
}

export function collectBlockMathRanges(
  doc: Text,
  options: CollectBlockMathOptions = {},
): BlockMathRange[] {
  const ranges: BlockMathRange[] = []
  let lineNumber = 0
  let resumeAfter = 0
  // Sequential line iteration plus a native `$$` substring check: every opener
  // contains the marker, so almost every line skips the O(log n) line lookup.
  for (const lines = doc.iterLines(); !lines.next().done; ) {
    lineNumber++
    if (lineNumber <= resumeAfter || !lines.value.includes(MATH_MARKER)) continue
    const line = doc.line(lineNumber)
    if (options.isLineSkipped?.(line)) continue

    const opener = parseBlockMathOpener(line.text)
    if (opener === null) continue
    const protectedRanges = options.protectedRanges?.() ?? EMPTY_RANGES
    if (blockMathOpenerOverlapsProtected(line, opener.openerOffset, protectedRanges)) continue

    const sameLine = collectSameLineBlockMath(line, opener)
    if (sameLine) {
      if (sameLine.range) ranges.push(sameLine.range)
      continue
    }

    const multiline = collectMultilineBlockMath(doc, line, lineNumber, opener)
    if (!multiline) break
    if (multiline.range) ranges.push(multiline.range)
    resumeAfter = multiline.nextLineNumber
  }
  return ranges
}
