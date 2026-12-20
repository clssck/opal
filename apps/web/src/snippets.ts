import type { Completion } from '@codemirror/autocomplete'
import { load as parseYaml } from 'js-yaml'

export interface Snippet {
  trigger: string
  expansion: string
}

// A flat YAML map of trigger -> expansion. '#' lines are comments.
export const DEFAULT_SNIPPETS_TEMPLATE = `# Opal snippets — type a trigger, then press Tab or Enter to expand it.
# YAML format:  trigger: expansion   (triggers: letters, numbers, underscore)
# Quote values containing : or # — e.g.  ex: "9:30 sharp"   tag: "#done"

btw: by the way
omw: on my way
tyvm: thank you very much
afaik: as far as I know
`

// Parse a flat YAML mapping of trigger -> expansion. json:true tolerates
// duplicate keys (last wins). Reject non-word-char triggers (the set the
// completer can match) and non-scalar values; coerce scalars to trimmed strings.
export function parseSnippets(text: string): Snippet[] {
  let doc: unknown
  try {
    doc = parseYaml(text, { json: true })
  } catch {
    return []
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return []
  const out: Snippet[] = []
  for (const [rawTrigger, rawExpansion] of Object.entries(doc as Record<string, unknown>)) {
    const trigger = rawTrigger.trim()
    if (!/^\w+$/.test(trigger)) continue
    if (rawExpansion == null || typeof rawExpansion === 'object') continue
    const expansion = String(rawExpansion).trim()
    if (expansion) out.push({ trigger, expansion })
  }
  return out
}

export function snippetOptions(snippets: readonly Snippet[]): Completion[] {
  return snippets.map((s) => ({
    label: s.trigger,
    detail: `→ ${s.expansion}`,
    type: 'text',
    apply: s.expansion,
  }))
}
