import tokenize, { type Group, type Root, type SetTokens, type Token, types } from 'ret'

const MAX_REPETITIONS = 25
/** Ways a repeated part may match the same text before the pattern counts as unsafe. */
const MAX_AMBIGUITY = 1000

type CharRange = readonly [from: number, to: number]

/**
 * Rejects patterns whose repetitions can match one text in exponentially many ways, such as
 * `(a+)+` or `(a|aa)+`. Optional groups like `(-\d+)?` are safe because they do not repeat.
 * Patterns with polynomial backtracking, such as `.*.*x`, still pass; callers must bound the input.
 */
export function isSafeRegex(pattern: string): boolean {
  let root: Root
  try {
    root = tokenize(pattern)
  } catch {
    return false
  }
  let repetitions = 0
  const check = (node: Root | Group, repeat: number): boolean => {
    const options = node.options ?? [node.stack ?? []]
    if (options.length ** repeat > MAX_AMBIGUITY && startsOverlap(options)) return false
    return options.every((stack) =>
      stack.every((token) => {
        if (token.type === types.GROUP) return check(token, repeat)
        if (token.type !== types.REPETITION) return true
        if (++repetitions > MAX_REPETITIONS) return false
        const lengths = token.max - token.min + 1
        if (repeat > 1 && lengths ** repeat > MAX_AMBIGUITY) return false
        return (
          token.value.type !== types.GROUP || check(token.value, repeat * Math.max(1, token.max))
        )
      }),
    )
  }
  return check(root, 1)
}

/** Alternatives that begin with different characters can never match the same text. */
function startsOverlap(options: Token[][]): boolean {
  const seen: CharRange[] = []
  for (const option of options) {
    const start = startRanges(option[0])
    if (!start) return true
    if (start.some(([from, to]) => seen.some((other) => from <= other[1] && other[0] <= to)))
      return true
    seen.push(...start)
  }
  return false
}

/** Characters a token can begin with, or null when that is not a simple character list. */
function startRanges(token: Token | undefined): CharRange[] | null {
  if (token?.type === types.CHAR) return withBothCases([[token.value, token.value]])
  if (token?.type === types.SET && !token.not) return setRanges(token.set)
  if (token?.type === types.REPETITION && token.min > 0) return startRanges(token.value)
  if (token?.type !== types.GROUP || token.followedBy || token.notFollowedBy || token.lookBehind)
    return null
  const starts = (token.options ?? [token.stack ?? []]).map((stack) => startRanges(stack[0]))
  return starts.every((start) => start !== null) ? starts.flat() : null
}

function setRanges(tokens: SetTokens): CharRange[] | null {
  const ranges: CharRange[] = []
  for (const token of tokens) {
    if (token.type === types.RANGE) ranges.push([token.from, token.to])
    else if (token.type === types.CHAR) ranges.push([token.value, token.value])
    else {
      const nested = token.not ? null : setRanges(token.set)
      if (!nested) return null
      ranges.push(...nested)
    }
  }
  return withBothCases(ranges)
}

/** The pattern may run with the `i` flag, so a letter also stands for its other case. */
function withBothCases(ranges: CharRange[]): CharRange[] {
  const result = [...ranges]
  for (const [from, to] of ranges) {
    if (from <= 90 && to >= 65) result.push([Math.max(from, 65) + 32, Math.min(to, 90) + 32])
    if (from <= 122 && to >= 97) result.push([Math.max(from, 97) - 32, Math.min(to, 122) - 32])
  }
  return result
}
