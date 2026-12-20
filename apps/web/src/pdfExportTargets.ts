export const PDF_EXPORT_TOP_ID = 'opal-pdf-export-top'

export interface ExportHeadingIndex {
  ids: string[]
  byText: Map<string, string>
  bySlug: Map<string, string>
}

export interface SplitExportTarget {
  path: string
  heading: string | null
}

export interface SameNoteExportTarget {
  heading: string | null
}

export function normalizeExportHeading(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function safeDecodeFragment(fragment: string): string {
  try {
    return decodeURIComponent(fragment)
  } catch {
    return fragment
  }
}

export function exportHeadingSlug(text: string): string {
  return (
    text
      .toLowerCase()
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '-') || 'heading'
  )
}

export function buildExportHeadingIndex(headings: readonly string[]): ExportHeadingIndex {
  const ids: string[] = []
  const byText = new Map<string, string>()
  const bySlug = new Map<string, string>()
  const used = new Map<string, number>()

  for (const heading of headings) {
    const base = exportHeadingSlug(heading)
    const count = used.get(base) ?? 0
    used.set(base, count + 1)
    const id = count === 0 ? base : `${base}-${count + 1}`
    ids.push(id)
    if (!byText.has(normalizeExportHeading(heading)))
      byText.set(normalizeExportHeading(heading), id)
    const slugKey = normalizeExportHeading(base)
    if (!bySlug.has(slugKey)) bySlug.set(slugKey, id)
  }

  return { ids, byText, bySlug }
}

export function splitExportTarget(rawTarget: string): SplitExportTarget {
  const hash = rawTarget.indexOf('#')
  if (hash < 0) return { path: rawTarget.trim(), heading: null }
  const path = rawTarget.slice(0, hash).trim()
  const rawHeading = rawTarget
    .slice(hash + 1)
    .split('^')[0]
    .trim()
  return { path, heading: rawHeading ? safeDecodeFragment(rawHeading) : null }
}

export function sameNoteTargetForExport(
  rawTarget: string,
  currentPath: string,
  resolvePath: (path: string) => string | null,
): SameNoteExportTarget | null {
  const target = splitExportTarget(rawTarget)
  const isCurrentNote = target.path === '' || resolvePath(target.path) === currentPath
  return isCurrentNote ? { heading: target.heading } : null
}

export function exportHrefForSameNoteTarget(
  rawTarget: string,
  headings: ExportHeadingIndex,
  currentPath: string,
  resolvePath: (path: string) => string | null,
): string | null {
  const target = sameNoteTargetForExport(rawTarget, currentPath, resolvePath)
  if (!target) return null
  if (!target.heading) return `#${PDF_EXPORT_TOP_ID}`

  const textKey = normalizeExportHeading(target.heading)
  const id = headings.byText.get(textKey) ?? headings.bySlug.get(textKey)
  return id ? `#${id}` : null
}
