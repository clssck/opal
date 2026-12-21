import type { EditorState } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import { activeFormats, applyFormat, canFormat, type FormatAction } from '@opal/core/format'
import { canRunTable, runTable } from '@opal/core/tables'
import { handleToolbarKey, stepFontSize, toolbarGroups } from '@opal/core/toolbar'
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
import { DEFAULT_SETTINGS, FONT_MAX, FONT_MIN } from '../settings'
import { notify, openTablePalette, setSetting, state } from '../store'
import './EditorToolbar.css'

const TOOL_BUTTON = `${buttonVariants({ variant: 'ghost', size: 'icon-sm' })} editor-toolbar-button`

type ToolId = FormatAction | 'table' | 'font-down' | 'font-reset' | 'font-up'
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
    if (id === 'font-reset') return true
    if (id === 'font-down') return state.settings.fontSize > FONT_MIN
    if (id === 'font-up') return state.settings.fontSize < FONT_MAX
    return editable() && (id !== 'table' || state.settings.modules.tables)
  }

  const tabStop = createMemo(() => {
    const last = lastFocused()
    if (last && enabled(last)) return last
    return formatIds.find(enabled) ?? (enabled('font-down') ? 'font-down' : 'font-reset')
  })

  const trigger = (id: ToolId, event: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    if (!enabled(id)) return
    const button = event.currentTarget
    const keepFocus = event.detail === 0 && button.ownerDocument.activeElement === button
    if (id === 'font-reset') {
      setSetting('fontSize', DEFAULT_SETTINGS.fontSize)
      return
    }
    if (id === 'font-down' || id === 'font-up') {
      const size = stepFontSize(state.settings.fontSize, id === 'font-down' ? -1 : 1)
      if (keepFocus && (size === FONT_MIN || size === FONT_MAX)) {
        // Move keyboard focus before the current button becomes disabled.
        button.parentElement?.querySelector<HTMLButtonElement>('.editor-toolbar-size')?.focus()
      }
      setSetting('fontSize', size)
      return
    }

    const view = props.getView()
    if (!view || !canFormat(view)) return
    if (id === 'table') {
      view.focus()
      if (!canRunTable(view, 'insert')) {
        openTablePalette()
        return
      }
      runTable(view, 'insert', notify)
    } else applyFormat(view, id)
    if (keepFocus && button.isConnected && !button.disabled) button.focus()
  }

  const pressed = (id: ToolId) => {
    // Standard links and tables are insert commands, not toggles.
    if (
      id === 'link' ||
      id === 'table' ||
      id === 'font-down' ||
      id === 'font-reset' ||
      id === 'font-up'
    )
      return undefined
    return formats()?.has(id) ? 'true' : 'false'
  }

  const toolButton = (id: ToolId, label: string, Icon?: LucideIcon) => (
    <Tooltip>
      <TooltipTrigger
        class={Icon ? TOOL_BUTTON : `${TOOL_BUTTON} editor-toolbar-size`}
        aria-label={label}
        aria-pressed={pressed(id)}
        disabled={!enabled(id)}
        tabindex={tabStop() === id ? 0 : -1}
        onFocus={() => setLastFocused(id)}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => trigger(id, event)}
      >
        {Icon ? <Icon size={16} /> : state.settings.fontSize}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )

  return (
    <div
      class='editor-toolbar'
      role='toolbar'
      aria-label='Editing tools'
      onKeyDown={(event) => handleToolbarKey(event, event.currentTarget, props.getView)}
    >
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
        {toolButton('font-reset', 'Reset font size')}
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
