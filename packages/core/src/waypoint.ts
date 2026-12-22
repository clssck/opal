import MarkdownIt from 'markdown-it'
import { maskInlineCode } from './markdownLines'
import { waypointCandidateForPath } from './waypointMembership'

interface WaypointFile {
  kind: 'file'
  path: string
  basename: string
  ext: string
}

export interface WaypointFolder {
  kind: 'folder'
  path: string
  name: string
  children: readonly (WaypointFolder | WaypointFile)[]
}

// Waypoint (the Obsidian community plugin): a `%% Waypoint %%` marker in a folder
// note expands into a nested, auto-maintained link map of that folder's contents,
// written between Begin/End markers. We regenerate it on demand and on vault changes.

let flag = '%% Waypoint %%'
export function setWaypointFlag(f: string): void {
  const t = f.trim()
  if (t) flag = t
}
export function getWaypointFlag(): string {
  return flag
}
export const WAYPOINT_BEGIN = '%% Begin Waypoint %%'
export const WAYPOINT_END = '%% End Waypoint %%'

function markdownLabel(label: string): string {
  return label.replace(/\p{Cc}/gu, ' ').replace(/[\\`*_~![\]<>&%]/g, '\\$&')
}

const WIKI_UNSAFE = /[[\]|#^%\\\p{Cc}]/u
function waypointLink(path: string, label: string): string {
  const target = path.replace(/\.md$/i, '')
  if (target === target.trim() && !WIKI_UNSAFE.test(target) && !WIKI_UNSAFE.test(label)) {
    return `[[${target}|${label}]]`
  }
  // Wiki syntax has no portable escapes for its delimiters. Use a standard
  // vault-relative link whose URL decodes to the exact filename, including .md.
  const destination = encodeURIComponent(path).replace(/%2F|[!'()*]/g, (char) =>
    char === '%2F' ? '/' : `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `[${markdownLabel(label)}](${destination})`
}

function appendChildren(
  folder: WaypointFolder,
  depth: number,
  out: string[],
  waypointFolders: ReadonlySet<string>,
): void {
  const indent = '\t'.repeat(depth)
  for (const entry of folder.children) {
    if (entry.kind === 'folder') {
      const note = folderNoteTarget(entry)
      const label = note ? waypointLink(note, entry.name) : markdownLabel(entry.name)
      out.push(`${indent}- **${label}**`)
      // Recurse unless this child folder owns a waypoint — its own map covers it
      // (mirrors Obsidian Waypoint nesting; a plain folder note still recurses).
      if (!waypointFolders.has(entry.path)) appendChildren(entry, depth + 1, out, waypointFolders)
    } else if (
      entry.ext === 'md' &&
      waypointCandidateForPath(entry.path)?.folderPath !== folder.path
    ) {
      out.push(`${indent}- ${waypointLink(entry.path, entry.basename)}`)
    }
  }
}

function folderNoteTarget(folder: WaypointFolder): string | null {
  let index: string | null = null
  for (const child of folder.children) {
    if (child.kind !== 'file') continue
    const candidate = waypointCandidateForPath(child.path)
    if (candidate?.folderPath !== folder.path) continue
    if (candidate.priority === 'named-note') return child.path
    index = child.path
  }
  return index
}

// Nested wikilink list of a folder's contents (folders bold + linked to their
// folder note; the folder's own note is omitted, it's the host of the waypoint).
export function generateWaypointList(
  folder: WaypointFolder,
  waypointFolders: ReadonlySet<string> = new Set(),
): string {
  const out: string[] = []
  appendChildren(folder, 0, out, waypointFolders)
  return out.length > 0 ? out.join('\n') : '_(empty)_'
}

interface MarkerRange {
  start: number
  end: number
}

const markdown = new MarkdownIt({ html: true })
const INLINE_HTML_CODE = /<!--[\s\S]*?(?:-->|$)|<(code|pre)(?=[\s>])[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi

// Protect code and HTML using Markdown block boundaries, then check the source
// of candidate lines (inline backticks can span more than one line).
function waypointRange(content: string): MarkerRange | null {
  const escapedFlag = flag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\r\n]/g, '(?!)')
  const markers = new RegExp(
    `^( {0,3})(?:%%[ \\t]*(Begin|End)[ \\t]+Waypoint[ \\t]*%%|${escapedFlag})[ \\t]*\\r?$`,
    'gim',
  )
  let base = content.startsWith('\uFEFF') ? 1 : 0
  if (/^\uFEFF?---[ \t]*\r?\n/.test(content)) {
    const close = /\n(?:---|\.\.\.)[ \t]*(?=\r?\n|$)/.exec(content)
    if (!close) return null
    base = close.index + close[0].length
  }
  const body = content.slice(base)
  let match = markers.exec(body)
  if (!match) return null
  const offsets = [0]
  for (let i = body.indexOf('\n'); i !== -1; i = body.indexOf('\n', i + 1)) offsets.push(i + 1)
  let begin = -1
  let block: MarkerRange | null = null
  let single: MarkerRange | null = null
  let commentOpen = false
  for (const { type, map } of markdown.parse(body, {})) {
    if (!match) break
    if (!map || (type !== 'inline' && type !== 'html_block')) continue
    const start = offsets[map[0]]
    const end = offsets[map[1]] ?? body.length
    while (match && match.index < start) match = markers.exec(body)
    if (!match) break
    const source = body.slice(start, end)
    const masked =
      type === 'inline'
        ? maskInlineCode(source).replace(INLINE_HTML_CODE, (span) => ' '.repeat(span.length))
        : source
    let delimiter = type === 'inline' ? masked.indexOf('%%') : -1
    while (true) {
      const candidate = match && match.index < end ? match : null
      const markerStart = candidate ? candidate.index + candidate[1].length : end
      if (delimiter !== -1 && start + delimiter < markerStart) {
        commentOpen = !commentOpen
        delimiter = masked.indexOf('%%', delimiter + 2)
        continue
      }
      if (!candidate) break
      match = markers.exec(body)
      const marker = candidate[2]?.toLowerCase()
      const markerEnd = candidate.index + candidate[0].trimEnd().length
      // A one-line custom HTML comment can itself be the flag, but markers
      // within a multiline HTML comment or raw code block are examples.
      if (
        commentOpen ||
        (type === 'html_block' && (map[1] !== map[0] + 1 || candidate.index !== start)) ||
        !masked.slice(markerStart - start, markerEnd - start).trim()
      ) {
        continue
      }
      if (marker === 'begin') {
        if (begin !== -1) return null
        begin = markerStart
      } else if (marker === 'end') {
        if (begin === -1) return null
        block ??= { start: base + begin, end: base + markerEnd }
        begin = -1
      } else {
        if (begin !== -1) return null
        single ??= { start: base + markerStart, end: base + markerEnd }
      }
    }
  }
  return begin !== -1 ? null : (block ?? single)
}

export function hasWaypoint(content: string): boolean {
  return waypointRange(content) !== null
}

export function updateWaypointInContent(content: string, list: string): string | null {
  const range = waypointRange(content)
  if (!range) return null
  const nextBreak = content.indexOf('\n', range.start)
  const lineBreak = nextBreak === -1 ? content.indexOf('\n') : nextBreak
  const newline = content[lineBreak - 1] === '\r' ? '\r\n' : '\n'
  const block = [WAYPOINT_BEGIN, list.replace(/\r?\n/g, newline), WAYPOINT_END].join(newline)
  return content.slice(0, range.start) + block + content.slice(range.end)
}
