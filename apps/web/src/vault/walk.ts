import { CANVAS_EXTENSION, isCanvasPath } from '@opal/core/modules'
import type { DiscoveredEntry, DiscoveryEvent, DiscoveryOptions } from './adapter'

// Dot-prefixed names (.git, .obsidian, .trash, .opal, ...) are skipped wholesale;
// node_modules is the one non-dot dir worth ignoring.
export function isIgnoredName(name: string): boolean {
  return name.startsWith('.') || name === 'node_modules'
}

// Leading-dot files (".env") have no extension; only a dot past index 0 splits.
export function extOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

export function basenameOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

// Append a markdown extension unless the name already ends in .md (case-insensitive).
export function ensureMdExt(name: string): string {
  return /\.md$/i.test(name) ? name : `${name}.md`
}

export function ensureCanvasExt(name: string): string {
  return isCanvasPath(name) ? name : `${name}.${CANVAS_EXTENSION}`
}

// Vault path convention: '/'-joined, no leading slash, "" for root.
export function joinPath(prefix: string, name: string): string {
  return prefix ? `${prefix}/${name}` : name
}

export function parentPath(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? '' : path.slice(0, slash)
}

export function nameOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? path : path.slice(slash + 1)
}

const DIGIT_RUN = /^\d+$/

// Digit runs order by numeric value (leading zeros ignored), then by padding.
function compareDigitRuns(left: string, right: string): number {
  const normalizedLeft = left.replace(/^0+(?=\d)/, '')
  const normalizedRight = right.replace(/^0+(?=\d)/, '')
  if (normalizedLeft.length !== normalizedRight.length) {
    return normalizedLeft.length - normalizedRight.length
  }
  if (normalizedLeft !== normalizedRight) return normalizedLeft < normalizedRight ? -1 : 1
  return left.length - right.length
}

// Text runs order case-insensitively, with a case-sensitive tiebreak for stability.
function compareTextRuns(left: string, right: string): number {
  const foldedLeft = left.toLowerCase()
  const foldedRight = right.toLowerCase()
  if (foldedLeft !== foldedRight) return foldedLeft < foldedRight ? -1 : 1
  if (left !== right) return left < right ? -1 : 1
  return 0
}

export function compareNaturalNames(a: string, b: string): number {
  const left = a.match(/\d+|\D+/g) ?? [a]
  const right = b.match(/\d+|\D+/g) ?? [b]
  const length = Math.min(left.length, right.length)
  for (let index = 0; index < length; index++) {
    const leftPart = left[index] ?? ''
    const rightPart = right[index] ?? ''
    const order =
      DIGIT_RUN.test(leftPart) && DIGIT_RUN.test(rightPart)
        ? compareDigitRuns(leftPart, rightPart)
        : compareTextRuns(leftPart, rightPart)
    if (order !== 0) return order
  }
  return left.length - right.length
}

export function compareDiscoveredEntries(a: DiscoveredEntry, b: DiscoveredEntry): number {
  if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1
  return compareNaturalNames(a.name, b.name)
}

function abortIfRequested(signal?: AbortSignal): void {
  if (!signal?.aborted) return
  if (typeof signal.throwIfAborted === 'function') signal.throwIfAborted()
  throw new DOMException('Discovery aborted', 'AbortError')
}

async function directEntries(
  dir: FileSystemDirectoryHandle,
  parent: string,
  maxBufferedEntries: number,
  signal?: AbortSignal,
): Promise<DiscoveredEntry[]> {
  const entries: DiscoveredEntry[] = []
  for await (const handle of dir.values()) {
    abortIfRequested(signal)
    if (isIgnoredName(handle.name)) continue
    if (entries.length === maxBufferedEntries) {
      throw new RangeError(
        `Directory "${parent || '/'}" exceeds the deterministic discovery buffer limit of ${maxBufferedEntries}.`,
      )
    }
    entries.push({
      kind: handle.kind === 'directory' ? 'folder' : 'file',
      path: joinPath(parent, handle.name),
      name: handle.name,
      handle:
        handle.kind === 'directory'
          ? (handle as FileSystemDirectoryHandle)
          : (handle as FileSystemFileHandle),
    })
  }
  abortIfRequested(signal)
  entries.sort(compareDiscoveredEntries)
  return entries
}

/**
 * The canonical vault enumerator. Events are deterministic and every folder
 * entry is emitted before any event for that folder's children. Global direct-
 * child ordering requires one directory-wide sort before its first entries
 * batch; maxBufferedEntriesPerDirectory truthfully bounds that retained work.
 * Aborting is cooperative between browser filesystem operations.
 */
export async function* discover(
  root: FileSystemDirectoryHandle,
  options: DiscoveryOptions = {},
): AsyncGenerator<DiscoveryEvent> {
  const batchSize = options.batchSize ?? 256
  const maxBufferedEntries = options.maxBufferedEntriesPerDirectory ?? 100_000
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) {
    throw new RangeError('Discovery batchSize must be a positive integer.')
  }
  if (!Number.isSafeInteger(maxBufferedEntries) || maxBufferedEntries < 1) {
    throw new RangeError('Discovery maxBufferedEntriesPerDirectory must be a positive integer.')
  }
  abortIfRequested(options.signal)
  yield {
    type: 'root',
    root: { kind: 'folder', path: '', name: root.name || 'vault', children: [] },
    scanned: 0,
  }

  let scanned = 0
  async function* scan(
    directory: FileSystemDirectoryHandle,
    parent: string,
  ): AsyncGenerator<DiscoveryEvent> {
    const entries = await directEntries(directory, parent, maxBufferedEntries, options.signal)
    for (let offset = 0; offset < entries.length; offset += batchSize) {
      abortIfRequested(options.signal)
      const batch = entries.slice(offset, offset + batchSize)
      scanned += batch.length
      yield { type: 'entries', parentPath: parent, entries: batch, scanned }
    }
    for (const entry of entries) {
      if (entry.kind !== 'folder') continue
      abortIfRequested(options.signal)
      yield* scan(entry.handle as FileSystemDirectoryHandle, entry.path)
    }
  }

  yield* scan(root, '')
  abortIfRequested(options.signal)
  yield { type: 'complete', scanned }
}

// File-handle enumeration is a projection of discover(), never a second walk.
export async function* walkFiles(
  dir: FileSystemDirectoryHandle,
  prefix = '',
  options: DiscoveryOptions = {},
): AsyncGenerator<{ path: string; handle: FileSystemFileHandle }> {
  for await (const event of discover(dir, options)) {
    if (event.type !== 'entries') continue
    for (const entry of event.entries) {
      if (entry.kind !== 'file') continue
      yield {
        path: joinPath(prefix, entry.path),
        handle: entry.handle as FileSystemFileHandle,
      }
    }
  }
}

export async function resolveDir(
  root: FileSystemDirectoryHandle,
  path: string,
  create = false,
): Promise<FileSystemDirectoryHandle> {
  let dir = root
  for (const seg of path.split('/')) {
    if (!seg) continue
    dir = await dir.getDirectoryHandle(seg, { create })
  }
  return dir
}

export async function resolveFile(
  root: FileSystemDirectoryHandle,
  path: string,
  create = false,
  createParents = create,
): Promise<FileSystemFileHandle> {
  const dir = await resolveDir(root, parentPath(path), createParents)
  return dir.getFileHandle(nameOf(path), { create })
}
