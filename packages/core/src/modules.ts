export const modules = [
  { id: 'canvas', name: 'Canvas', description: 'Create and edit Opal architecture boards.' },
  { id: 'diagrams', name: 'Diagrams', description: 'Render Mermaid diagrams in notes with Pele.' },
  {
    id: 'toc',
    name: 'Table of contents',
    description: 'Build linked outlines from note headings.',
  },
] as const

export type ModuleId = (typeof modules)[number]['id']
export type ModuleSettings = Record<ModuleId, boolean>

/** A newly introduced module starts enabled, including in an older preferences file. */
export function readModules(value: unknown): ModuleSettings {
  const settings = {} as ModuleSettings
  for (const { id } of modules) {
    settings[id] = !(
      value &&
      typeof value === 'object' &&
      Object.hasOwn(value, id) &&
      Reflect.get(value, id) === false
    )
  }
  return settings
}

export const CANVAS_EXTENSION = 'opalcanvas'

export function isCanvasPath(path: string): boolean {
  return path.toLowerCase().endsWith(`.${CANVAS_EXTENSION}`)
}
