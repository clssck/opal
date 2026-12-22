import type { EditorView } from '@codemirror/view'
import type { FormatAction } from './format'
import { isToolbarKey, toolbarIndex } from './toolbarNavigation'

export const focusToolbarCommand = {
  id: 'focus-editing-toolbar',
  name: 'Focus editing toolbar',
} as const

export const toolbarZoom = { min: 11, max: 28 } as const

/** A theme's inherited font size can start outside the toolbar's range. */
export function stepFontSize(px: number, delta: -1 | 1) {
  return Math.max(toolbarZoom.min, Math.min(toolbarZoom.max, px + delta))
}

interface ToolbarItem {
  id: FormatAction | 'table'
  label: string
  icon: string
}

/** Presentation order is shared; each host renders with its own Lucide controls. */
export const toolbarGroups = [
  [
    { id: 'h1', label: 'Heading 1', icon: 'heading-1' },
    { id: 'h2', label: 'Heading 2', icon: 'heading-2' },
    { id: 'h3', label: 'Heading 3', icon: 'heading-3' },
  ],
  [
    { id: 'bold', label: 'Bold', icon: 'bold' },
    { id: 'italic', label: 'Italic', icon: 'italic' },
    { id: 'strike', label: 'Strikethrough', icon: 'strikethrough' },
    { id: 'code', label: 'Inline code', icon: 'code' },
    { id: 'highlight', label: 'Highlight', icon: 'highlighter' },
  ],
  [
    { id: 'bullet', label: 'Bullet list', icon: 'list' },
    { id: 'numbered', label: 'Numbered list', icon: 'list-ordered' },
    { id: 'task', label: 'Task list', icon: 'list-checks' },
    { id: 'quote', label: 'Quote', icon: 'quote' },
  ],
  [
    { id: 'link', label: 'Link', icon: 'link' },
    { id: 'wikilink', label: 'Wikilink', icon: 'brackets' },
    { id: 'table', label: 'Table', icon: 'table' },
  ],
] as const satisfies readonly (readonly ToolbarItem[])[]

export function handleToolbarKey(
  event: KeyboardEvent,
  toolbar: HTMLElement,
  getView: () => EditorView | undefined,
) {
  if (!isToolbarKey(event)) return

  if (event.key === 'Escape') {
    const view = getView()
    if (!view) return
    event.preventDefault()
    event.stopPropagation()
    view.focus()
    return
  }
  if (!event.key.startsWith('Arrow') && event.key !== 'Home' && event.key !== 'End') return
  const buttons = toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
  const current = Array.prototype.indexOf.call(buttons, event.target)
  const next = toolbarIndex(event.key, current, buttons.length)
  if (next < 0) return
  event.preventDefault()
  event.stopPropagation()
  buttons[next].focus()
}
