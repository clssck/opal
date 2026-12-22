import { forEachMarkdownLine, maskInlineCode } from './markdownLines'

const QUOTE_PREFIX = /^[ \t]*(?:>[ \t]*(?=>))*>[ \t]?/
const LIST_MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)|$)/
const CHECKBOX = /^\[([^\]\r\n])\](?:[ \t]|$)/u
const RAW_CODE_BLOCK = /^[ \t]{0,3}<(pre|script|style|textarea)(?:[ \t>]|$)/i
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)(.*)$/
const SEPARATOR = /^(?: {0,3})(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,})[ \t]*$/

function indentWidth(text: string): number {
  let col = 0
  for (const char of text) col += char === '\t' ? 4 - (col % 4) : 1
  return col
}

export function matchTaskLine(raw: string): { marker: string; textStart: number } | undefined {
  const base = QUOTE_PREFIX.exec(raw)?.[0].length ?? 0
  const list = LIST_MARKER.exec(raw.slice(base))
  if (!list || indentWidth(list[0]) - indentWidth(list[1]) - list[2].length > 4) return undefined
  const start = base + list[0].length
  const box = CHECKBOX.exec(raw.slice(start))
  return box ? { marker: box[1], textStart: start + box[0].length } : undefined
}

export interface ListLine<T = unknown> {
  line: number
  indent: number
  contentIndent: number
  markerStart: number
  symbol: string
  marker?: string
  section?: string
  parent?: number
  parentTask?: number
  taskDepth: number
  data?: T
}

// The metadata index, live task scanner and stale-write guard must agree on
// which checkboxes are real. Share the list stack, without parsing YAML or
// building Dataview objects for callers that only need source positions.
export function forEachListLine<T>(
  body: string,
  lineOffset: number,
  visit: (
    raw: string,
    masked: string,
    line: number,
    offset: number,
    textStart: number,
    node?: ListLine<T>,
  ) => void | false,
  visitQuery?: (query: string, indent: number) => void,
): void {
  const stack: ListLine<T>[] = []
  let section: string | undefined
  let headingCandidate: string | undefined
  let quote = ''
  let previousLine = -2
  let blank = true
  let commentEnd = ''
  let rawBlockEnd = ''
  forEachMarkdownLine(
    body,
    (raw, index, offset) => {
      const line = index + lineOffset
      const quotePrefix = QUOTE_PREFIX.exec(raw)?.[0] ?? ''
      if (!commentEnd && !rawBlockEnd) {
        const open = RAW_CODE_BLOCK.exec(raw.slice(quotePrefix.length))
        if (open) rawBlockEnd = `</${open[1].toLowerCase()}>`
      }
      if (rawBlockEnd) {
        if (raw.toLowerCase().includes(rawBlockEnd)) rawBlockEnd = ''
        return
      }
      let masked = maskInlineCode(raw)
      if (commentEnd || masked.includes('<!--') || masked.includes('%%')) {
        let pos = 0
        while (pos < masked.length) {
          let start = pos
          if (!commentEnd) {
            const next = /<!--|%%/g
            next.lastIndex = pos
            const open = next.exec(masked)
            if (!open) break
            start = open.index
            pos = next.lastIndex
            commentEnd = open[0] === '<!--' ? '-->' : '%%'
          }
          const close = masked.indexOf(commentEnd, pos)
          pos = close < 0 ? masked.length : close + commentEnd.length
          masked = masked.slice(0, start) + ' '.repeat(pos - start) + masked.slice(pos)
          if (close >= 0) commentEnd = ''
        }
      }
      const quotes = quotePrefix.replace(/[ \t]/g, '')
      if (quotes !== quote) stack.length = 0
      quote = quotes
      const base = quotePrefix.length
      const bodyLine = masked.slice(base)
      const gap = previousLine !== line - 1
      previousLine = line
      const heading = HEADING.exec(bodyLine)
      const rule = SEPARATOR.test(bodyLine)
      const setext = !gap && headingCandidate && /^ {0,3}(?:=+|-+)[ \t]*$/.test(bodyLine)
      if (heading || setext) {
        section = heading
          ? raw
              .slice(base + bodyLine.length - heading[1].length)
              .replace(/\s+#+\s*$/, '')
              .trim()
          : headingCandidate
        stack.length = 0
      }
      // Masked inline code isn't indentation. Measure columns from the source.
      const indentText = /^[ \t]*/.exec(raw.slice(base))?.[0] ?? ''
      const match =
        !heading && !setext && !rule && bodyLine.trim() ? LIST_MARKER.exec(raw.slice(base)) : null
      const marker = match && bodyLine[match[1].length] === match[2][0] ? match : null
      const indent = indentWidth(indentText)
      let context = stack.at(-1)
      if (marker) {
        while (context && (indent <= context.indent || indent < context.contentIndent)) {
          stack.pop()
          context = stack.at(-1)
        }
      } else if (bodyLine.trim()) {
        if (
          rule ||
          heading ||
          setext ||
          ((blank || gap) && indent < (context?.contentIndent ?? 0))
        ) {
          while (context && indent < context.contentIndent) {
            stack.pop()
            context = stack.at(-1)
          }
        } else {
          while (
            stack.length > 1 &&
            context &&
            indent < context.contentIndent &&
            indent >= stack[stack.length - 2].contentIndent
          ) {
            stack.pop()
            context = stack.at(-1)
          }
        }
      }
      // Four spaces at top level (or beyond the parent's content column after a
      // blank) open an indented code example, not another list item.
      if (indent >= (context?.contentIndent ?? 0) + 4 && (!context || blank || gap)) {
        headingCandidate = undefined
        blank = true
        return
      }
      if (!bodyLine.trim()) {
        blank = true
        headingCandidate = undefined
        return visit(raw, masked, line, offset, base)
      }
      let textStart = base
      if (marker) {
        textStart += marker[0].length
        const markerEnd = indent + marker[2].length
        const padding = indentWidth(marker[0]) - markerEnd
        const checkbox = padding <= 4 ? CHECKBOX.exec(masked.slice(textStart)) : null
        if (checkbox) textStart += checkbox[0].length
        context = {
          line,
          indent,
          contentIndent: markerEnd + (padding > 0 && padding <= 4 ? padding : 1),
          markerStart: base + marker[1].length,
          symbol: marker[2],
          marker: checkbox?.[1],
          section,
          parent: context?.line,
          parentTask: context?.marker !== undefined ? context.line : context?.parentTask,
          taskDepth: context ? context.taskDepth + 1 : 0,
        }
        stack.push(context)
      } else if (context && !heading && !setext && !rule) {
        if (indent < context.contentIndent && (blank || gap)) context = undefined
        else textStart += indentText.length
      } else {
        context = undefined
      }
      blank = false
      headingCandidate =
        !context && !heading && !rule && !setext ? raw.slice(base).trim() : undefined
      if (context?.line === line && context.marker !== undefined) context.taskDepth = 0
      return visit(raw, masked, line, offset, textStart, context)
    },
    visitQuery,
    (prefix, marker, lead) => {
      if (commentEnd || rawBlockEnd) return undefined
      const base = QUOTE_PREFIX.exec(prefix)?.[0] ?? ''
      const indent = indentWidth(prefix.slice(base.length))
      let container = 0
      if (base.replace(/[ \t]/g, '') === quote) {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].contentIndent <= indent) {
            container = stack[i].contentIndent
            break
          }
        }
      }
      if (indent >= container + 4) return undefined
      return marker ? indentWidth(lead.slice(base.length)) : container
    },
  )
}
