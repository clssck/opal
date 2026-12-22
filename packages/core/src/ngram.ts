import { splitFrontmatter } from './frontmatter'

// Vault-wide word model for editor completion: unigram, bigram and trigram counts
// over every indexed note, ranked with stupid backoff (Brants et al. 2007). It lives
// in the metadata worker, is built from the notes table on first use, and is then
// kept in step with the same writes that update the SQLite index.

// Common short function words not worth completing.
export const STOPWORDS: ReadonlySet<string> = new Set([
  'the',
  'and',
  'but',
  'for',
  'are',
  'was',
  'were',
  'this',
  'that',
  'with',
  'from',
  'have',
  'has',
  'had',
  'not',
  'you',
  'your',
  'they',
  'them',
  'then',
  'than',
  'what',
  'when',
  'will',
  'would',
  'there',
  'their',
  'which',
])

// Non-ASCII word characters: letters, digits and combining marks (accents, Indic vowel signs).
const WORD_CHAR_RE = /[\p{L}\p{N}\p{M}]/uy
const LETTER_START_RE = /^\p{L}/u
const MIN_COMPLETION_LENGTH = 3

const BACKOFF = 0.4

// Open-addressing counter keyed by (a, b, c) id triples: a vault holds hundreds of
// thousands of bigrams and trigrams, and a Map with packed number keys was slower
// and ~2x larger. Each slot is four adjacent int32s [a, b, c, count], so a probe
// touches one cache line. Linear probing with backward-shift deletion, so removed
// notes leave no tombstones. A zero count marks a free slot.
const SLOT = 4

class TupleCounts {
  private table = new Int32Array(1024 * SLOT)
  private mask = 1023
  private size = 0

  get(x: number, y: number, z = 0): number {
    const o = this.find(x, y, z)
    return o >= 0 ? this.table[o + 3] : 0
  }

  add(x: number, y: number, z: number, delta: number): void {
    const t = this.table
    const o = this.find(x, y, z)
    if (o >= 0) {
      const next = t[o + 3] + delta
      if (next > 0) t[o + 3] = next
      else this.delete(o)
      return
    }
    if (delta <= 0) return
    const free = ~o
    t[free] = x
    t[free + 1] = y
    t[free + 2] = z
    t[free + 3] = delta
    if (++this.size * 2 > this.mask) this.grow()
  }

  /** Calls `visit` with (b, count) for every stored key whose first id is `x`. */
  forEachAfter(x: number, visit: (y: number, count: number) => void): void {
    const t = this.table
    for (let o = 0; o < t.length; o += SLOT) {
      if (t[o + 3] > 0 && t[o] === x) visit(t[o + 1], t[o + 3])
    }
  }

  private slotOf(x: number, y: number, z: number): number {
    let h = Math.imul(x, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77) ^ Math.imul(z, 0xc2b2ae3d)
    h ^= h >>> 15
    h = Math.imul(h, 0x2c1b3c6d)
    h ^= h >>> 13
    return h & this.mask
  }

  // Offset of the slot holding the key, or ~offset of the free slot where it would go.
  private find(x: number, y: number, z: number): number {
    const t = this.table
    let i = this.slotOf(x, y, z)
    for (;;) {
      const o = i * SLOT
      if (t[o + 3] === 0) return ~o
      if (t[o] === x && t[o + 1] === y && t[o + 2] === z) return o
      i = (i + 1) & this.mask
    }
  }

  private delete(offset: number): void {
    const t = this.table
    let hole = offset / SLOT
    let j = hole
    for (;;) {
      j = (j + 1) & this.mask
      const o = j * SLOT
      if (t[o + 3] === 0) break
      const home = this.slotOf(t[o], t[o + 1], t[o + 2])
      // Entry j may move into the hole only if its home is not cyclically in (hole, j].
      const stays = hole <= j ? hole < home && home <= j : hole < home || home <= j
      if (stays) continue
      t.copyWithin(hole * SLOT, o, o + SLOT)
      hole = j
    }
    t[hole * SLOT + 3] = 0
    this.size--
  }

