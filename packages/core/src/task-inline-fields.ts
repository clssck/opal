const FIELD_KEY = String.raw`[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w](?:[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w /-]*[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w/-])?`
const WRAPPED_FIELD = new RegExp(String.raw`([\[(])[ \t]*(${FIELD_KEY})[ \t]*::`, 'gu')
export const FULL_FIELD = new RegExp(String.raw`^[ \t]*([*~]{1,3})?(${FIELD_KEY})\1[ \t]*::`, 'u')
const ESCAPES_OR_BRACKETS = /\\.|[[\]()]/gu

export interface InlineFieldRange {
  from: number
  to: number
  key: string
  value: string
  hidden: boolean
}

export interface WrappedField extends InlineFieldRange {
  valueFrom: number
  valueTo: number
}

// Offsets are measured in masked Markdown, but field values come from the
// source so that code spans and nested wikilinks in a value survive verbatim.
export function wrappedFields(raw: string, masked: string): WrappedField[] {
  const result: WrappedField[] = []
  let pairs: Map<number, number> | undefined
  WRAPPED_FIELD.lastIndex = 0
  for (let match = WRAPPED_FIELD.exec(masked); match; match = WRAPPED_FIELD.exec(masked)) {
    if (!pairs) {
      pairs = new Map()
      const brackets: number[] = []
      const parens: number[] = []
      for (const token of masked.matchAll(ESCAPES_OR_BRACKETS)) {
        const char = token[0]
        if (char === '[') brackets.push(token.index)
        else if (char === '(') parens.push(token.index)
        else if (char === ']' || char === ')') {
          const start = (char === ']' ? brackets : parens).pop()
          if (start !== undefined) pairs.set(start, token.index)
        }
      }
    }
    const end = pairs.get(match.index)
    if (end === undefined || end < WRAPPED_FIELD.lastIndex) continue
    let valueFrom = WRAPPED_FIELD.lastIndex
    let valueTo = end
    while (valueFrom < end && /\s/.test(raw[valueFrom])) valueFrom++
    while (valueTo > valueFrom && /\s/.test(raw[valueTo - 1])) valueTo--
    result.push({
      key: match[2],
      value: raw.slice(valueFrom, valueTo),
      valueFrom,
      valueTo,
      from: match.index,
      to: end + 1,
      hidden: match[1] === '(',
    })
    WRAPPED_FIELD.lastIndex = end + 1
  }
  return result
}
