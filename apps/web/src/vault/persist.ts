import { del, get, set, update } from 'idb-keyval'
import type { MoveJournalV1 } from './adapter'

// FileSystemDirectoryHandle is structured-cloneable, so IndexedDB can persist
// it. This handle lives in the user's browser profile; Opal does not transmit it.
const HANDLE_KEY = 'opal:vault-handle'
const VAULT_ID_KEY = 'opal:vault-id'
const MOVE_JOURNAL_PREFIX = 'opal:move-journals:v1:'

export function moveJournalStorageKey(vaultId: string): string {
  return `${MOVE_JOURNAL_PREFIX}${encodeURIComponent(vaultId)}`
}

function isMoveJournalV1(value: unknown, vaultId: string): value is MoveJournalV1 {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<MoveJournalV1>
  const manifest = candidate.manifest as Partial<MoveJournalV1['manifest']> | undefined
  const phases: readonly string[] = [
    'preparing',
    'staging',
    'verifying-stage',
    'committing',
    'verifying-destination',
    'removing-source',
    'cleanup',
    'completed',
    'needs-recovery',
  ]
  return (
    candidate.version === 1 &&
    candidate.vaultId === vaultId &&
    (candidate.vaultKind === 'fsa' || candidate.vaultKind === 'opfs') &&
    typeof candidate.id === 'string' &&
    typeof candidate.from === 'string' &&
    typeof candidate.to === 'string' &&
    (candidate.stagePath === null || typeof candidate.stagePath === 'string') &&
    (candidate.mode === 'native' || candidate.mode === 'staged') &&
    typeof candidate.phase === 'string' &&
    phases.includes(candidate.phase) &&
    typeof candidate.createdAt === 'number' &&
    (manifest?.sourceKind === 'file' || manifest?.sourceKind === 'folder') &&
    Array.isArray(manifest.directories) &&
    manifest.directories.every((path) => typeof path === 'string') &&
    Array.isArray(manifest.files) &&
    manifest.files.every(
      (file: Partial<MoveJournalV1['manifest']['files'][number]> | null) =>
        !!file &&
        typeof file.path === 'string' &&
        typeof file.size === 'number' &&
        typeof file.mtimeMs === 'number' &&
        typeof file.digest === 'string',
    ) &&
    typeof manifest.bytes === 'number'
  )
}

function journalsFromStored(stored: unknown, vaultId: string): MoveJournalV1[] {
  if (!Array.isArray(stored)) return []
  return stored.filter((journal) => isMoveJournalV1(journal, vaultId))
}

export async function loadMoveJournals(vaultId: string): Promise<MoveJournalV1[]> {
  return journalsFromStored(await get<unknown>(moveJournalStorageKey(vaultId)), vaultId)
}

export function saveMoveJournal(journal: MoveJournalV1): Promise<void> {
  return update<unknown>(moveJournalStorageKey(journal.vaultId), (stored) => {
    const journals = journalsFromStored(stored, journal.vaultId)
    const index = journals.findIndex((existing) => existing.id === journal.id)
    if (index === -1) journals.push(journal)
    else journals[index] = journal
    return journals
  })
}

export function clearMoveJournal(vaultId: string, id: string): Promise<void> {
  return update<unknown>(moveJournalStorageKey(vaultId), (stored) =>
    journalsFromStored(stored, vaultId).filter((journal) => journal.id !== id),
  )
}

export function clearMoveJournals(vaultId: string): Promise<void> {
  return update<unknown>(moveJournalStorageKey(vaultId), () => [])
}

export async function saveVaultHandle(handle: FileSystemDirectoryHandle): Promise<void> {
  await set(HANDLE_KEY, handle)
}

export async function loadVaultHandle(): Promise<FileSystemDirectoryHandle | undefined> {
  return get<FileSystemDirectoryHandle>(HANDLE_KEY)
}

export async function loadVaultId(): Promise<string | undefined> {
  return get<string>(VAULT_ID_KEY)
}

export async function saveVaultId(id: string): Promise<void> {
  await set(VAULT_ID_KEY, id)
}

export async function clearPersistedVault(): Promise<void> {
  await Promise.all([del(HANDLE_KEY), del(VAULT_ID_KEY)])
}

export async function queryPermission(
  handle: FileSystemDirectoryHandle,
  mode: FileSystemPermissionMode = 'readwrite',
): Promise<PermissionState> {
  const opts: FileSystemHandlePermissionDescriptor = { mode }
  return handle.queryPermission(opts)
}

// requestPermission() must be called from a user gesture, so the UI gates a
// vault restore behind a click when permission isn't already granted.
export async function ensurePermission(
  handle: FileSystemDirectoryHandle,
  mode: FileSystemPermissionMode = 'readwrite',
): Promise<boolean> {
  const opts: FileSystemHandlePermissionDescriptor = { mode }
  if ((await handle.queryPermission(opts)) === 'granted') return true
  return (await handle.requestPermission(opts)) === 'granted'
}
