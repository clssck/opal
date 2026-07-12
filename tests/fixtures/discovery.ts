import type { DiscoveredEntry, DiscoveryEvent } from '../../src/vault/adapter'

export interface SyntheticDiscoveryOptions {
  folders: number
  filesPerFolder: number
  batchSize?: number
}

const directoryHandle = {} as FileSystemDirectoryHandle
const fileHandle = {} as FileSystemFileHandle

export function syntheticDiscoveryEvents({
  folders,
  filesPerFolder,
  batchSize = 256,
}: SyntheticDiscoveryOptions): DiscoveryEvent[] {
  if (folders < 0 || filesPerFolder < 0 || batchSize < 1) {
    throw new RangeError(
      'Synthetic discovery dimensions must be non-negative and batchSize positive.',
    )
  }
  const events: DiscoveryEvent[] = [
    {
      type: 'root',
      root: { kind: 'folder', path: '', name: 'synthetic', children: [] },
      scanned: 0,
    },
  ]
  let scanned = 0
  const folderEntries: DiscoveredEntry[] = Array.from({ length: folders }, (_, index) => {
    const name = `folder-${index.toString().padStart(5, '0')}`
    return { kind: 'folder', path: name, name, handle: directoryHandle }
  })
  for (let offset = 0; offset < folderEntries.length; offset += batchSize) {
    const entries = folderEntries.slice(offset, offset + batchSize)
    scanned += entries.length
    events.push({ type: 'entries', parentPath: '', entries, scanned })
  }
  for (const folder of folderEntries) {
    const entries: DiscoveredEntry[] = Array.from({ length: filesPerFolder }, (_, index) => {
      const name = `note-${index.toString().padStart(5, '0')}.md`
      return {
        kind: 'file',
        path: `${folder.path}/${name}`,
        name,
        handle: fileHandle,
      }
    })
    for (let offset = 0; offset < entries.length; offset += batchSize) {
      const batch = entries.slice(offset, offset + batchSize)
      scanned += batch.length
      events.push({ type: 'entries', parentPath: folder.path, entries: batch, scanned })
    }
  }
  events.push({ type: 'complete', scanned })
  return events
}
