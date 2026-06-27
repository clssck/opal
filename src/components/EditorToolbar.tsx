import { EditorView } from '@codemirror/view'
import {
  Bold,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  Link,
  List,
  Minus,
  Plus,
  Quote,
  Strikethrough,
} from 'lucide-solid'
import type { Component, JSX } from 'solid-js'
import { buttonVariants } from '~/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import { applyFormat, type FormatAction } from '../editor/format'
import { setSetting, state } from '../store'
import './EditorToolbar.css'

const FONT_MIN = 11
const FONT_MAX = 28

function activeView(): EditorView | null {
  const dom = document.querySelector<HTMLElement>('.editor-cm .cm-editor')
  return dom ? EditorView.findFromDOM(dom) : null
}

const ToolButton: Component<{ label: string; onTrigger: () => void; children: JSX.Element }> = (
  props,
) => (
  <Tooltip>
    <TooltipTrigger
      class={buttonVariants({ variant: 'ghost', size: 'icon' })}
      aria-label={props.label}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => props.onTrigger()}
    >
      {props.children}
    </TooltipTrigger>
    <TooltipContent>{props.label}</TooltipContent>
  </Tooltip>
)

export const EditorToolbar: Component = () => {
  const fmt = (action: FormatAction) => () => {
    const view = activeView()
    if (view) applyFormat(view, action)
  }

  const bumpFont = (delta: number) =>
    setSetting('fontSize', Math.min(FONT_MAX, Math.max(FONT_MIN, state.settings.fontSize + delta)))

  return (
    <div class="editor-toolbar">
      <div class="editor-toolbar-group">
        <ToolButton label="Heading 1" onTrigger={fmt('h1')}>
          <Heading1 size={16} />
        </ToolButton>
        <ToolButton label="Heading 2" onTrigger={fmt('h2')}>
          <Heading2 size={16} />
        </ToolButton>
        <ToolButton label="Heading 3" onTrigger={fmt('h3')}>
          <Heading3 size={16} />
        </ToolButton>
      </div>
      <div class="editor-toolbar-group">
        <ToolButton label="Bold" onTrigger={fmt('bold')}>
          <Bold size={16} />
        </ToolButton>
        <ToolButton label="Italic" onTrigger={fmt('italic')}>
          <Italic size={16} />
        </ToolButton>
        <ToolButton label="Strikethrough" onTrigger={fmt('strike')}>
          <Strikethrough size={16} />
        </ToolButton>
        <ToolButton label="Inline code" onTrigger={fmt('code')}>
          <Code size={16} />
        </ToolButton>
      </div>
      <div class="editor-toolbar-group">
        <ToolButton label="Bullet list" onTrigger={fmt('bullet')}>
          <List size={16} />
        </ToolButton>
        <ToolButton label="Quote" onTrigger={fmt('quote')}>
          <Quote size={16} />
        </ToolButton>
        <ToolButton label="Link" onTrigger={fmt('link')}>
          <Link size={16} />
        </ToolButton>
      </div>
      <div class="editor-toolbar-group">
        <ToolButton label="Decrease font size" onTrigger={() => bumpFont(-1)}>
          <Minus size={16} />
        </ToolButton>
        <span class="editor-toolbar-size">{state.settings.fontSize}</span>
        <ToolButton label="Increase font size" onTrigger={() => bumpFont(1)}>
          <Plus size={16} />
        </ToolButton>
      </div>
    </div>
  )
}
