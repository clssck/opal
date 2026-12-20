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
const WAYPOINT_BEGIN_RE = /%%\s*Begin\s+Waypoint\s*%%/i
const WAYPOINT_END_RE = /%%\s*End\s+Waypoint\s*%%/i
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
function flagRe(): RegExp {
  return new RegExp(escapeRegExp(flag), 'i')
}

function isFolderNote(folder: WaypointFolder, file: WaypointFile): boolean {
  if (!folder.path) return file.path === 'index.md'
  return file.path === `${folder.path}/${folder.name}.md` || file.path === `${folder.path}/index.md`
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
      out.push(note ? `${indent}- **[[${note}|${entry.name}]]**` : `${indent}- **${entry.name}**`)
      // Recurse unless this child folder owns a waypoint — its own map covers it
      // (mirrors Obsidian Waypoint nesting; a plain folder note still recurses).
      if (!waypointFolders.has(entry.path)) appendChildren(entry, depth + 1, out, waypointFolders)
    } else if (entry.ext === 'md' && !isFolderNote(folder, entry)) {
      out.push(`${indent}- [[${entry.path.replace(/\.md$/i, '')}|${entry.basename}]]`)
    }
  }
}

// Path-with-alias links keep Waypoint maps deterministic even with duplicate
// basenames (resolveLink prefers an exact path match).
function folderNoteTarget(folder: WaypointFolder): string | null {
  for (const c of folder.children) {
    if (c.kind === 'file' && isFolderNote(folder, c)) return c.path.replace(/\.md$/i, '')
  }
  return null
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

export function hasWaypoint(content: string): boolean {
  return flagRe().test(content) || WAYPOINT_BEGIN_RE.test(content)
}

// Replace the existing Begin/End block, or the bare flag, with a freshly built
// block. Returns null if the note has no waypoint marker at all.
export function updateWaypointInContent(content: string, list: string): string | null {
  const block = `${WAYPOINT_BEGIN}\n${list}\n${WAYPOINT_END}`
  const bm = WAYPOINT_BEGIN_RE.exec(content)
  if (bm) {
    const after = content.slice(bm.index + bm[0].length)
    const em = WAYPOINT_END_RE.exec(after)
    if (em) {
      const endAt = bm.index + bm[0].length + em.index + em[0].length
      return content.slice(0, bm.index) + block + content.slice(endAt)
    }
  }
  const fm = flagRe().exec(content)
  if (fm) return content.slice(0, fm.index) + block + content.slice(fm.index + fm[0].length)
  return null
}
