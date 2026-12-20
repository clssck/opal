import { splitFrontmatter } from '../frontmatter'
import { forEachMarkdownLine } from '../markdownLines'
import { statusToChar } from '../tasks'
import type { DvTaskResult } from './types'

/** A result is a snapshot, not permission to change whatever now occupies that line. */
export function setDataviewTask(
  content: string,
  task: Pick<DvTaskResult['task'], 'line' | 'raw' | 'status' | 'marker'>,
  checked: boolean,
): string {
  const { body, lineOffset } = splitFrontmatter(content)
  const target = task.line - lineOffset
  let source: string | undefined
  forEachMarkdownLine(body, (line, index) => {
    if (index === target) source = line
  })
  const match = source?.match(/^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([^\r\n\]])\](?:[ \t](.*))?$/u)
  if (
    !match ||
    (match[3] ?? '') !== task.raw ||
    match[2] !== (task.marker ?? statusToChar(task.status))
  ) {
    throw new Error('The task changed. Refresh the query before editing it.')
  }
  let offset = content.length - body.length
  for (let i = 0; i < target; i++) offset = content.indexOf('\n', offset) + 1
  offset += match[1].length
  return content.slice(0, offset) + (checked ? 'x' : ' ') + content.slice(offset + match[2].length)
}
