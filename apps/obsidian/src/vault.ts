import { CANVAS_EXTENSION } from '@opal/core/modules'
import { type App, normalizePath, Notice, type TFile } from 'obsidian'

export async function createCanvasFile(app: App, folder: string, title: string, source: string) {
  for (let suffix = 1; ; suffix++) {
    const stem = suffix === 1 ? title : `${title} ${suffix}`
    const path = normalizePath(`${folder}/${stem}.${CANVAS_EXTENSION}`)
    if (app.vault.getAbstractFileByPath(path)) continue
    try {
      return await app.vault.create(path, source)
    } catch (error) {
      // A simultaneous create can win between the lookup and the write.
      if (!app.vault.getAbstractFileByPath(path)) throw error
    }
  }
}

export function vaultActions(app: App, canvas: TFile) {
  const noteByPath = (path: string) => {
    const file = app.vault.getFileByPath(path)
    return file?.extension.toLowerCase() === 'md' ? file : undefined
  }

  return {
    listNotes: () =>
      app.vault
        .getMarkdownFiles()
        .map((file) => file.path)
        .sort(),
    async readNote(path: string) {
      const file = noteByPath(path)
      if (!file) throw new Error(`Markdown note not found: ${path}`)
      return app.vault.cachedRead(file)
    },
    openNote(path: string) {
      const file = noteByPath(path)
      if (!file) {
        new Notice(`Markdown note not found: ${path}`)
        return
      }
      void app.workspace
        .getLeaf('tab')
        .openFile(file, { active: true })
        .catch(() => {
          new Notice(`Could not open ${path}.`)
        })
    },
    async saveExport(name: string, blob: Blob) {
      if (!name || name === '.' || name === '..' || /[\\/:*?"<>|]/.test(name))
        throw new Error('Invalid export filename.')
      const data = await blob.arrayBuffer()
      for (;;) {
        const path = await app.fileManager.getAvailablePathForAttachment(name, canvas.path)
        try {
          await app.vault.createBinary(path, data)
          new Notice(`Export saved to ${path}.`)
          return
        } catch (error) {
          if (!app.vault.getAbstractFileByPath(path)) throw error
        }
      }
    },
  }
}
