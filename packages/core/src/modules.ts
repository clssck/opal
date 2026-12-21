export const modules = [
  { id: 'canvas', name: 'Canvas', description: 'Create and edit Opal architecture boards.' },
  { id: 'diagrams', name: 'Diagrams', description: 'Render Mermaid diagrams in notes with Pele.' },
  {
    id: 'toolbar',
    name: 'Editing Toolbar',
    description: 'Show formatting, link and list controls above Markdown notes.',
  },
  {
    id: 'tables',
    name: 'Advanced Tables',
    description:
      'Navigate Markdown tables with Tab and Enter, format cells and calculate formulas.',
  },
  {
    id: 'dataview',
    name: 'Dataview',
    description:
      'Run inline queries and show live tables, lists, tasks and calendars. Note JavaScript stays off.',
  },
  {
    id: 'tasks',
    name: 'Tasks & Calendar',
    description:
      'Plan tasks across notes, save filters, reschedule recurring work and get reminders while the vault is open.',
  },
  {
    id: 'folders',
    name: 'Folder Notes & Templates',
    description:
      'Create project dashboards, apply templates to new notes and keep Waypoint indexes up to date.',
  },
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

export const WORD_COMPLETION_SOURCES = ['vault', 'note', 'off'] as const
export type WordCompletionSource = (typeof WORD_COMPLETION_SOURCES)[number]

export interface WritingSettings {
  wordCompletion: WordCompletionSource
  snippetsPath: string
}

export const DEFAULT_WRITING: WritingSettings = {
  wordCompletion: 'vault',
  snippetsPath: 'snippets.yaml',
}

export const CANVAS_EXTENSION = 'opalcanvas'

export function isCanvasPath(path: string): boolean {
  return path.toLowerCase().endsWith(`.${CANVAS_EXTENSION}`)
}
