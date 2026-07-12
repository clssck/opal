import type { VaultAdapter } from './adapter'
import { DEMO_NOTES, DEMO_VAULT_DIR, DEMO_VAULT_ID } from './demo'
import { HandleAdapter } from './handleAdapter'
import {
  ensurePermission,
  loadVaultHandle,
  loadVaultId,
  queryPermission,
  saveVaultHandle,
  saveVaultId,
} from './persist'
import { resolveFile } from './walk'

// Show the OS folder picker for a real local vault, persist the handle, and
// return an adapter. Must be called from a user gesture.
export async function pickVault(): Promise<VaultAdapter> {
  const handle = await window.showDirectoryPicker({ id: 'opal-vault', mode: 'readwrite' })
  await ensurePermission(handle, 'readwrite')
  const prev = await loadVaultHandle()
  const reuse = prev && (await handle.isSameEntry(prev)) ? await loadVaultId() : undefined
  const vaultId = reuse ?? crypto.randomUUID()
  await saveVaultHandle(handle)
  await saveVaultId(vaultId)
  return new HandleAdapter(handle, 'fsa', handle.name, vaultId)
}

export interface RestorableVault {
  handle: FileSystemDirectoryHandle
  name: string
  /** True when reopening will prompt for permission (needs a user gesture). */
  needsPermission: boolean
}

// Surfaced on the start screen as a one-click "Reopen <vault>".
export async function findRestorableVault(): Promise<RestorableVault | null> {
  const handle = await loadVaultHandle()
  if (!handle) return null
  return {
    handle,
    name: handle.name,
    needsPermission: (await queryPermission(handle, 'readwrite')) !== 'granted',
  }
}

export async function restoreVault(
  handle: FileSystemDirectoryHandle,
): Promise<VaultAdapter | null> {
  if (!(await ensurePermission(handle, 'readwrite'))) return null
  let vaultId = await loadVaultId()
  if (!vaultId) {
    vaultId = crypto.randomUUID()
    await saveVaultId(vaultId)
  }
  await saveVaultHandle(handle)
  return new HandleAdapter(handle, 'fsa', handle.name, vaultId)
}

export interface OpenDemoVaultOptions {
  /**
   * Delete only Opal's sandboxed demo directory before seeding it again.
   * Other OPFS data and any File System Access vault are outside this boundary.
   */
  reset?: boolean
}

// Sandboxed OPFS vault, seeded on first use. Reset is explicit because ordinary
// opens preserve a user's demo edits; the reset path removes only DEMO_VAULT_DIR.
export async function openDemoVault(options: OpenDemoVaultOptions = {}): Promise<VaultAdapter> {
  const opfsRoot = await navigator.storage.getDirectory()
  if (options.reset) await removeDemoDirectory(opfsRoot)
  const dir = await opfsRoot.getDirectoryHandle(DEMO_VAULT_DIR, { create: true })
  if (await isEmpty(dir)) await seedDemoVault(dir)
  return new HandleAdapter(dir, 'opfs', 'Demo Vault', DEMO_VAULT_ID)
}

async function removeDemoDirectory(opfsRoot: FileSystemDirectoryHandle): Promise<void> {
  try {
    await opfsRoot.removeEntry(DEMO_VAULT_DIR, { recursive: true })
  } catch (error) {
    if (!(error instanceof DOMException && error.name === 'NotFoundError')) throw error
  }
}

async function seedDemoVault(dir: FileSystemDirectoryHandle): Promise<void> {
  for (const note of DEMO_NOTES) {
    const handle = await resolveFile(dir, note.path, true)
    const writable = await handle.createWritable()
    await writable.write(note.content)
    await writable.close()
  }
}

async function isEmpty(dir: FileSystemDirectoryHandle): Promise<boolean> {
  const first = await dir.keys().next()
  return first.done === true
}
