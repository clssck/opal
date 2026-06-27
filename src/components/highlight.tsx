import { For, type JSX } from 'solid-js'

// Shared match-highlighting for the three overlays. Fuzzy matches (palette,
// quick-switcher) arrive as individual character indices; full-text search
// hits arrive as [start, end) ranges. Both render matched spans as <mark>.

export interface HighlightProps {
  text: string
  /** [start, end) offsets into `text`; may be unsorted or overlapping. */
  ranges: [number, number][]
}

interface Segment {
  text: string
  mark: boolean
}

// Collapse a list of matched character indices into [start, end) ranges so we
// emit one <mark> per contiguous run instead of one per character.
export function indicesToRanges(indices: readonly number[]): [number, number][] {
  if (indices.length === 0) return []
  const sorted = [...indices].sort((a, b) => a - b)
  const ranges: [number, number][] = []
  let start = sorted[0]
  let prev = sorted[0]
  for (let i = 1; i < sorted.length; i++) {
    const idx = sorted[i]
    if (idx === prev + 1) {
      prev = idx
    } else {
      ranges.push([start, prev + 1])
      start = idx
      prev = idx
    }
  }
  ranges.push([start, prev + 1])
  return ranges
}

function buildSegments(text: string, ranges: [number, number][]): Segment[] {
  const len = text.length
  const cleaned = ranges
    .map((r): [number, number] => [
      Math.max(0, Math.min(r[0], len)),
      Math.max(0, Math.min(r[1], len)),
    ])
    .filter((r) => r[1] > r[0])
    .sort((a, b) => a[0] - b[0])
  const merged: [number, number][] = []
  for (const r of cleaned) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1])
    else merged.push([r[0], r[1]])
  }
  if (merged.length === 0) return [{ text, mark: false }]
  const out: Segment[] = []
  let cursor = 0
  for (const [s, e] of merged) {
    if (s > cursor) out.push({ text: text.slice(cursor, s), mark: false })
    out.push({ text: text.slice(s, e), mark: true })
    cursor = e
  }
  if (cursor < len) out.push({ text: text.slice(cursor), mark: false })
  return out
}

export function Highlight(props: HighlightProps): JSX.Element {
  const segments = () => buildSegments(props.text, props.ranges)
  return (
    <For each={segments()}>
      {(seg) => (seg.mark ? <mark class="ov-mark">{seg.text}</mark> : seg.text)}
    </For>
  )
}
