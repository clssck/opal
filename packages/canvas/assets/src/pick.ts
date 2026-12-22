import { relaxTokens, tokenize, VENDOR_PREFIXES } from './search';
import type { IconHit } from './types';

export interface PickOptions {
  /** Count only the icon's name, not its tags. Use for free-form box labels, where a tag match is often a coincidence. */
  nameOnly?: boolean;
  /**
   * When no hit holds every query word, retry with the filler words dropped (`relaxTokens`, the library search's own
   * fallback) and let a word also match the start of a longer icon word, so "Streamlit app" finds Streamlit and
   * "Nightly schedule" finds Scheduler. Off by default: it makes "dbt staging" take the dbt icon.
   */
  relax?: boolean;
}

/** "streams" and "stream" are the same word for matching; short words and double-s endings are left alone. */
const stem = (word: string): string => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);

/**
 * The query with plural words made singular. Icon names are singular ("Stream", "Task") and search only matches a
 * query that is a prefix of a name word, so "Streams" finds nothing; search both spellings and `pickIcon` the union.
 */
export const singularize = (query: string): string => query.split(/\s+/).map(stem).join(' ');

/**
 * The first search hit that really is what `query` names: every word of the query (leaving out a vendor word such as
 * "AWS" when other words remain) must be a whole word of the icon's name, or of its tags unless `nameOnly`. Search
 * ranks fuzzily, so its top hit for "dbt staging" can be an unrelated icon; diagrams must not get a wrong logo, so
 * no answer is better than a doubtful one. Returns undefined when nothing qualifies.
 */
export function pickIcon(query: string, hits: readonly IconHit[], options: PickOptions = {}): IconHit | undefined {
  const words = tokenize(query);
  const significant = words.filter((word) => !VENDOR_PREFIXES.has(word));
  const wanted = (significant.length > 0 ? significant : words).map(stem);
  if (wanted.length === 0) return undefined;
  const vocabulary = new Map(hits.map((hit) => [hit, [...new Set([...tokenize(hit.name), ...(options.nameOnly ? [] : tokenize(hit.tags))].map(stem))]]));
  const hasWord = (hit: IconHit, word: string, prefix: boolean): boolean =>
    vocabulary.get(hit)?.some((have) => have === word || (prefix && word.length >= 4 && have.startsWith(word))) === true;
  const firstWith = (needed: readonly string[], prefix: boolean): IconHit | undefined => hits.find((hit) => needed.every((word) => hasWord(hit, word, prefix)));
  const exact = firstWith(wanted, false);
  if (exact || !options.relax || wanted.length < 2) return exact;
  const kept = relaxTokens(hits, wanted, (word, hit) => hasWord(hit, word, true));
  return firstWith(kept.length > 0 ? kept : wanted, true);
}
