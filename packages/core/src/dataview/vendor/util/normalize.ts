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

/** Convert an arbitrary variable name into something JS/query friendly. */
export function canonicalizeVarName(name: string): string {
  return VAR_NAME_CANONICALIZER.tryParse(name)
}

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
export function normalizeHeaderForLink(header: string): string {
  return HEADER_CANONICALIZER.tryParse(header)
}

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
