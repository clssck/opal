import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { activeFormats, applyFormat, canFormat, type FormatAction } from '@opal/core/format'
import { canRunTable, runTable } from '@opal/core/tables'
import { toolbarGroups, toolbarIndex } from '@opal/core/toolbar'
import { type Component, createMemo, createSignal, Show } from 'solid-js'
import { buttonVariants } from '~/components/ui/buttonVariants'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import {
  Brackets,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Italic,
  LetterB,
  Link,
  List,
  ListChecks,
  ListOrdered,
  type LucideIcon,
  Minus,
  Plus,
  Quote,
  Sheet,
  Strikethrough,
} from '~/icons/lucide'
import { FONT_MAX, FONT_MIN } from '../settings'
import { notify, openTablePalette, setSetting, state } from '../store'
import './EditorToolbar.css'

const TOOL_BUTTON = `${buttonVariants({ variant: 'ghost', size: 'icon-sm' })} editor-toolbar-button`

type ToolId = FormatAction | 'table' | 'font-down' | 'font-up'
type ToolbarProps = { editorState: EditorState | undefined; getView: () => EditorView | undefined }

const formatIds = toolbarGroups.flatMap((group) => group.map(({ id }) => id))
const icons = {
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  bold: LetterB,
  italic: Italic,
  strike: Strikethrough,
  code: Code,
  highlight: Highlighter,
  bullet: List,
  numbered: ListOrdered,
  task: ListChecks,
  quote: Quote,
  link: Link,
  wikilink: Brackets,
  table: Sheet,
} satisfies Record<FormatAction | 'table', LucideIcon>

const ToolbarControls: Component<ToolbarProps> = (props) => {
  const [lastFocused, setLastFocused] = createSignal<ToolId>()
  const formats = createMemo(() => {
    const editorState = props.editorState
    return editorState ? activeFormats(editorState) : undefined
  })
  const editable = createMemo(() => {
    const editorState = props.editorState
    return (
      !!editorState &&
      !state.editorMutationFrozen &&
      !editorState.readOnly &&
      editorState.facet(EditorView.editable)
    )
  })

  const enabled = (id: ToolId) => {
    if (id === 'font-down') return state.settings.fontSize > FONT_MIN
    if (id === 'font-up') return state.settings.fontSize < FONT_MAX
    return editable() && (id !== 'table' || state.settings.modules.tables)
  }

  const tabStop = createMemo(() => {
    const last = lastFocused()
    if (last && enabled(last)) return last
    return formatIds.find(enabled) ?? (enabled('font-down') ? 'font-down' : 'font-up')
  })

  const onKeyDown = (event: KeyboardEvent & { currentTarget: HTMLDivElement }) => {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return

    const { key, currentTarget, target } = event
    if (key === 'Escape') {
      const view = props.getView()
      if (view) {
        event.preventDefault()
        event.stopPropagation()
        view.focus()
      }
      return
    }

    const direction = key === 'ArrowUp' ? 'ArrowLeft' : key === 'ArrowDown' ? 'ArrowRight' : key
    if (
      direction !== 'ArrowLeft' &&
      direction !== 'ArrowRight' &&
      direction !== 'Home' &&
      direction !== 'End'
    )
      return

    const buttons = currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
    const current = Array.prototype.indexOf.call(buttons, target)
    if (current < 0) return
    const next = toolbarIndex(direction, current, buttons.length)
    if (next < 0) return
    event.preventDefault()
    buttons[next].focus()
  }

  const trigger = (id: ToolId, event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (!enabled(id)) return
    if (id === 'font-down' || id === 'font-up') {
      const delta = id === 'font-down' ? -1 : 1
      const size = state.settings.fontSize + delta
      if (event.detail === 0 && (size === FONT_MIN || size === FONT_MAX)) {
        // Move keyboard focus before the current button becomes disabled.
        const other = id === 'font-down' ? 'button:last-child' : 'button:first-child'
        event.currentTarget.parentElement?.querySelector<HTMLButtonElement>(other)?.focus()
      }
      setSetting('fontSize', size)
      return
    }

    const view = props.getView()
    if (!view || !canFormat(view)) return
    if (id === 'table') {
      view.focus()
      if (canRunTable(view, 'insert')) runTable(view, 'insert', notify)
      else openTablePalette()
      return
    }

    const button = event.currentTarget
    const keepFocus = event.detail === 0 && button.ownerDocument.activeElement === button
    applyFormat(view, id)
    if (keepFocus && button.isConnected && !button.disabled) button.focus()
  }

  const pressed = (id: ToolId) => {
    // Standard links and tables are insert commands, not toggles.
    if (id === 'link' || id === 'table' || id === 'font-down' || id === 'font-up') return undefined
    return formats()?.has(id) ? 'true' : 'false'
  }

  const toolButton = (id: ToolId, label: string, Icon: LucideIcon) => (
    <Tooltip>
      <TooltipTrigger
        class={TOOL_BUTTON}
        aria-label={label}
        aria-pressed={pressed(id)}
        disabled={!enabled(id)}
        tabindex={tabStop() === id ? 0 : -1}
        onFocus={() => setLastFocused(id)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => trigger(id, event)}
      >
        <Icon size={16} />
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )

  return (
    <div class='editor-toolbar' role='toolbar' aria-label='Editing tools' onKeyDown={onKeyDown}>
      {toolbarGroups.map((group) => (
        <div class='editor-toolbar-group'>
          {group.map(({ id, label }) =>
            id === 'table' ? (
              <Show when={state.settings.modules.tables}>{toolButton(id, label, icons[id])}</Show>
            ) : (
              toolButton(id, label, icons[id])
            ),
          )}
        </div>
      ))}
      <div class='editor-toolbar-group'>
        {toolButton('font-down', 'Decrease font size', Minus)}
        <span class='editor-toolbar-size'>{state.settings.fontSize}</span>
        {toolButton('font-up', 'Increase font size', Plus)}
      </div>
    </div>
  )
}

export const EditorToolbar: Component<ToolbarProps> = (props) => (
  <Show when={state.settings.modules.toolbar}>
    <ToolbarControls editorState={props.editorState} getView={props.getView} />
  </Show>
)
