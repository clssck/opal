import { splitFrontmatter } from '../frontmatter'
import { forEachMarkdownLine } from '../markdownLines'
import { normalizeHeaderForLink } from './vendor/util/normalize'

/** Return source text only: embeds must not recursively mount processors or queries. */
export function embeddedNoteText(markdown: string, target: string): string | null {
  const { body } = splitFrontmatter(markdown)
  const hash = target.indexOf('#')
  if (hash < 0 || hash === target.length - 1) return body.trim()
  const anchor = target.slice(hash + 1)
  const block = anchor.startsWith('^')
  const key = block ? anchor : normalizeHeaderForLink(anchor).toLowerCase()
  let start = -1
  let end = -1
  let depth = 0
  let paragraph = -1
  let previous = ''
  let previousOffset = -1
  forEachMarkdownLine(body, (line, _, offset) => {
    if (end >= 0) return
    if (block) {
      const marker = /(?:^|\s)(\^[\w-]+)\s*$/.exec(line)
      // An ID on its own line refers back to the preceding block.
      const content = marker ? line.slice(0, marker.index) : line
      if (
        content.trim() &&
        (paragraph < 0 ||
          !previous.trim() ||
          /^ {0,3}#{1,6}\s/.test(previous) ||
          /^\s*(?:[-+*]|\d+[.)]|#{1,6})\s/.test(content))
      )
        paragraph = offset
      if (marker?.[1] === key) {
        start = paragraph
        end = offset + marker.index
      }
    } else {
      const heading = /^ {0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line)
      const setext = previous.trim() && /^ {0,3}(=+|-+)\s*$/.exec(line)
      if (heading || setext) {
        const level = heading ? heading[1].length : line.trimStart().startsWith('=') ? 1 : 2
        const at = heading ? offset : previousOffset
        if (start >= 0 && level <= depth) end = at
        else if (
          start < 0 &&
          normalizeHeaderForLink(heading?.[2] ?? previous).toLowerCase() === key
        ) {
          start = at
          depth = level
        }
      }
    }
    previous = line
    previousOffset = offset
  })
  if (start < 0) return null
  return body.slice(start, end < 0 ? undefined : end).trim()
}