  private grow(): void {
    const old = this.table
    this.table = new Int32Array(old.length * 2)
    this.mask = this.table.length / SLOT - 1
    const t = this.table
    for (let o = 0; o < old.length; o += SLOT) {
      if (old[o + 3] === 0) continue
      const free = ~this.find(old[o], old[o + 1], old[o + 2])
      t[free] = old[o]
      t[free + 1] = old[o + 1]
      t[free + 2] = old[o + 2]
      t[free + 3] = old[o + 3]
    }
  }
}

// Length of the word character at `i` (2 for astral code points), or 0.
function wordCharLength(text: string, i: number): number {
  const c = text.charCodeAt(i)
  if (c < 128) return (c >= 97 && c <= 122) || (c >= 65 && c <= 90) || (c >= 48 && c <= 57) ? 1 : 0
  WORD_CHAR_RE.lastIndex = i
  return WORD_CHAR_RE.test(text) ? WORD_CHAR_RE.lastIndex - i : 0
}

// End of the word starting at `start`. Apostrophes and hyphens between word
// characters join its parts: don't, well-known.
function wordEnd(text: string, start: number, to: number): number {
  let i = start
  let n = wordCharLength(text, i)
  for (;;) {
    i += n
    if (i >= to) return i
    n = wordCharLength(text, i)
    if (n > 0) continue
    const c = text.charCodeAt(i)
    if ((c !== 39 && c !== 0x2019 && c !== 45) || i + 1 >= to) return i
    n = wordCharLength(text, i + 1)
    if (n === 0) return i
    i += 1
  }
}

// End of a non-prose span starting at `i` (inline code, an HTML tag), or -1.
function skippedSpanEnd(text: string, i: number, to: number): number {
  const c = text.charCodeAt(i)
  if (c !== 96 && c !== 60) return -1
  const close = text.indexOf(c === 96 ? '`' : '>', i + 1)
  return close >= 0 && close < to ? close + 1 : -1
}

function flushPhrase(phrase: string[], emit: (words: string[]) => void): void {
  if (phrase.length === 0) return
  emit(phrase)
  phrase.length = 0
}

/**
 * Scans text[from, to) once, calling `emit` with each phrase (a run of words). The
 * array passed to `emit` is reused; copy it to keep it. Inline code, URLs and HTML
 * tags are skipped and end the current phrase. Returns whether the text after the
 * last word still joins a phrase, i.e. a word typed at `to` would continue it.
 */
function scanPhrases(
  text: string,
  from: number,
  to: number,
  phrase: string[],
  emit: (words: string[]) => void,
): boolean {
  let joined = true
  let i = from
  while (i < to) {
    if (wordCharLength(text, i) > 0) {
      const start = i
      i = wordEnd(text, start, to)
      if (text.startsWith('://', i)) {
        // URL: skip to the next whitespace.
        while (i < to && text.charCodeAt(i) > 32) i++
        flushPhrase(phrase, emit)
        joined = false
      } else {
        phrase.push(text.slice(start, i))
        joined = true
      }
      continue
    }
    const skipTo = skippedSpanEnd(text, i, to)
    const c = text.charCodeAt(i)
    i = skipTo >= 0 ? skipTo : i + 1
    // Only spaces and emphasis markers (* _ ~) between two words keep a phrase
    // going; punctuation, brackets, markup and skipped spans end it, so n-grams
    // never span a sentence.
    if (skipTo >= 0 || (c !== 32 && c !== 9 && c !== 42 && c !== 95 && c !== 126)) {
      flushPhrase(phrase, emit)
      joined = false
    }
  }
  flushPhrase(phrase, emit)
  return joined
}

/**
 * Calls `emit` with each run of prose words, skipping frontmatter, code and math
 * blocks. The array passed to `emit` is reused; copy it to keep it.
 */
