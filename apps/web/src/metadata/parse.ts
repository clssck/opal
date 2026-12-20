import { parseMetadata } from '@opal/core/metadata'
import { basenameOf, nameOf } from '../vault/walk'
import type { FileMeta, Heading, LinkRef } from './types'

const HEADING_RE = /^(#{1,6})\s+(.*)$/
const WIKILINK_RE = /(!?)\[\[([^\]\n]+?)\]\]/g
const MDLINK_RE = /(!?)\[([^\]\n]*)\]\(([^)\n]+)\)/g
const EXTERNAL_RE = /^[a-z][\w+.-]*:\/\//i

// GitHub-ish heading slug, reused for outline anchors and #heading links.
export function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/\s+/g, '-')
}

export function parseMarkdown(path: string, content: string): FileMeta {
  const headings: Heading[] = []
  const links: LinkRef[] = []
  const metadata = parseMetadata(
    content,
    (raw, masked, line) => {
      const heading = HEADING_RE.exec(raw)
      if (heading) {
        const text = heading[2].replace(/\s+#+\s*$/, '').trim()
        headings.push({ level: heading[1].length, text, line, slug: slugify(text) })
      } else {
        collectLinks(masked, line, links)
      }
    },
    path,
  )
  const title = explicitTitle(metadata.frontmatter, headings)
  return {
    path,
    title: title ?? basenameOf(nameOf(path)),
    titleFromPath: title === undefined,
    ...metadata,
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

function explicitTitle(
  fm: Record<string, unknown> | null,
  headings: Heading[],
): string | undefined {
  if (fm && typeof fm.title === 'string' && fm.title.trim()) return fm.title.trim()
  return headings.find((h) => h.level === 1)?.text
}
