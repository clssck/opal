// TOC: a `%% toc %%` marker in any note expands into a nested link list of that
// note's own headings, written between Begin/End markers. Regenerated on save
// (mirrors the Waypoint folder-note mechanism in ./waypoint.ts, but heading-based
// and usable in any note rather than only folder notes).

import { matchTaskLine } from './task-lines'

export const TOC_BEGIN = '%% Begin TOC %%'
export const TOC_END = '%% End TOC %%'
const MARKER_RE = /^( {0,3})%%[ \t]*(?:(begin|end)[ \t]+)?toc[ \t]*%%[ \t]*$/i
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})/
const ATX_RE = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/
const TOC_BODY_RE = /^[ \t]*(?:$|-[ \t]+|_\(no headings\)_[ \t]*$)/

export interface TocHeading {
  level: number
  text: string
}

// Keep absolute editor offsets, including CRLF and the final empty line. A
// visitor can return true to stop early (e.g. when navigating to a heading).
function visitLines(
  content: string,
  visit: (text: string, line: number, start: number, protectedLine: boolean) => boolean | void,
): void {
  let yaml = false
  let fence = ''
  let start = 0
  for (let line = 0; ; line++) {
    const lf = content.indexOf('\n', start)
    const end = lf === -1 ? content.length : lf
    const text = content.slice(start, end > start && content[end - 1] === '\r' ? end - 1 : end)
    let protectedLine = true
    if (line === 0 && /^\uFEFF?---[ \t]*$/.test(text)) {
      yaml = true
    } else if (yaml) {
      if (/^(---|\.\.\.)[ \t]*$/.test(text)) yaml = false
    } else {
      const marker = FENCE_RE.exec(text)
      if (fence) {
        if (marker?.[1].startsWith(fence) && /^[ \t]*$/.test(text.slice(marker[0].length))) {
          fence = ''
        }
      } else if (marker && (marker[1][0] === '~' || !text.includes('`', marker[0].length))) {
        fence = marker[1]
      } else {
        protectedLine = false
      }
    }
    if (visit(text, line, start, protectedLine) || lf === -1) return
    start = lf + 1
  }
}

export function parseHeadings(content: string): TocHeading[] {
  const out: TocHeading[] = []
  visitLines(content, (text, _line, _start, protectedLine) => {
    if (protectedLine) return
    const m = ATX_RE.exec(text)
    if (m) out.push({ level: m[1].length, text: m[2].trim() })
  })
  return out
}

// Nested wikilink list of ALL the note's headings, linked to same-note anchors
// `[[noteName#Heading|Heading]]`. Indent reflects true heading hierarchy via a
// level stack: each heading nests under the nearest shallower one, so
// `H1, H2, H2, H1` puts both H2s under the first H1 and the second H1 back at top.
export function generateTocList(headings: TocHeading[], noteName: string): string {
  if (headings.length === 0) return '_(no headings)_'
  const stack: number[] = []
  return headings
    .map((h) => {
      while (stack.length > 0 && stack[stack.length - 1] >= h.level) stack.pop()
      const indent = '\t'.repeat(stack.length)
      stack.push(h.level)
      const text = h.text.replace(/[[\]|]/g, '').trim()
      return `${indent}- [[${noteName}#${text}|${text}]]`
    })
    .join('\n')
}

// Accept exactly one flag or one complete pair with a TOC-shaped body.
// A stray Begin/End pair must not swallow prose, headings or examples.
function locateToc(content: string, cursor?: number) {
  let start = -1
  let end = -1
  let insertion = -1
  let foundCursor = cursor === undefined
  let malformed = false
  visitLines(content, (text, line, offset, protectedLine) => {
    if (line === cursor) {
      foundCursor = true
      if (!protectedLine) insertion = offset
    }
    const open = start !== -1 && end === -1
    const marker = !protectedLine ? MARKER_RE.exec(text) : null
    if (!marker) {
      if (open && (protectedLine || !TOC_BODY_RE.test(text) || matchTaskLine(text))) {
        malformed = true
        return true
      }
      return
    }
    const kind = marker[2]?.toLowerCase()
    if (kind === 'end' ? !open : start !== -1) {
      malformed = true
      return true
    }
    if (kind !== 'end') start = offset + marker[1].length
    if (kind !== 'begin') end = offset + text.trimEnd().length
  })
  return {
    start,
    end,
    insertion,
    unsafe: malformed || !foundCursor || (start !== -1 && end === -1),
  }
}

export function hasToc(content: string): boolean {
  if (!content.includes('%%')) return false
  const { unsafe, start } = locateToc(content)
  return !unsafe && start !== -1
}

function writeBlock(content: string, list: string, start: number, end: number): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n'
  const block = [TOC_BEGIN, list.replace(/\r?\n/g, eol), TOC_END].join(eol)
  return content.slice(0, start) + block + (start === end ? eol : '') + content.slice(end)
}

export function updateTocInContent(content: string, list: string): string | null {
  const { unsafe, start, end } = locateToc(content)
  return unsafe || start === -1 ? null : writeBlock(content, list, start, end)
}

export function tocCommand(
  content: string,
  noteName: string,
  line: number,
): { kind: 'edit'; content: string } | { kind: 'no-headings' | 'unsafe' } {
  if (!Number.isInteger(line) || line < 0) return { kind: 'unsafe' }
  const { unsafe, start, end, insertion } = locateToc(content, line)
  if (unsafe || (start === -1 && insertion === -1)) return { kind: 'unsafe' }
  const headings = parseHeadings(content)
  if (!headings.length) return { kind: 'no-headings' }
  const list = generateTocList(headings, noteName)
  const next =
    start === -1
      ? writeBlock(content, list, insertion, insertion)
      : writeBlock(content, list, start, end)
  return { kind: 'edit', content: next }
}

// Find the 0-based line of the first heading whose text matches `anchor`
// (case-insensitive), skipping YAML frontmatter and fenced code. Used to scroll a
// TOC/heading wikilink to its heading. Returns null when no heading matches.
export function findHeadingLine(content: string, anchor: string): number | null {
  const want = anchor.trim().toLowerCase()
  if (!want) return null
  let result: number | null = null
  visitLines(content, (text, line, _start, protectedLine) => {
    if (protectedLine) return
    const m = ATX_RE.exec(text)
    if (m && m[2].trim().toLowerCase() === want) {
      result = line
      return true
    }
  })
  return result
}
