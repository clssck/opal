import type { Text } from '@codemirror/state'

// The flat string of the most recent document version. Every edit needs it
// several times over (store sync, word completion, live-preview marker scans);
// sharing one copy serializes the note once per edit instead of once per reader.
let latest: { doc: Text; text: string } | null = null

export function docText(doc: Text): string {
  if (latest?.doc !== doc) latest = { doc, text: doc.toString() }
  return latest.text
}
