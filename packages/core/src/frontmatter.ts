// YAML-free frontmatter splitter. Tasks and TOC can skip the frontmatter
// block without pulling in a YAML parser.

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*\r?\n?/

export interface FrontmatterSplit {
  /** Raw YAML source between the fences, or null when there is no block. */
  yaml: string | null
  body: string
  /** Lines consumed by the frontmatter block, so body line numbers stay absolute. */
  lineOffset: number
}

export function splitFrontmatter(content: string): FrontmatterSplit {
  const m = FRONTMATTER_RE.exec(content)
  if (!m) return { yaml: null, body: content, lineOffset: 0 }
  const [, yaml = ''] = m
  return { yaml, body: content.slice(m[0].length), lineOffset: m[0].split('\n').length - 1 }
}
