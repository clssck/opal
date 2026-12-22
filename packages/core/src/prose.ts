import { syntaxTree } from '@codemirror/language'
import type { EditorState, Text } from '@codemirror/state'

// Positions where writing completions stay quiet because they are not prose:
// frontmatter, math and hashtags (the native editor's prose() gate). Code and
// wikilinks are handled in completion.ts. The rules follow the Web editor's own
// parsing (livePreview frontmatter, blockMath.ts, inline `$`), since Lezer's
// Markdown tree has no nodes for them.
//
// Completion runs on every keystroke, and `validFor` runs again per source, so
// everything document-wide is cached per immutable Text and found with native
// string search; nothing here walks the whole syntax tree.

// Structural views of the Lezer tree: @lezer/common is not a direct dependency.
interface TreeNode {
  name: string
  parent: TreeNode | null
}

interface Tree {
  resolveInner(pos: number, side: -1 | 0 | 1): TreeNode
}

const FENCE = /^---[ \t]*$/
const frontmatterEnds = new WeakMap<Text, number>()

// Line number of the closing `---` of leading frontmatter, or 0 when there is none.
function frontmatterEnd(doc: Text): number {
  let end = frontmatterEnds.get(doc)
  if (end !== undefined) return end
  end = 0
  if (doc.lines >= 2 && doc.line(1).text === '---') {
    let number = 1
    for (const text of doc.iterLines(2)) {
      number++
      if (FENCE.test(text)) {
        end = number
        break
      }
    }
  }
  frontmatterEnds.set(doc, end)
  return end
}

const TAG_CHARS = /^[\p{L}\p{N}\p{M}_/-]*/u
const TAG_BODY = /^[\p{L}\p{N}\p{M}_/-]*$/u

// `#tag` under or around the cursor: starts at the line start or after a space,
// `(` or `>`, and is not purely numeric (`#12`, `# heading` are not tags).
function inHashtag(text: string, offset: number): boolean {
  const hash = text.lastIndexOf('#', offset - 1)
  if (hash < 0) return false
  const before = text[hash - 1]
  if (before !== undefined && !/[\s(>]/.test(before)) return false
  const typed = text.slice(hash + 1, offset)
  if (!TAG_BODY.test(typed)) return false
  const body = typed + (TAG_CHARS.exec(text.slice(offset))?.[0] ?? '')
  return /[^\p{N}]/u.test(body)
}

function inCode(tree: Tree, pos: number): boolean {
  for (let node: TreeNode | null = tree.resolveInner(pos, 1); node; node = node.parent) {
    if (node.name === 'FencedCode' || node.name === 'CodeBlock' || node.name === 'InlineCode')
      return true
  }
  return false
}

function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashes++
  return slashes % 2 === 1
}

function isSingleDollar(text: string, index: number): boolean {
  return (
    text[index] === '$' &&
    text[index - 1] !== '$' &&
    text[index + 1] !== '$' &&
    !isEscaped(text, index)
  )
}

function nextSingleDollar(text: string, from: number): number {
  for (let i = text.indexOf('$', from); i >= 0; i = text.indexOf('$', i + 1)) {
    if (isSingleDollar(text, i)) return i
  }
  return -1
}

function nextDoubleDollar(text: string, from: number): number {
  for (let i = text.indexOf('$$', from); i >= 0; i = text.indexOf('$$', i + 1)) {
    if (!isEscaped(text, i)) return i
  }
  return -1
}

const BLANK_TAIL = /^[ \t]*$/

interface Span {
  from: number
  to: number
}

function quotePrefix(text: string): { at: number; quotes: number } | null {
  let at = 0
  let quotes = 0
  while (text[at] === ' ' || text[at] === '\t') at++
  while (text[at] === '>') {
    quotes++
    at++
    while (text[at] === ' ' || text[at] === '\t') at++
  }
  return text.startsWith('$$', at) ? { at, quotes } : null
}

function stripQuotes(text: string, quotes: number): string | null {
  let at = 0
  while (text[at] === ' ' || text[at] === '\t') at++
  for (let depth = 0; depth < quotes; depth++) {
    if (text[at] !== '>') return null
    at++
    while (text[at] === ' ' || text[at] === '\t') at++
  }
  return text.slice(at)
}

// The `$$ … $$` blocks that start at or before `pos`, cached per Text for any
// position up to `scanned`. An unclosed opener ends the scan, as it does for the
// live preview. Lines after the cursor cannot contain it, so they are not read.
const blockSpans = new WeakMap<Text, { tree: Tree; spans: Span[]; scanned: number }>()

function blockMathSpans(state: EditorState, pos: number): Span[] {
  const { doc } = state
  const tree = syntaxTree(state)
  const cached = blockSpans.get(doc)
  if (cached?.tree === tree && pos <= cached.scanned) return cached.spans
  const spans: Span[] = []
  let consumed = 0
  let offset = 0
  let scanned = Infinity
  for (const chunk = doc.iter(); !chunk.next().done; offset += chunk.value.length) {
    if (offset > pos) {
      scanned = pos
      break
    }
    if (chunk.lineBreak || !chunk.value.includes('$$')) continue
    const line = doc.lineAt(offset)
    if (line.number <= consumed) continue
    const opener = quotePrefix(line.text)
    if (!opener || inCode(tree, line.from + opener.at)) continue
    const content = opener.at + 2
    const close = nextDoubleDollar(line.text, content)
    if (close >= 0 && BLANK_TAIL.test(line.text.slice(close + 2))) {
      if (line.text.slice(content, close).trim()) spans.push({ from: line.from, to: line.to })
      continue
    }
    let tex = line.text.slice(content).trim() !== ''
    let closed: { number: number; to: number } | null = null
    for (let n = line.number + 1; n <= doc.lines && !closed; n++) {
      const next = doc.line(n)
      const body = opener.quotes > 0 ? stripQuotes(next.text, opener.quotes) : next.text
      if (body === null) break
      const end = nextDoubleDollar(body, 0)
      if (end >= 0 && BLANK_TAIL.test(body.slice(end + 2))) {
        tex ||= body.slice(0, end).trim() !== ''
        closed = { number: n, to: next.to }
      } else {
        tex ||= body.trim() !== ''
      }
    }
    if (!closed) break
    if (tex) spans.push({ from: line.from, to: closed.to })
    consumed = closed.number
  }
  blockSpans.set(doc, { tree, spans, scanned })
  return spans
}

// `$tex$` on the cursor's line, found the way the live preview pairs dollars.
function inInlineMath(tree: Tree, text: string, from: number, offset: number): boolean {
  let open = text.indexOf('$')
  while (open >= 0 && open < offset) {
    if (!isSingleDollar(text, open)) {
      open = text.indexOf('$', open + 1)
      continue
    }
    const close = nextSingleDollar(text, open + 1)
    if (close < 0) return false
    if (offset <= close) {
      return (
        text.slice(open + 1, close).trim() !== '' &&
        !inCode(tree, from + open) &&
        !inCode(tree, from + close)
      )
    }
    open = text.indexOf('$', close + 1)
  }
  return false
}

/** True in frontmatter, math or a hashtag; false in ordinary prose. */
export function isNonProse(state: EditorState, pos: number): boolean {
  const { doc } = state
  const line = doc.lineAt(pos)
  if (line.number <= frontmatterEnd(doc)) return true
  const offset = pos - line.from
  if (inHashtag(line.text, offset)) return true
  for (const span of blockMathSpans(state, pos)) {
    if (pos >= span.from && pos <= span.to) return true
  }
  return inInlineMath(syntaxTree(state), line.text, line.from, offset)
}
