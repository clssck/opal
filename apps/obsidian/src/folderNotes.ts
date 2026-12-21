import { folderHome, projectHome } from '@opal/core/project'
import type { TFolder, Vault } from 'obsidian'

export function folderPath(folder: TFolder) {
  return folder.isRoot() ? '' : folder.path
}

export function folderNote(vault: Vault, folder: TFolder) {
  const path = folderPath(folder)
  if (!path) return vault.getFileByPath('index.md')
  return vault.getFileByPath(`${path}/${folder.name}.md`) ?? vault.getFileByPath(`${path}/index.md`)
}

// Only take over plain title clicks when there's a note to open. Obsidian
// retains disclosure, multi-select, inline rename and all ordinary folders.
export function explorerNote(vault: Vault, event: MouseEvent) {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return
  const target = event.target as HTMLElement | null
  if (typeof target?.closest !== 'function') return
  const row = target.closest<HTMLElement>(
    '[data-type="file-explorer"] .nav-folder-title[data-path]',
  )
  if (
    !row ||
    target.isContentEditable ||
    target.closest(
      '.collapse-icon, .tree-item-icon, .nav-folder-collapse-indicator, button, input, [contenteditable="true"]',
    )
  )
    return
  if (target !== row && !target.closest('.nav-folder-title-content')) return
  const folder = row.dataset.path && vault.getFolderByPath(row.dataset.path)
  if (folder) return folderNote(vault, folder)
}

export function childPath(vault: Vault, folder: TFolder, name: string, note = false) {
  const stem = (note ? name.trim().replace(/\.md$/i, '') : name).trim()
  if (!stem || stem.startsWith('.') || stem.endsWith('.') || /[\\/:*?"<>|\p{Cc}]/u.test(stem))
    throw new Error('Choose a valid name without path separators or special characters.')
  const parent = folderPath(folder)
  const path = `${parent ? `${parent}/` : ''}${stem}${note ? '.md' : ''}`
  if (vault.getAbstractFileByPath(path)) throw new Error(`${path} already exists.`)
  return path
}

export function currentFolder(vault: Vault, folder: TFolder, path: string) {
  return (
    (path ? vault.getFolderByPath(path) : vault.getRoot()) === folder && folderPath(folder) === path
  )
}

export async function ensureFolderNote(vault: Vault, folder: TFolder, project: boolean) {
  const path = folderPath(folder)
  if (!currentFolder(vault, folder, path)) throw new Error('This folder no longer exists.')
  const existing = folderNote(vault, folder)
  if (existing) return existing
  try {
    return await vault.create(
      path ? `${path}/${folder.name}.md` : 'index.md',
      project ? projectHome(path) : folderHome(path),
    )
  } catch (error) {
    // A second click, another window or a sync tool can create the note between
    // the lookup and the write; open that note and never replace or fail on it.
    const winner = folderNote(vault, folder)
    if (winner) return winner
    throw error
  }
}
