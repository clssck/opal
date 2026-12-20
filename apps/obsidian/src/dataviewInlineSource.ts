import { inlineFieldRanges } from '@opal/core/metadata'

export interface InlineCodeSpan {
  from: number
  to: number
  text: string
  expression?: string
}

export function inlineExpression(text: string): string | undefined {
  if (!text.startsWith('=')) return
  return text.slice(1).trim() || undefined
}

export function escapedAt(text: string, offset: number): boolean {
  let count = 0
  while (text[--offset] === '\\') count++
  return count % 2 !== 0
}

/** Pair runs of the same width, including code examples wrapped in extra backticks. */
export function inlineCodeSpans(text: string): InlineCodeSpan[] {
  if (!text.includes('`')) return []
  const runs = [...text.matchAll(/`+/g)]
  const next = new Map<number, number>()
  const closers: (number | undefined)[] = []
  for (let i = runs.length - 1; i >= 0; i--) {
    const run = runs[i]
    closers[i] = next.get(run[0].length - Number(escapedAt(text, run.index)))
    next.set(run[0].length, i)
  }
  const spans: InlineCodeSpan[] = []
  for (let i = 0; i < runs.length; i++) {
    const j = closers[i]
    if (j === undefined) continue
    const open = runs[i]
    const close = runs[j]
    const from = open.index + Number(escapedAt(text, open.index))
    const to = close.index + close[0].length
    let code = text.slice(open.index + open[0].length, close.index).replace(/\r?\n/g, ' ')
    if (code.startsWith(' ') && code.endsWith(' ') && /[^ ]/.test(code)) code = code.slice(1, -1)
    spans.push({ from, to, text: code, expression: inlineExpression(code) })
    i = j
  }
  return spans
}

/** Match rendered field labels back to the source, reserving slots for escaped openers. */
export function sourceInlineFields(text: string) {
  const fields = new Map<string, (string | undefined)[]>()
  for (const line of text.split('\n')) {
    if (!line.includes('::')) continue
    const actual = inlineFieldRanges(line)
    // Reading mode drops escape characters; keep source offsets when projecting.
    const projected = line.replace(/\\(?=\(|\[)/g, ' ')
    const parts = projected === line ? actual : inlineFieldRanges(projected)
    for (const part of parts) {
      const slot = `${part.hidden ? '(' : '['}${part.key}`
      const values = fields.get(slot) ?? []
      values.push(
        parts === actual ? part.value : actual.find(({ from }) => from === part.from)?.value,
      )
      fields.set(slot, values)
    }
  }
  return fields
}
