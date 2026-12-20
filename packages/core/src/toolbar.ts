import type { FormatAction } from './format'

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

/** Roving focus is scoped to the enabled buttons in one editor pane. */
export function toolbarIndex(key: string, current: number, count: number): number {
  if (!count) return -1
  switch (key) {
    case 'Home':
      return 0
    case 'End':
      return count - 1
    case 'ArrowLeft':
      return (current + count - 1) % count
    case 'ArrowRight':
      return (current + 1) % count
    default:
      return -1
  }
}