export function forEachPhrase(content: string, emit: (words: string[]) => void): void {
  const text = splitFrontmatter(content).body
  const phrase: string[] = []
  let block = 0 // char code of the open block's marker: ` or ~ (code fence), $ (math); 0 outside
  let pos = 0
  while (pos <= text.length) {
    let end = text.indexOf('\n', pos)
    if (end < 0) end = text.length
    const marker = blockMarker(text, pos, end)
    if (block) {
      if (marker === block) block = 0
    } else if (marker > 0) {
      block = marker
    } else if (marker === 0) {
      scanPhrases(text, pos, end, phrase, emit)
    }
    pos = end + 1
  }
}

// Classifies a line that opens or closes a skipped block: the fence char (` or ~)
// for ``` / ~~~, '$' for a $$ line, -1 for a one-line $$…$$ block, 0 for prose.
function blockMarker(text: string, from: number, to: number): number {
  let s = from
  while (s < to && (text.charCodeAt(s) === 32 || text.charCodeAt(s) === 9)) s++
  const c = text.charCodeAt(s)
  if (c === 96 || c === 126) return text.startsWith(c === 96 ? '```' : '~~~', s) ? c : 0
  if (c !== 36 || !text.startsWith('$$', s)) return 0
  let e = to
  while (e > s + 2 && text.charCodeAt(e - 1) <= 32) e--
  return e > s + 2 && text.startsWith('$$', e - 2) ? -1 : c
}

/** Lowercased last one or two words of `textBefore`, if they lead up to its end within one phrase. */
export function phraseContext(textBefore: string): string[] {
  let last: string[] = []
  const joined = scanPhrases(textBefore, 0, textBefore.length, [], (words) => {
    last = words.slice(-2)
  })
  return joined ? last.map((w) => w.toLowerCase()) : []
}

function completable(lower: string): boolean {
  return (
    lower.length >= MIN_COMPLETION_LENGTH && LETTER_START_RE.test(lower) && !STOPWORDS.has(lower)
  )
}

// Matches the user's casing: "Obs" -> "Obsidian", "OBS" -> "OBSIDIAN". Proper nouns
// stored capitalized stay capitalized when typed in lowercase.
function withTypedCase(typed: string, word: string): string {
  if (typed.length >= 2 && typed === typed.toUpperCase() && typed !== typed.toLowerCase()) {
    return word.toUpperCase()
  }
  const first = typed.charAt(0)
  if (first && first !== first.toLowerCase()) return word.charAt(0).toUpperCase() + word.slice(1)
  return word
}

export class NgramModel {
  private readonly ids = new Map<string, number>()
  private readonly words: string[] = []
  /** Only words with competing capitalizations need per-spelling counts. */
  private readonly forms: (string | Map<string, number>)[] = []
  private readonly counts: number[] = []
  private readonly lowerCounts: number[] = []
  private readonly bigrams = new TupleCounts()
  private readonly trigrams = new TupleCounts()
  /** Completable words by their first two lowercase characters. */
  private readonly buckets = new Map<string, Set<number>>()
  private total = 0

  add(content: string, onPhrase?: (phrase: readonly string[]) => void): void {
    forEachPhrase(content, (phrase) => {
      this.applyPhrase(phrase, 1)
      onPhrase?.(phrase)
    })
  }

  remove(content: string): void {
    forEachPhrase(content, (phrase) => this.applyPhrase(phrase, -1))
  }

  /**
   * Ranked completions for `prefix` after the `context` words (oldest first).
   * An empty prefix predicts the next word from the context alone.
   */
  complete(context: readonly string[], prefix: string, limit: number): string[] {
    const typed = prefix.toLowerCase()
    const known = context.slice(-2).map((w) => this.ids.get(w.toLowerCase()) ?? -1)
    const prev = known.at(-1) ?? -1
    const prev2 = known.length === 2 ? known[0] : -1

    const candidates = typed ? this.prefixCandidates(typed) : this.followers(prev)
    const scored: { id: number; score: number }[] = []
    for (const id of candidates) {
      if (this.words[id] === typed) continue
      scored.push({ id, score: this.score(prev2, prev, id) })
    }
    scored.sort(
      (a, b) =>
        b.score - a.score ||
        this.counts[b.id] - this.counts[a.id] ||
        (this.words[a.id] < this.words[b.id] ? -1 : 1),
    )
    return scored.slice(0, limit).map(({ id }) => withTypedCase(prefix, this.display(id)))
  }

