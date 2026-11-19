// YAML-free frontmatter splitter. Kept apart from ./parse so light modules
// (tasks, toc) can skip the frontmatter block without pulling in js-yaml.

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
  return { yaml: m[1], body: content.slice(m[0].length), lineOffset: m[0].split('\n').length - 1 }
}
