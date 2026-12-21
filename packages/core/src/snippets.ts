import { load as parseYaml, loadAll } from 'js-yaml'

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

/** A vault-relative .yaml/.yml path, or blank (snippets disabled). */
export function validSnippetPath(path: string): boolean {
  return (
    !path ||
    (/\.ya?ml$/i.test(path) &&
      !/[\\:\p{Cc}]/u.test(path) &&
      path.split('/').every((part) => part && part.trim() === part && !part.startsWith('.')))
  )
}

/** Why a snippets file would not be accepted for editing (one line, no final period), or null. */
export function snippetsProblem(text: string): string | null {
  try {
    parseSnippetsStrict(text)
    return null
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return (message.split('\n', 1)[0] ?? '').replace(/\.$/, '') || 'Invalid YAML'
  }
}

// Existing vault files tolerate duplicate keys (last wins) and skip bad entries.
export function parseSnippets(text: string): Snippet[] {
  let doc: unknown
  try {
    doc = parseYaml(text, { json: true })
  } catch {
    return []
  }
  return readSnippets(doc, false)
}

// Interactive edits must not silently discard existing snippets. An empty or
// comments-only stream (zero documents) deliberately clears the list.
export function parseSnippetsStrict(text: string): Snippet[] {
  const docs = loadAll(text)
  if (docs.length === 0) return []
  if (docs.length !== 1) throw new Error('Expected a single YAML document.')
  return readSnippets(docs[0], true)
}

function readSnippets(doc: unknown, strict: boolean): Snippet[] {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    if (strict) throw new Error('Expected a YAML mapping of triggers to expansions.')
    return []
  }
  const seen = strict ? new Set<string>() : null
  const out: Snippet[] = []
  for (const [rawTrigger, value] of Object.entries(doc)) {
    const trigger = rawTrigger.trim()
    if (!/^\w+$/.test(trigger)) {
      if (strict) {
        throw new Error(`Invalid trigger "${rawTrigger}". Use letters, numbers or underscores.`)
      }
      continue
    }
    const expansion = value == null || typeof value === 'object' ? '' : String(value).trim()
    if (!expansion) {
      if (strict) throw new Error(`Expected a non-empty scalar expansion for "${trigger}".`)
      continue
    }
    if (seen?.has(trigger)) throw new Error(`Duplicate trigger "${trigger}".`)
    seen?.add(trigger)
    out.push({ trigger, expansion })
  }
  return out
}
