import type { DvPage } from '@opal/core/dataview'
import { dataviewPath, parseCsvPage } from '@opal/core/metadata'
import type { Database } from '@sqlite.org/sqlite-wasm'
import { resolveFile } from '../../vault/walk'

const READ_CHUNK = 12

/** Refresh only CSVs named by an indexed DQL source, never ordinary notes or assets. */
export async function csvSnapshots(
  db: Database,
  root: FileSystemDirectoryHandle,
  sources: string[][],
  isCurrent: () => boolean,
): Promise<DvPage[]> {
  const checked = new Map<string, Promise<DvPage | null>>()
  const loaded = new Map<string, DvPage>()
  async function resolve(paths: string[]): Promise<void> {
    for (const path of paths) {
      if (!isCurrent()) return
      let snapshot = checked.get(path)
      if (!snapshot) {
        snapshot = readSnapshot(db, root, path, isCurrent)
        checked.set(path, snapshot)
      }
      const page = await snapshot
      if (!page) continue
      loaded.set(path, page)
      return
    }
  }
  for (let i = 0; i < sources.length && isCurrent(); i += READ_CHUNK) {
    await Promise.all(sources.slice(i, i + READ_CHUNK).map(resolve))
  }
  if (!isCurrent()) return []

  // Missing files and no-longer-referenced snapshots are not visible to DQL.
  const stale: string[] = []
  for (const { path } of db.selectObjects('SELECT path FROM csv_snapshots')) {
    if (typeof path === 'string' && !loaded.has(path)) stale.push(path)
  }
  if (stale.length) {
    const remove = db.prepare('DELETE FROM csv_snapshots WHERE path = ?')
    try {
      for (const path of stale) remove.bind([path]).stepReset()
    } finally {
      remove.finalize()
    }
  }
  return [...loaded.values()]
}

async function readSnapshot(
  db: Database,
  root: FileSystemDirectoryHandle,
  path: string,
  isCurrent: () => boolean,
): Promise<DvPage | null> {
  let file: File
  try {
    file = await (await resolveFile(root, path)).getFile()
  } catch {
    return null
  }
  if (!isCurrent()) return null
  const mtime = file.lastModified
  const size = file.size
  const [stored] = db.selectObjects('SELECT mtime, size, data FROM csv_snapshots WHERE path = ?', [
    path,
  ])
  if (stored?.mtime === mtime && stored.size === size && typeof stored.data === 'string') {
    const csv = JSON.parse(stored.data) as DvPage['csv']
    return { ...dataviewPath(path), tags: [], fields: {}, tasks: [], csv, mtime, size }
  }
  let content: string
  try {
    content = await file.text()
  } catch {
    return null
  }
  if (!isCurrent()) return null
  const page = parseCsvPage(path, content)
  db.exec({
    sql: `INSERT INTO csv_snapshots(path, mtime, size, data) VALUES (?, ?, ?, ?)
          ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, data = excluded.data`,
    bind: [path, mtime, size, JSON.stringify(page.csv)],
  })
  return { ...page, mtime, size }
}
