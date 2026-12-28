import { convertExcalidraw } from '@opal/canvas-ui/excalidraw'
import { CANVAS_EXTENSION } from '@opal/core/modules'
import type { App, TFile } from 'obsidian'
import { createUniqueFile } from './vault'

export function isExcalidraw(app: App, file: TFile): boolean {
  const extension = file.extension.toLowerCase()
  if (extension === 'excalidraw') return true
  return (
    extension === 'md' &&
    app.metadataCache.getFileCache(file)?.frontmatter?.['excalidraw-plugin'] !== undefined
  )
}

/** Write a canvas copy beside the drawing. The drawing itself is only read. */
export async function copyExcalidraw(app: App, file: TFile) {
  const { source, missingImages } = convertExcalidraw(
    await app.vault.read(file),
    file.extension.toLowerCase() === 'md',
  )
  const title = file.basename.replace(/\.excalidraw$/i, '')
  const canvas = await createUniqueFile(
    app,
    file.parent?.path ?? '',
    title,
    CANVAS_EXTENSION,
    source,
  )
  return { canvas, missingImages }
}
