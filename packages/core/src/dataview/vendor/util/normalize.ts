import { Duration } from 'luxon'
import P from 'parsimmon'
import emojiRegex from 'emoji-regex'
import removeMd from 'remove-markdown'

/** Normalize a duration to all of the proper units. */
export function normalizeDuration(dur: Duration) {
  if (dur === undefined || dur === null) return dur

  return dur.shiftToAll().normalize()
}

/** Get the "title" for a file, by stripping other parts of the path as well as the extension. */
export function getFileTitle(path: string): string {
  if (path.includes('/')) path = path.substring(path.lastIndexOf('/') + 1)
  if (path.endsWith('.md')) path = path.substring(0, path.length - 3)
  return path
}

/**
 * Escape regex characters in a string.
 * See https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Regular_Expressions.
 */
export function escapeRegex(str: string) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** A parsimmon parser which canonicalizes variable names while properly respecting emoji. */
const VAR_NAME_CANONICALIZER: P.Parser<string> = P.alt(
  P.regex(new RegExp(emojiRegex(), '')),
  P.regex(/[0-9\p{Letter}_-]+/u).map((str) => str.toLocaleLowerCase()),
  P.whitespace.map((_) => '-'),
  P.any.map((_) => ''),
)
  .many()
  .map((result) => result.join(''))

// Field and heading names repeat on every page of every snapshot. Parsing is pure,
// so share results; the bound keeps hostile or unbounded names from accumulating.
const CANONICAL_LIMIT = 4096

function memoized(parser: P.Parser<string>): (name: string) => string {
  const cache = new Map<string, string>()
  return (name) => {
    if (name.length > 512) return parser.tryParse(name)
    let result = cache.get(name)
    if (result === undefined) {
      result = parser.tryParse(name)
      if (cache.size >= CANONICAL_LIMIT) cache.clear()
      cache.set(name, result)
    }
    return result
  }
}

/** Convert an arbitrary variable name into something JS/query friendly. */
export const canonicalizeVarName = memoized(VAR_NAME_CANONICALIZER)

const HEADER_CANONICALIZER: P.Parser<string> = P.alt(
  P.regex(new RegExp(emojiRegex(), '')),
  P.regex(/[0-9\p{Letter}_-]+/u),
  P.whitespace.map((_) => ' '),
  P.any.map((_) => ' '),
)
  .many()
  .map((result) => {
    return result.join('').split(/\s+/).join(' ').trim()
  })

/**
 * Normalizes the text in a header to be something that is actually linkable to. This mimics
 * how Obsidian does it's normalization, collapsing repeated spaces and stripping out control characters.
 */
export const normalizeHeaderForLink = memoized(HEADER_CANONICALIZER)

/** Render a duration in a minimal format to save space. */
export function renderMinimalDuration(dur: Duration): string {
  dur = normalizeDuration(dur)

  // toHuman outputs zero quantities e.g. "0 seconds"
  dur = Duration.fromObject(
    Object.fromEntries(Object.entries(dur.toObject()).filter(([, quantity]) => quantity != 0)),
  )

  return dur.toHuman()
}

/** Normalize a markdown string. Removes all markdown tags and obsidian links. */
export function normalizeMarkdown(str: string): string {
  // [[test]] -> test
  let interim = str.replace(/\[\[([^\|]*?)\]\]/g, '$1')

  // [[test|test]] -> test
  interim = interim.replace(/\[\[.*?\|(.*?)\]\]/, '$1')

  // remove markdown tags
  interim = removeMd(interim)

  return interim
}
