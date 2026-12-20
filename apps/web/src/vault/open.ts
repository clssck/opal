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

/**
 * The folder picker closed without a folder. Chrome reports a user cancel and a
 * folder it refuses to expose (e.g. one it deems to contain system files) the
 * same way, so callers cannot tell the two apart.
 */
export class PickerClosedError extends Error {
  constructor() {
    super('No folder was opened.')
    this.name = 'PickerClosedError'
  }
}

export interface PickVaultOptions {
  /** Called once a folder is chosen, before Opal asks for permission to edit it. */
  onPicked?: (name: string) => void
}

// Show the OS folder picker for a real local vault, persist the handle, and
// return an adapter. Must be called from a user gesture.
export async function pickVault(options: PickVaultOptions = {}): Promise<VaultAdapter> {
  let handle: FileSystemDirectoryHandle
  try {
    handle = await window.showDirectoryPicker({ id: 'opal-vault', mode: 'readwrite' })
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw new PickerClosedError()
    throw error
  }
  options.onPicked?.(handle.name)
  if (!(await ensurePermission(handle, 'readwrite'))) {
    throw new Error(
      `Opal needs permission to edit “${handle.name}”. Open it again and allow editing.`,
    )
  }
  const prev = await loadVaultHandle()
  const reuse = prev && (await isSameFolder(handle, prev)) ? await loadVaultId() : undefined
  const vaultId = reuse ?? crypto.randomUUID()
  await saveVaultHandle(handle)
  await saveVaultId(vaultId)
  return new HandleAdapter(handle, 'fsa', handle.name, vaultId)
}

// Only decides whether the stored workspace and index carry over, so it must never
// block opening. Chrome can reject isSameEntry against a stale saved handle (seen on
// Windows as AbortError "The user aborted a request"); treat that as a different
// folder. pickVault then saves the new handle over the stale one.
async function isSameFolder(
  handle: FileSystemDirectoryHandle,
  prev: FileSystemDirectoryHandle,
): Promise<boolean> {
  try {
    return await handle.isSameEntry(prev)
  } catch {
    return false
  }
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
