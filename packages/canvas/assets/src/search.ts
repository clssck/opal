import type { HitSection, IconHit, SearchRow } from './types';

export interface SearchOptions {
  /** Maximum number of hits. Default 50. */
  limit?: number;
  /** Restrict results to one pack id. */
  pack?: string;
}

export interface SearchIndex {
  search(query: string, options?: SearchOptions): IconHit[];
  /** Which chunk holds `key`, or undefined for unknown keys. */
  locate(key: string): { packId: string; chunkId: string } | undefined;
}

interface Entry {
  row: SearchRow;
  /** Position in search.json; rows are written in pack priority order, so this doubles as a stable tie-breaker. */
  order: number;
  packRank: number;
  nameTokens: string[];
  nameNorm: string;
  nameCompact: string;
  /** Name without a leading vendor word ("AWS Lambda" -> "lambda"), so `lambda` counts as an exact name match. */
  coreCompact: string;
  /** Core tokens joined by space; length and start-of-name bonuses are measured on it so a vendor prefix is free. */
  coreNorm: string;
  coreTokenCount: number;
  /** Tag words, key slug words and pack id words that are not already name words. */
  tagTokens: string[];
}

const DEFAULT_LIMIT = 50;
/** Leading brand words that people omit when typing a service name. */
export const VENDOR_PREFIXES = new Set(['aws', 'amazon', 'apache', 'azure', 'google', 'microsoft']);
/** Packs of product and service artwork: a name match here means the query names a product. */
const BRAND_PACKS: Record<string, true> = { logos: true, 'simple-icons': true, vendors: true, aws: true, azure: true, gcp: true, k8s: true };
/** Packs of generic UI glyphs: for a product query they only ever follow the product's own icons. */
const GENERIC_PACKS: Record<string, true> = { lucide: true };
/** Packs of a vendor's own logo artwork. */
const LOGO_PACKS: Record<string, true> = { logos: true, 'simple-icons': true, vendors: true };
/** Packs of cloud providers' service icons, some of which host another vendor's product ("Azure Cache Redis"). */
const CLOUD_PACKS: Record<string, true> = { aws: true, azure: true, gcp: true };
/** Words that mark a cloud provider's own product name: a logo carrying one ("AWS Lambda", "Google") is the provider's, not a hosted vendor's. */
const CLOUD_VENDORS: Record<string, true> = { aws: true, amazon: true, azure: true, microsoft: true, google: true, gcp: true };
/** A word that names this many generic glyphs ("arrow", "database") is a drawing word, not a product, even when a product shares it. */
const GLYPH_FAMILY_SIZE = 8;

// Per-token match strength. Name matches always outrank tag matches of the same kind.
const NAME_EXACT = 100;
const NAME_PREFIX = 70;
const NAME_SUBSTRING = 35;
const TAG_EXACT = 45;
const TAG_PREFIX = 30;
const TAG_SUBSTRING = 12;
/**
 * The name begins with the whole query, ending on a word boundary ("lineage" → "Lineage Graph", not "LineageOS").
 * A query that only starts a longer word gets no bonus, so a name containing the query as a whole word (exact word,
 * 100) outranks one where it is only the prefix of a longer word (prefix, 70).
 */
const NAME_STARTS_WITH_QUERY_BONUS = 120;
/** Shorter names are more likely what the user means: "AWS Lambda" beats "AWS Lambda Function Url". */
const NAME_TOKEN_PENALTY = 3;
const NAME_LENGTH_PENALTY = 0.15;

