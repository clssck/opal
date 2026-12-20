import { EditorView } from '@codemirror/view'
import { canRunTable, runTable } from '@opal/core/tables'
import type { JSX } from '@solidjs/web'
import { type Component, Show } from 'solid-js'
import { buttonVariants } from '~/components/ui/buttonVariants'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import {
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  LetterB as Bold,
  Link,
  List,
  Minus,
  Plus,
  Quote,
  Sheet,
  Strikethrough,
} from '~/icons/lucide'
import { applyFormat, type FormatAction } from '../editor/format'
import { notify, openTablePalette, setSetting, state } from '../store'
import './EditorToolbar.css'

const FONT_MIN = 11
const FONT_MAX = 28

function activeView(): EditorView | null {
  const dom = document.querySelector<HTMLElement>('.editor-cm .cm-editor')
  return dom ? EditorView.findFromDOM(dom) : null
}

const ToolButton: Component<{
  label: string
  disabled?: boolean
  onTrigger: () => void
  children: JSX.Element
}> = (props) => (
  <Tooltip>
    <TooltipTrigger
      class={buttonVariants({ variant: 'ghost', size: 'icon' })}
      aria-label={props.label}
      disabled={props.disabled}
      onMouseDown={(event: MouseEvent) => event.preventDefault()}
      onClick={() => props.onTrigger()}
    >
      {props.children}
    </TooltipTrigger>
    <TooltipContent>{props.label}</TooltipContent>
  </Tooltip>
)

export const EditorToolbar: Component<{ getView?: () => EditorView | undefined }> = (props) => {
  const fmt = (action: FormatAction) => () => {
    const view = props.getView?.() ?? activeView()
    if (view) applyFormat(view, action)
  }

  const table = () => {
    const view = props.getView?.()
    if (
      !view ||
      !view.state.facet(EditorView.editable) ||
      view.state.readOnly ||
      view.composing ||
      !state.settings.modules.tables ||
      state.editorMutationFrozen
    )
      return

    view.focus()
    if (canRunTable(view, 'insert')) runTable(view, 'insert', notify)
    else openTablePalette()
  }

  const bumpFont = (delta: number) =>
    setSetting('fontSize', Math.min(FONT_MAX, Math.max(FONT_MIN, state.settings.fontSize + delta)))

  return (
    <div class='editor-toolbar'>
      <div class='editor-toolbar-group'>
        <ToolButton label='Heading 1' disabled={state.editorMutationFrozen} onTrigger={fmt('h1')}>
          <Heading1 size={16} />
        </ToolButton>
        <ToolButton label='Heading 2' disabled={state.editorMutationFrozen} onTrigger={fmt('h2')}>
          <Heading2 size={16} />
        </ToolButton>
        <ToolButton label='Heading 3' disabled={state.editorMutationFrozen} onTrigger={fmt('h3')}>
          <Heading3 size={16} />
        </ToolButton>
      </div>
      <div class='editor-toolbar-group'>
        <ToolButton label='Bold' disabled={state.editorMutationFrozen} onTrigger={fmt('bold')}>
          <Bold size={16} />
        </ToolButton>
        <ToolButton label='Italic' disabled={state.editorMutationFrozen} onTrigger={fmt('italic')}>
          <Italic size={16} />
        </ToolButton>
        <ToolButton
          label='Strikethrough'
          disabled={state.editorMutationFrozen}
          onTrigger={fmt('strike')}
        >
          <Strikethrough size={16} />
        </ToolButton>
        <ToolButton
          label='Inline code'
          disabled={state.editorMutationFrozen}
          onTrigger={fmt('code')}
        >
          <Code size={16} />
        </ToolButton>
      </div>
      <div class='editor-toolbar-group'>
        <ToolButton
          label='Bullet list'
          disabled={state.editorMutationFrozen}
          onTrigger={fmt('bullet')}
        >
          <List size={16} />
        </ToolButton>
        <ToolButton label='Quote' disabled={state.editorMutationFrozen} onTrigger={fmt('quote')}>
          <Quote size={16} />
        </ToolButton>
        <ToolButton label='Link' disabled={state.editorMutationFrozen} onTrigger={fmt('link')}>
          <Link size={16} />
        </ToolButton>
        <Show when={state.settings.modules.tables}>
          <ToolButton label='Table' disabled={state.editorMutationFrozen} onTrigger={table}>
            <Sheet size={16} />
          </ToolButton>
        </Show>
      </div>
      <div class='editor-toolbar-group'>
        <ToolButton label='Decrease font size' onTrigger={() => bumpFont(-1)}>
          <Minus size={16} />
        </ToolButton>
        <span class='editor-toolbar-size'>{state.settings.fontSize}</span>
        <ToolButton label='Increase font size' onTrigger={() => bumpFont(1)}>
          <Plus size={16} />
        </ToolButton>
      </div>
    </div>
  )
}
