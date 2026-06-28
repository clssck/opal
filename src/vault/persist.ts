import { del, get, set } from 'idb-keyval'

// FileSystemDirectoryHandle is structured-cloneable, so IndexedDB can persist
// it. This handle lives in the user's browser profile; Opal does not transmit it.
const HANDLE_KEY = 'opal:vault-handle'
const VAULT_ID_KEY = 'opal:vault-id'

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
