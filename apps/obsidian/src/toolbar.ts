import { EditorState, type Extension } from '@codemirror/state'
import { EditorView, type Panel, showPanel } from '@codemirror/view'
import { activeFormats, applyFormat, type FormatAction } from '@opal/core/format'
import type { ModuleSettings } from '@opal/core/modules'
import {
  focusToolbarCommand,
  handleToolbarKey,
  stepFontSize,
  toolbarGroups,
  toolbarZoom,
} from '@opal/core/toolbar'
import { makeFragment } from '@opal/dom'
import {
  editorEditorField,
  editorInfoField,
  MarkdownView,
  type Plugin,
  setIcon,
  setTooltip,
} from 'obsidian'
import { editableFile, hasVisibleSource } from './editor'
import { tableTools } from './tables'

function toolbar(view: EditorView, plugin: Plugin, tables: boolean): Panel {
  const doc = view.dom.ownerDocument
  const dom = makeFragment(doc).createDiv('opal-editing-toolbar')
  let panels: HTMLElement | null = null
  dom.setAttribute('role', 'toolbar')
  dom.setAttribute('aria-label', 'Editing toolbar')
  const toggles = new Map<FormatAction, HTMLButtonElement>()
  const buttons: HTMLButtonElement[] = []

  function button(group: HTMLElement, label: string, icon: string, run: () => void) {
    const control = group.createEl('button', { cls: 'clickable-icon', type: 'button' })
    control.tabIndex = buttons.length ? -1 : 0
    control.setAttribute('aria-label', label)
    setTooltip(control, label)
    if (icon) setIcon(control, icon)
    control.addEventListener('focus', () => tabStop(control))
    control.addEventListener('mousedown', (event) => event.preventDefault())
    control.addEventListener('click', (event) => {
      const keyboard = event.detail === 0 && doc.activeElement === control
      run()
      if (keyboard && doc.activeElement === view.contentDOM && !control.disabled) control.focus()
    })
    buttons.push(control)
    return control
  }

  for (const items of toolbarGroups) {
    const group = dom.createDiv('opal-toolbar-group')
    for (const { id, label, icon } of items) {
      if (id === 'table' && !tables) continue
      const control = button(group, label, icon, () => {
        if (!editableFile(view) || !hasVisibleSource(view)) return
        if (id === 'table') tableTools(plugin, view, control)
        else applyFormat(view, id)
      })
      if (id !== 'table' && id !== 'link') toggles.set(id, control)
    }
  }

  // Pane-local zoom never writes Obsidian's global Appearance preferences.
  const formatButtons = buttons.length
  const sizeGroup = dom.createDiv('opal-toolbar-group')
  const smaller = button(sizeGroup, 'Decrease font size', 'minus', () => resize(-1))
  const size = button(sizeGroup, 'Reset font size', '', () => resize(0))
  const larger = button(sizeGroup, 'Increase font size', 'plus', () => resize(1))
  const measure = {
    read: () => Math.round(parseFloat(getComputedStyle(view.contentDOM).fontSize)),
    write: (px: number) => {
      size.textContent = String(px)
      const limit = px <= toolbarZoom.min ? smaller : px >= toolbarZoom.max ? larger : null
      if (limit) {
        const focused = doc.activeElement === limit
        if (focused || limit.tabIndex === 0) tabStop(size)
        if (focused) size.focus()
      }
      smaller.disabled = limit === smaller
      larger.disabled = limit === larger
    },
  }
  function resize(delta: -1 | 0 | 1) {
    if (delta) {
      const px = stepFontSize(measure.read(), delta)
      view.scrollDOM.style.setProperty('--opal-note-size', `${px}px`)
    } else view.scrollDOM.style.removeProperty('--opal-note-size')
    view.scrollDOM.classList.toggle('opal-zoom', delta !== 0)
    view.requestMeasure(measure)
    view.focus()
  }

  function tabStop(target: HTMLButtonElement) {
    for (const item of buttons) item.tabIndex = item === target ? 0 : -1
  }
  dom.addEventListener('keydown', (event) => handleToolbarKey(event, dom, () => view))

  // Embedded editors (notably Live Preview table cells) own a different
  // selection. Never apply a button to the old caret underneath them.
  function focusChanged(event: FocusEvent) {
    const source = event.target === view.contentDOM
    for (let i = 0; i < formatButtons; i++) buttons[i].disabled = !source
    if (!source && buttons.some((item) => item.disabled && item.tabIndex === 0)) tabStop(size)
  }

  function refresh() {
    const active = activeFormats(view.state)
    for (const [id, control] of toggles) {
      const pressed = String(active.has(id))
      if (control.getAttribute('aria-pressed') !== pressed)
        control.setAttribute('aria-pressed', pressed)
    }
  }
  return {
    dom,
    top: true,
    mount() {
      panels = dom.parentElement
      panels?.classList.add('opal-toolbar-panels')
      view.scrollDOM.addEventListener('focusin', focusChanged)
      refresh()
      view.requestMeasure(measure)
    },
    update(update) {
      if (update.selectionSet || update.docChanged) refresh()
      if (update.geometryChanged) view.requestMeasure(measure)
    },
    destroy() {
      panels?.classList.remove('opal-toolbar-panels')
      view.scrollDOM.removeEventListener('focusin', focusChanged)
      view.scrollDOM.classList.remove('opal-zoom')
      view.scrollDOM.style.removeProperty('--opal-note-size')
    },
  }
}

export function registerToolbar(plugin: Plugin, settings: () => ModuleSettings) {
  // Register one mutable extension list, as required by Workspace.updateOptions.
  // A panel belongs to its own Markdown editor, including detached windows.
  const extensions: Extension[] = []
  function configure() {
    extensions.length = 0
    const { toolbar: enabled, tables } = settings()
    if (!enabled) return
    const create = (view: EditorView) => toolbar(view, plugin, tables)
    extensions.push(
      showPanel.compute(
        [editorInfoField, editorEditorField, EditorView.editable, EditorState.readOnly],
        (state) => {
          const owner = state.field(editorInfoField, false)
          if (
            !(owner instanceof MarkdownView) ||
            state.readOnly ||
            !state.facet(EditorView.editable)
          )
            return null
          // Cell editors share the note's MarkdownView. At construction time the
          // nested editor may not yet be attached, but the outer one already is.
          const root = owner.contentEl.querySelector('.markdown-source-view > .cm-editor')
          return root && root !== state.field(editorEditorField, false)?.dom ? null : create
        },
      ),
    )
  }
  configure()
  plugin.registerEditorExtension(extensions)
  // Obsidian binds Tab and Shift-Tab to indentation. Offer a keyboard entry
  // point without taking either key away from the editor or table navigation.
  plugin.addCommand({
    ...focusToolbarCommand,
    checkCallback(checking) {
      const pane = plugin.app.workspace.getActiveViewOfType(MarkdownView)
      if (!settings().toolbar || pane?.getMode() !== 'source') return false
      const button = pane.contentEl.querySelector<HTMLButtonElement>(
        '.opal-editing-toolbar button[tabindex="0"]:enabled',
      )
      if (!button) return false
      if (!checking) button.focus()
      return true
    },
  })
  return () => {
    configure()
    plugin.app.workspace.updateOptions()
  }
}