  private intern(lower: string): number {
    let id = this.ids.get(lower)
    if (id === undefined) {
      id = this.words.length
      this.ids.set(lower, id)
      this.words.push(lower)
      this.forms.push('')
      this.counts.push(0)
      this.lowerCounts.push(0)
    }
    return id
  }

  private applyPhrase(phrase: string[], delta: number): void {
    let prev2 = -1
    let prev = -1
    for (const raw of phrase) {
      const lower = raw.toLowerCase()
      const id = this.intern(lower)
      this.countWord(id, raw, lower, delta)
      if (prev >= 0) {
        this.bigrams.add(prev, id, 0, delta)
        if (prev2 >= 0) this.trigrams.add(prev2, prev, id, delta)
      }
      prev2 = prev
      prev = id
    }
  }

  private countWord(id: number, raw: string, lower: string, delta: number): void {
    const before = this.counts[id]
    const after = before + delta
    this.counts[id] = after
    this.total += delta
    if (raw === lower) {
      this.lowerCounts[id] += delta
    } else {
      const forms = this.forms[id]
      if (typeof forms === 'string') {
        const previous = before - this.lowerCounts[id]
        if (previous === 0) this.forms[id] = raw
        else if (delta > 0 && raw !== forms) {
          this.forms[id] = new Map([
            [forms, previous],
            [raw, 1],
          ])
        } else if (after === this.lowerCounts[id]) this.forms[id] = ''
      } else {
        const count = (forms.get(raw) ?? 0) + delta
        // Keep the most recently added spelling last, without promoting a removal.
        if (delta > 0 || count === 0) forms.delete(raw)
        if (count > 0) forms.set(raw, count)
        if (forms.size === 1) this.forms[id] = forms.keys().next().value!
      }
    }
    // Bucket membership only changes when a word appears or disappears.
    if (before > 0 === after > 0 || !completable(lower)) return
    const key = lower.slice(0, 2)
    let bucket = this.buckets.get(key)
    if (after > 0) {
      if (!bucket) {
        bucket = new Set()
        this.buckets.set(key, bucket)
      }
      bucket.add(id)
    } else {
      bucket?.delete(id)
    }
  }

  private *prefixCandidates(typed: string): Iterable<number> {
    if (typed.length >= 2) {
      for (const id of this.buckets.get(typed.slice(0, 2)) ?? []) {
        if (this.words[id].startsWith(typed)) yield id
      }
      return
    }
    for (const [key, bucket] of this.buckets) {
      if (key.startsWith(typed)) yield* bucket
    }
  }

  private followers(prev: number): number[] {
    const ids: number[] = []
    if (prev < 0) return ids
    this.bigrams.forEachAfter(prev, (id) => {
      if (completable(this.words[id])) ids.push(id)
    })
    return ids
  }

  // Stupid backoff: c(a b w) / c(a b), else 0.4 · c(b w) / c(b), else 0.16 · c(w) / N.
  private score(prev2: number, prev: number, id: number): number {
    if (prev2 >= 0) {
      const c3 = this.trigrams.get(prev2, prev, id)
      if (c3) return c3 / this.bigrams.get(prev2, prev)
    }
    if (prev >= 0) {
      const c2 = this.bigrams.get(prev, id)
      if (c2) return (BACKOFF * c2) / this.counts[prev]
    }
    return (BACKOFF * BACKOFF * this.counts[id]) / Math.max(1, this.total)
  }

  // Lowercase unless the word is mostly written another way (names, acronyms).
  private display(id: number): string {
    const form = this.forms[id]
    if (!form || this.lowerCounts[id] * 3 >= this.counts[id]) return this.words[id]
    if (typeof form === 'string') return form
    let latest = this.words[id]
    for (const spelling of form.keys()) latest = spelling
    return latest
  }
}