export function tokenize(text: string): string[] {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** `name` starts with `query` and the query ends where a name word ends. */
function startsWithWords(name: string, query: string): boolean {
  return name.startsWith(query) && (name.length === query.length || name[query.length] === ' ');
}

function buildEntry(row: SearchRow, order: number, packRank: number): Entry {
  const [key, name, tags, packId] = row;
  const nameTokens = tokenize(name);
  const seen = new Set(nameTokens);
  const tagTokens: string[] = [];
  for (const token of [...tokenize(tags), ...tokenize(key.slice(key.indexOf(':') + 1)), ...tokenize(packId)]) {
    if (!seen.has(token)) {
      seen.add(token);
      tagTokens.push(token);
    }
  }
  const first = nameTokens[0];
  const core = first !== undefined && nameTokens.length > 1 && VENDOR_PREFIXES.has(first) ? nameTokens.slice(1) : nameTokens;
  return {
    row,
    order,
    packRank,
    nameTokens,
    nameNorm: nameTokens.join(' '),
    nameCompact: nameTokens.join(''),
    coreCompact: core.join(''),
    coreNorm: core.join(' '),
    coreTokenCount: core.length,
    tagTokens,
  };
}

/** Strength of the best name-word match of one query token; 0 when no name word matches. */
function nameScore(query: string, entry: Entry): number {
  let best = 0;
  for (const token of entry.nameTokens) {
    if (token === query) return NAME_EXACT;
    if (token.startsWith(query)) best = Math.max(best, NAME_PREFIX);
    else if (query.length >= 2 && token.includes(query)) best = Math.max(best, NAME_SUBSTRING);
  }
  return best;
}

function tokenScore(query: string, entry: Entry): number {
  let best = nameScore(query, entry);
  if (best >= NAME_PREFIX) return best;
  for (const token of entry.tagTokens) {
    if (token === query) best = Math.max(best, TAG_EXACT);
    else if (token.startsWith(query)) best = Math.max(best, TAG_PREFIX);
    else if (query.length >= 2 && token.includes(query)) best = Math.max(best, TAG_SUBSTRING);
  }
  return best;
}

interface Scored {
  entry: Entry;
  score: number;
  exact: boolean;
  startsWith: boolean;
  /** Every query token matched a word of the name, not just a tag. */
  nameOnly: boolean;
  section?: HitSection;
}

const SECTION_ORDER: Record<HitSection, number> = { match: 0, related: 1, other: 2 };

/**
 * Builds an in-memory index over search.json rows.
 *
 * Matching: the query is split into word tokens and EVERY token must match the icon, as an exact word,
 * a word prefix, or (2+ characters) a substring, against the name first and tags/key/pack second.
 * Ranking: icons whose whole name equals the query (ignoring a leading vendor word and spacing) come
 * first, ordered by pack priority; the rest are ordered by summed token strength (a bonus when the name starts with
 * the query's whole words; a whole-word match beats a query that only starts a longer word), shorter names first.
 * A multi-word query that no icon matches in full ("streamlit app", "nightly schedule") drops its filler words: first
 * the ones that match no icon at all, then the most common ones, until some icon matches every remaining word. Those
 * words only widen a query that found nothing, so a query with hits is never reshaped.
 *
 * Product queries: when the query names a product or service (a brand-pack icon is named exactly like it, ignoring a
 * leading vendor word: `snowflake`, `dbt`, `s3`, `power bi`) the hits are sectioned instead of mixed.
 * `match` is the product's own icon; `related` is everything else from the curated packs (the vendor's object
 * icons, longer service names), by score; `other` is generic UI glyphs (the thermometer-snowflake weather icon), kept
 * only when every query word is in their name or is a whole word of their tags, the rest dropped. Other queries, and
 * words that name a whole family of glyphs (`arrow`, `database`) even when a product shares them, keep the plain
 * ranking and carry no `section`.
 */
export function createSearchIndex(rows: readonly SearchRow[]): SearchIndex {
  const packRanks = new Map<string, number>();
  const entries: Entry[] = rows.map((row, order) => {
    if (!packRanks.has(row[3])) packRanks.set(row[3], packRanks.size);
    return buildEntry(row, order, packRanks.get(row[3]) as number);
  });
  const chunkByKey = new Map<string, { packId: string; chunkId: string }>();
  for (const [key, , , packId, chunkId] of rows) chunkByKey.set(key, { packId, chunkId });

  return {
    locate: (key) => chunkByKey.get(key),

    search(query, options = {}) {
      const tokens = tokenize(query);
      if (tokens.length === 0) return [];
      const limit = options.limit ?? DEFAULT_LIMIT;
      const candidates = options.pack === undefined ? entries : entries.filter((entry) => entry.row[3] === options.pack);

      let scored = rank(candidates, tokens);
      if (scored.length === 0 && tokens.length > 1) {
        const kept = relaxTokens(candidates, tokens, (token, entry) => tokenScore(token, entry) > 0);
        if (kept.length > 0) scored = rank(candidates, kept);
      }

      return scored.slice(0, limit).map(({ entry, score, section }) => {
        const [key, name, tags, packId, chunkId] = entry.row;
        return { key, name, tags, packId, chunkId, score: Math.round(score * 100) / 100, ...(section ? { section } : {}) };
      });
    },
  };
}

/** Entries matching every token, scored, sectioned for product queries, and sorted best first. */
function rank(candidates: readonly Entry[], tokens: readonly string[]): Scored[] {
  const compactQuery = tokens.join('');
  const joinedQuery = tokens.join(' ');

  let scored: Scored[] = [];
  for (const entry of candidates) {
    let score = 0;
    let matched = true;
    let nameOnly = true;
    for (const token of tokens) {
      const s = tokenScore(token, entry);
      if (s === 0) {
        matched = false;
        break;
      }
      score += s;
      if (nameScore(token, entry) === 0) nameOnly = false;
    }
    if (!matched) continue;

    const exact = entry.nameCompact === compactQuery || entry.coreCompact === compactQuery;
    const startsWith = startsWithWords(entry.nameNorm, joinedQuery) || startsWithWords(entry.coreNorm, joinedQuery);
    if (startsWith) score += NAME_STARTS_WITH_QUERY_BONUS;
    score -= entry.coreTokenCount * NAME_TOKEN_PENALTY + entry.coreNorm.length * NAME_LENGTH_PENALTY;
    scored.push({ entry, score, exact, startsWith, nameOnly });
  }
  preferVendorLogos(scored, tokens);

  const isBrand = (s: Scored): boolean => BRAND_PACKS[s.entry.row[3]] === true;
  const glyphFamily = scored.filter((s) => s.nameOnly && GENERIC_PACKS[s.entry.row[3]] === true).length >= GLYPH_FAMILY_SIZE;
  const exactBrand = !glyphFamily && scored.some((s) => s.exact && isBrand(s));
  if (exactBrand) {
    scored = scored.flatMap((s): Scored[] => {
      if (isBrand(s) && s.exact) return [{ ...s, section: 'match' }];
      // A glyph tagged with every query word as a whole word was named for it on purpose (a "task" checklist beside
      // the Task build tool); one that only shares a prefix or substring is noise.
      if (GENERIC_PACKS[s.entry.row[3]] === true) return s.nameOnly || tokens.every((t) => s.entry.tagTokens.includes(t)) ? [{ ...s, section: 'other' }] : [];
      return [{ ...s, section: 'related' }];
    });
  }

  return scored.sort((a, b) => {
    const sa = a.section ? SECTION_ORDER[a.section] : 0;
    const sb = b.section ? SECTION_ORDER[b.section] : 0;
    if (sa !== sb) return sa - sb;
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    if (a.exact && a.entry.packRank !== b.entry.packRank) return a.entry.packRank - b.entry.packRank;
    return b.score - a.score || a.entry.order - b.entry.order;
  });
}

/**
 * A query that names a vendor ("redis cache") wants the vendor's own logo, not a cloud provider's service hosting the
 * vendor's product ("Azure Cache Redis", "Amazon ElastiCache for Redis"). A logo whose name (without a leading vendor
 * word such as "Apache") is a run of query words names the vendor; a cloud service icon not named exactly like the query
 * whose name contains that vendor then scores just below the vendor's best logo. Logos of the cloud providers' own
 * products ("AWS Lambda") name no hosted vendor and leave the provider's icons alone.
 */
function preferVendorLogos(scored: Scored[], tokens: readonly string[]): void {
  const query = ` ${tokens.join(' ')} `;
  const logoScores = new Map<string, number>();
  for (const s of scored) {
    const { row, nameTokens, coreNorm } = s.entry;
    if (LOGO_PACKS[row[3]] !== true || nameTokens.some((token) => CLOUD_VENDORS[token] === true) || !query.includes(` ${coreNorm} `)) continue;
    logoScores.set(coreNorm, Math.max(logoScores.get(coreNorm) ?? Number.NEGATIVE_INFINITY, s.score));
  }
  if (logoScores.size === 0) return;
  for (const s of scored) {
    if (CLOUD_PACKS[s.entry.row[3]] !== true || s.exact) continue;
    const name = ` ${s.entry.nameNorm} `;
    for (const [vendor, logoScore] of logoScores) {
      if (name.includes(` ${vendor} `)) s.score = Math.min(s.score, logoScore - 1);
    }
  }
}

/**
 * The query tokens left after dropping filler words from a query no item matches in full: tokens no item matches go
 * first, then the most common token, until an item matches all the rest. Empty when no token matches anything.
 * Shared by search (over the index) and `pickIcon` (over search hits), each with its own notion of a token match.
 */
export function relaxTokens<T>(items: readonly T[], tokens: readonly string[], matches: (token: string, item: T) => boolean): string[] {
  const matching = new Map<string, number>();
  for (const token of tokens) {
    if (!matching.has(token)) matching.set(token, items.filter((item) => matches(token, item)).length);
  }
  const rarest = [...matching].filter(([, count]) => count > 0).sort((a, b) => a[1] - b[1]);
  for (let keep = Math.min(rarest.length, tokens.length - 1); keep >= 1; keep--) {
    const wanted = new Set(rarest.slice(0, keep).map(([token]) => token));
    const kept = tokens.filter((token) => wanted.has(token));
    if (items.some((item) => kept.every((token) => matches(token, item)))) return kept;
  }
  return [];
}
