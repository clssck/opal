const FENCE = /^([ \t]*(?:>[ \t]*)*)(?:([-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})(.*)$/
const QUOTE = /^[ \t]*(?:>[ \t]*)+/

function quoteDepth(prefix: string): number {
  let depth = 0
  for (const char of prefix) if (char === '>') depth++
  return depth
}

// Iterate non-fenced lines with their original offsets. A fence only closes
// with a run of the same marker, at least as long, and no info string.
export function forEachMarkdownLine(
  body: string,
  visit: (line: string, index: number, offset: number) => void,
  visitQuery?: (query: string, indent: number) => void,
): void {
  let fence = ''
  let quoted = 0
  let queryStart = -1
  let queryIndent = 0
  for (let start = 0, index = 0; start < body.length; index++) {
    const offset = start
    const newline = body.indexOf('\n', start)
    const end = newline < 0 ? body.length : newline
    const line = body.slice(start, body[end - 1] === '\r' ? end - 1 : end)
    start = end + 1
    if (fence && quoted && quoteDepth(QUOTE.exec(line)?.[0] ?? '') < quoted) {
      fence = ''
      queryStart = -1
    }
    const m = FENCE.exec(line)
    if (fence) {
      if (m && !m[2] && m[3].startsWith(fence) && !m[4].trim() && quoteDepth(m[1]) === quoted) {
        if (visitQuery && queryStart >= 0) {
          const query = body.slice(queryStart, offset)
          visitQuery(quoted ? query.replace(/^[ \t]*(?:>[ \t]*)+/gm, '') : query, queryIndent)
        }
        queryStart = -1
        fence = ''
      }
    } else if (m && (m[3][0] === '~' || !m[4].includes('`'))) {
      fence = m[3]
      quoted = quoteDepth(m[1])
      if (visitQuery && /^(?:opal-)?dataview$/i.test(m[4].trim())) {
        queryStart = start
        const prefix = m[1]
        const lastQuote = prefix.lastIndexOf('>')
        const indentation = lastQuote < 0 ? prefix : prefix.slice(lastQuote + 1).replace(/^ /, '')
        queryIndent = 0
        for (const char of indentation) queryIndent += char === '\t' ? 4 - (queryIndent % 4) : 1
      }
    } else {
      visit(line, index, offset)
    }
  }
}

function isEscaped(text: string, offset: number): boolean {
  let count = 0
  while (text[--offset] === '\\') count++
  return count % 2 !== 0
}

// Backtick runs pair by exact length. Index the next matching run to avoid a
// repeated suffix scan when the line has many unmatched delimiters.
export function transformInlineCode(
  text: string,
  transformText: (text: string) => string,
  transformCode: (code: string) => string,
): string {
  if (!text.includes('`')) return transformText(text)
  const runs = [...text.matchAll(/`+/g)]
  const next = new Map<number, number>()
  const closers: (number | undefined)[] = []
  for (let i = runs.length - 1; i >= 0; i--) {
    const length = runs[i][0].length
    closers[i] = next.get(length - Number(isEscaped(text, runs[i].index)))
    next.set(length, i)
  }
  let start = 0
  let result = ''
  for (let i = 0; i < runs.length; i++) {
    const j = closers[i]
    if (j === undefined) continue
    const open = runs[i].index + Number(isEscaped(text, runs[i].index))
    const end = runs[j].index + runs[j][0].length
    result += transformText(text.slice(start, open)) + transformCode(text.slice(open, end))
    start = end
    i = j
  }
  return result + transformText(text.slice(start))
}

export function maskInlineCode(text: string): string {
  return transformInlineCode(
    text,
    (plain) => plain,
    (code) => ' '.repeat(code.length),
  )
}
