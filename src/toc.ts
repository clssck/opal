// TOC: a `%% toc %%` marker in any note expands into a nested link list of that
// note's own headings, written between Begin/End markers. Regenerated on save
// (mirrors the Waypoint folder-note mechanism in ./waypoint.ts, but heading-based
// and usable in any note rather than only folder notes).

import { splitFrontmatter } from './metadata/frontmatter'

export const TOC_BEGIN = '%% Begin TOC %%'
export const TOC_END = '%% End TOC %%'
const TOC_FLAG_RE = /%%\s*toc\s*%%/i
const TOC_BEGIN_RE = /%%\s*Begin\s+TOC\s*%%/i
const TOC_END_RE = /%%\s*End\s+TOC\s*%%/i
const FENCE_RE = /^\s*(```|~~~)/
const ATX_RE = /^(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/

export interface TocHeading {
  level: number
  text: string
}

// ATX headings only, skipping YAML frontmatter (via splitFrontmatter) and fenced
// code. The TOC block's own lines start with '-'/'%%', never '#', so a generated
// block is naturally ignored on regeneration.
export function parseHeadings(content: string): TocHeading[] {
  const out: TocHeading[] = []
  let inFence = false
  for (const line of splitFrontmatter(content).body.split('\n')) {
    if (FENCE_RE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = ATX_RE.exec(line)
    if (m) out.push({ level: m[1].length, text: m[2].trim() })
  }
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

export function hasToc(content: string): boolean {
  return TOC_FLAG_RE.test(content) || TOC_BEGIN_RE.test(content)
}

// Replace the existing Begin/End block, or the bare `%% toc %%` flag, with a
// freshly built block. Returns null if the note has no TOC marker at all.
export function updateTocInContent(content: string, list: string): string | null {
  const block = `${TOC_BEGIN}\n${list}\n${TOC_END}`
  const bm = TOC_BEGIN_RE.exec(content)
  if (bm) {
    const after = content.slice(bm.index + bm[0].length)
    const em = TOC_END_RE.exec(after)
    if (em) {
      const endAt = bm.index + bm[0].length + em.index + em[0].length
      return content.slice(0, bm.index) + block + content.slice(endAt)
    }
  }
  const fm = TOC_FLAG_RE.exec(content)
  if (fm) return content.slice(0, fm.index) + block + content.slice(fm.index + fm[0].length)
  return null
}

// Find the 0-based line of the first heading whose text matches `anchor`
// (case-insensitive), skipping YAML frontmatter and fenced code. Used to scroll a
// TOC/heading wikilink to its heading. Returns null when no heading matches.
export function findHeadingLine(content: string, anchor: string): number | null {
  const want = anchor.trim().toLowerCase()
  if (!want) return null
  const lines = content.split('\n')
  let inFence = false
  let inFrontmatter = lines[0] === '---'
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (inFrontmatter) {
      if (i > 0 && (line === '---' || line === '...')) inFrontmatter = false
      continue
    }
    if (FENCE_RE.test(line)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    const m = ATX_RE.exec(line)
    if (m && m[2].trim().toLowerCase() === want) return i
  }
  return null
}
