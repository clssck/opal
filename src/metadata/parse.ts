import { load as parseYaml } from 'js-yaml'
import { basenameOf, nameOf } from '../vault/walk'
import type { FileMeta, Heading, LinkRef } from './types'

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/
const FENCE_RE = /^\s*(```|~~~)/
const INLINE_CODE_RE = /`[^`]*`/g
const HEADING_RE = /^(#{1,6})\s+(.*)$/
const WIKILINK_RE = /(!?)\[\[([^\]\n]+?)\]\]/g
const MDLINK_RE = /(!?)\[([^\]\n]*)\]\(([^)\n]+)\)/g
const TAG_RE = /(?<=^|[\s(>])#([\w/-]+)/g
const INLINE_FIELD_RE = /(?:^|[([])\s*([\p{L}\w][\p{L}\w -]*?)\s*::\s*([^\])\n]+)/gu
const EXTERNAL_RE = /^[a-z][\w+.-]*:\/\//i

// GitHub-ish heading slug, reused for outline anchors and #heading links.
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
}

export interface Frontmatter {
  data: Record<string, unknown> | null
  body: string
  /** Lines consumed by the frontmatter block, so body line numbers stay absolute. */
  lineOffset: number
}

export function parseFrontmatter(content: string): Frontmatter {
  const m = FRONTMATTER_RE.exec(content)
  if (!m) return { data: null, body: content, lineOffset: 0 }
  let data: Record<string, unknown> | null = null
  try {
    const parsed = parseYaml(m[1])
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      // A YAML mapping with user-defined keys; values stay unknown until read.
      data = parsed as Record<string, unknown>
    }
  } catch {
    data = null
  }
  return { data, body: content.slice(m[0].length), lineOffset: m[0].split('\n').length - 1 }
}

export function parseMarkdown(path: string, content: string): FileMeta {
  const { data: frontmatter, body, lineOffset } = parseFrontmatter(content)
  const headings: Heading[] = []
  const links: LinkRef[] = []
  const tags = new Set<string>()
  const inlineFields: Record<string, unknown> = {}

  collectFrontmatterTags(frontmatter, tags)

  const lines = body.split('\n')
  let inFence = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    if (FENCE_RE.test(raw)) {
      inFence = !inFence
      continue
    }
    if (inFence) continue

    const line = i + lineOffset
    // Mask inline code so backticked `#tags`, `[[links]]`, and `key:: value`
    // spans aren't collected.
    const masked = raw.replace(INLINE_CODE_RE, (s) => ' '.repeat(s.length))
    collectInlineFields(masked, inlineFields)

    const heading = HEADING_RE.exec(raw)
    if (heading) {
      const text = heading[2].replace(/\s+#+\s*$/, '').trim()
      headings.push({ level: heading[1].length, text, line, slug: slugify(text) })
      continue
    }

    collectLinks(masked, line, links)
    collectInlineTags(masked, tags)
  }

  const fields = { ...(frontmatter ?? {}), ...inlineFields }
  return {
    path,
    title: resolveTitle(frontmatter, headings, path),
    frontmatter,
    fields,
    tags: [...tags],
    headings,
    links,
  }
}

function collectLinks(line: string, lineNo: number, out: LinkRef[]): void {
  WIKILINK_RE.lastIndex = 0
  for (let m = WIKILINK_RE.exec(line); m; m = WIKILINK_RE.exec(line)) {
    const inner = m[2]
    const pipe = inner.indexOf('|')
    out.push({
      target: (pipe === -1 ? inner : inner.slice(0, pipe)).trim(),
      display: pipe === -1 ? undefined : inner.slice(pipe + 1).trim(),
      embed: m[1] === '!',
      line: lineNo,
    })
  }
  MDLINK_RE.lastIndex = 0
  for (let m = MDLINK_RE.exec(line); m; m = MDLINK_RE.exec(line)) {
    const url = m[3].trim()
    if (!url || url.startsWith('#') || url.startsWith('mailto:') || EXTERNAL_RE.test(url)) continue
    let target = url.split('#')[0]
    try {
      target = decodeURIComponent(target)
    } catch {
      // Keep the raw target if it isn't valid percent-encoding.
    }
    out.push({ target, display: m[2] || undefined, embed: m[1] === '!', line: lineNo })
  }
}

function collectInlineTags(line: string, out: Set<string>): void {
  TAG_RE.lastIndex = 0
  for (let m = TAG_RE.exec(line); m; m = TAG_RE.exec(line)) {
    // Skip pure-number "tags" (#1), matching Obsidian.
    if (/[A-Za-z_/-]/.test(m[1])) out.add(m[1])
  }
}

function collectInlineFields(line: string, out: Record<string, unknown>): void {
  INLINE_FIELD_RE.lastIndex = 0
  for (let m = INLINE_FIELD_RE.exec(line); m; m = INLINE_FIELD_RE.exec(line)) {
    const key = m[1].trim().toLowerCase()
    if (key) out[key] = m[2].trim()
  }
}

// Tags declared in frontmatter (`tags:` or `tag:`), given either as a
// comma/space-separated string or a YAML list. A leading '#' is tolerated and
// stripped, matching how Obsidian normalizes frontmatter tags.
export function frontmatterTags(fm: Record<string, unknown> | null): string[] {
  if (!fm) return []
  const raw = fm.tags ?? fm.tag
  const out: string[] = []
  const seen = new Set<string>()
  const add = (v: unknown): void => {
    if (typeof v !== 'string') return
    const t = v.replace(/^#/, '').trim()
    if (t && !seen.has(t)) {
      seen.add(t)
      out.push(t)
    }
  }
  if (typeof raw === 'string') for (const t of raw.split(/[,\s]+/)) add(t)
  else if (Array.isArray(raw)) for (const v of raw) add(v)
  return out
}

function collectFrontmatterTags(fm: Record<string, unknown> | null, out: Set<string>): void {
  for (const t of frontmatterTags(fm)) out.add(t)
}

function resolveTitle(
  fm: Record<string, unknown> | null,
  headings: Heading[],
  path: string,
): string {
  if (fm && typeof fm.title === 'string' && fm.title.trim()) return fm.title.trim()
  const h1 = headings.find((h) => h.level === 1)
  if (h1) return h1.text
  return basenameOf(nameOf(path))
}
