import { StateField } from '@codemirror/state'
import type { App } from 'obsidian'

export const notices: string[] = []
export const recovered: string[] = []

export class Notice {
  constructor(message: string) {
    notices.push(message)
  }
}

export function normalizePath(path: string) {
  return path.replace(/\/+/g, '/').replace(/^\/|\/$/g, '')
}

export class Content {
  message = ''
  button?: { onclick?: () => void }
  textarea?: { value: string }
  addClass() {}
  empty() {
    this.message = ''
    this.button = undefined
  }
  createDiv() {
    return this
  }
  createEl(tag: string, options: { text?: string }) {
    if (tag === 'p') this.message = options.text ?? ''
    const control = { value: '', onclick: undefined, select() {} }
    if (tag === 'button') this.button = control
    if (tag === 'textarea') this.textarea = control
    return control
  }
}

export class Modal {
  readonly titleEl = { setText() {} }
  readonly contentEl = new Content()
  open() {
    if (this.contentEl.textarea) recovered.push(this.contentEl.textarea.value)
  }
}

export class MarkdownView {}

export class EditableFileView {
  readonly contentEl = new Content()
  readonly app: App
  file?: TFile
  constructor(leaf: { app: App }) {
    this.app = leaf.app
  }
  onload() {}
  register() {}
  registerEvent() {}
  onLoadFile(file: TFile) {
    this.file = file
  }
  onUnloadFile(file: TFile) {
    if (this.file === file) this.file = undefined
  }
  onRename() {}
  onClose() {}
}

// ---- Plugin host (module isolation) -------------------------------------

/** Permissive DOM element: unknown methods return a fresh element. */
export class El {
  shown = true
  classes = new Set<string>()
  text = ''
  tabIndex = 0
  attributes = new Map<string, string>()
  children: El[] = []
  constructor() {
    return new Proxy(this, {
      get: (target, key, receiver) => {
        if (key in target || typeof key === 'symbol') return Reflect.get(target, key, receiver)
        return () => new El()
      },
    })
  }
  toggle(show: boolean) {
    this.shown = show
  }
  toggleClass(name: string, on: boolean) {
    if (on) this.classes.add(name)
    else this.classes.delete(name)
  }
  addClass(name: string) {
    this.classes.add(name)
  }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  matches() {
    return true
  }
  empty() {
    this.children = []
    this.text = ''
  }
  createEl(_tag: string, options?: { text?: string }) {
    const child = new El()
    child.text = options?.text ?? ''
    this.children.push(child)
    return child
  }
  createDiv() {
    return this.createEl('div')
  }
}

export class TFolder {
  children: Array<TFile | TFolder> = []
  parent: TFolder | null = null
  constructor(public path: string) {}
  get name() {
    return this.path.slice(this.path.lastIndexOf('/') + 1)
  }
  isRoot() {
    return this.path === ''
  }
}

export class TFile {
  parent: TFolder | null = null
  constructor(public path: string) {}
  get name() {
    return this.path.slice(this.path.lastIndexOf('/') + 1)
  }
  get extension() {
    return this.path.slice(this.path.lastIndexOf('.') + 1)
  }
  get basename() {
    return this.name.slice(0, this.name.length - this.extension.length - 1)
  }
}

export const editorEditorField = StateField.define<unknown>({
  create: () => null,
  update: (value) => value,
})
export const editorInfoField = StateField.define<unknown>({
  create: () => null,
  update: (value) => value,
})
export const editorLivePreviewField = StateField.define<boolean>({
  create: () => false,
  update: (value) => value,
})

export const setIcon = () => undefined
export const setTooltip = () => undefined
export const parseLinktext = (text: string) => ({ path: text, subpath: '' })
export const resolveSubpath = () => null
export const Keymap = { isModEvent: () => false }
export class Menu {
  setUseNativeMenu() {
    return this
  }
  setNoIcon() {
    return this
  }
  addItem() {
    return this
  }
  addSeparator() {
    return this
  }
  showAtPosition() {}
}
export class ItemView extends EditableFileView {}

export class Component {
  private readonly cleanups: Array<() => void> = []
  register(cleanup: () => void) {
    this.cleanups.push(cleanup)
  }
  registerDomEvent() {}
  registerEvent() {}
  load() {}
  unload() {
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup()
  }
}

export class MarkdownRenderChild extends Component {
  constructor(readonly containerEl: unknown) {
    super()
  }
}

/** Chainable settings controls. `onChange` and `onClick` handlers are captured. */
export class ButtonComponent {
  disabled = false
  click?: () => void
  constructor(_el?: unknown) {}
  setButtonText() {
    return this
  }
  setDisabled(value: boolean) {
    this.disabled = value
    return this
  }
  onClick(handler: () => void) {
    this.click = handler
    return this
  }
}

export class TextComponent {
  constructor(_el?: unknown) {}
  setValue() {
    return this
  }
  setPlaceholder() {
    return this
  }
  onChange() {
    return this
  }
  setDisabled() {
    return this
  }
  get inputEl() {
    return new El()
  }
}

export interface ToggleControl {
  name: string
  value: boolean
  change(value: boolean): void
}
export const toggles: ToggleControl[] = []

function chain(): unknown {
  const target = new El()
  return new Proxy(target, {
    get: (item, key) => {
      if (typeof key === 'string' && key.endsWith('El')) return new El()
      return typeof key === 'symbol' ? Reflect.get(item, key) : () => chain()
    },
  })
}

export class Setting {
  readonly controlEl = new El()
  readonly settingEl: { parentElement: El | null }
  private title = ''
  constructor(container?: El) {
    this.settingEl = { parentElement: container ?? null }
  }
  setName(name: string) {
    this.title = name
    return this
  }
  setDesc() {
    return this
  }
  setHeading() {
    return this
  }
  addToggle(build: (toggle: unknown) => unknown) {
    const control: ToggleControl = { name: this.title, value: false, change() {} }
    const component = {
      setValue(value: boolean) {
        control.value = value
        return component
      },
      onChange(handler: (value: boolean) => void) {
        control.change = (value) => {
          control.value = value
          handler(value)
        }
        return component
      },
    }
    build(component)
    toggles.push(control)
    return this
  }
  addButton(build: (button: unknown) => unknown) {
    build(new ButtonComponent())
    return this
  }
  addText(build: (text: unknown) => unknown) {
    build(new TextComponent())
    return this
  }
  addDropdown(build: (dropdown: unknown) => unknown) {
    build(chain())
    return this
  }
  addTextArea(build: (text: unknown) => unknown) {
    build(chain())
    return this
  }
}

export class PluginSettingTab {
  readonly containerEl = new El()
  constructor(
    readonly app: unknown,
    readonly plugin: unknown,
  ) {}
  display() {}
}

export class FuzzySuggestModal<T> {
  static readonly instances: FuzzySuggestModal<unknown>[] = []
  isOpen = false
  constructor(readonly app: unknown) {
    FuzzySuggestModal.instances.push(this as FuzzySuggestModal<unknown>)
  }
  setPlaceholder() {}
  open() {
    this.isOpen = true
  }
  close() {
    if (!this.isOpen) return
    this.isOpen = false
    this.onClose()
  }
  onClose() {}
  getItems(): T[] {
    return []
  }
  getItemText(_item: T): string {
    return ''
  }
  onChooseItem(_item: T): void {}
}

export interface RegisteredCommand {
  id: string
  checkCallback?: (checking: boolean) => boolean | void
  editorCheckCallback?: (checking: boolean, editor: unknown, context: unknown) => boolean | void
}

export class Plugin {
  stored: unknown = undefined
  readonly saved: unknown[] = []
  saveFailures = 0
  readonly commands = new Map<string, RegisteredCommand>()
  readonly views = new Map<string, (leaf: unknown) => unknown>()
  readonly codeBlocks = new Map<string, (source: string, el: unknown, context: unknown) => void>()
  readonly ribbons: Array<{ el: El; title: string; click: () => void }> = []
  readonly editorExtensions: unknown[] = []
  tab?: PluginSettingTab
  private readonly cleanups: Array<() => void> = []
  constructor(
    readonly app: unknown,
    readonly manifest: unknown = {},
  ) {}
  async loadData() {
    return this.stored
  }
  async saveData(data: unknown) {
    if (this.saveFailures > 0) {
      this.saveFailures--
      throw new Error('disk full')
    }
    this.saved.push(structuredClone(data))
  }
  addCommand(command: RegisteredCommand) {
    this.commands.set(command.id, command)
    return command
  }
  register(cleanup: () => void) {
    this.cleanups.push(cleanup)
  }
  registerEvent() {}
  registerDomEvent() {}
  registerEditorExtension(extension: unknown) {
    this.editorExtensions.push(extension)
  }
  registerView(type: string, factory: (leaf: unknown) => unknown) {
    this.views.set(type, factory)
  }
  registerExtensions() {}
  registerMarkdownPostProcessor() {}
  registerMarkdownCodeBlockProcessor(
    language: string,
    handler: (source: string, el: unknown, context: unknown) => void,
  ) {
    this.codeBlocks.set(language, handler)
  }
  addRibbonIcon(_icon: string, title: string, click: () => void) {
    const el = new El()
    this.ribbons.push({ el, title, click })
    return el
  }
  addSettingTab(tab: PluginSettingTab) {
    this.tab = tab
  }
  /** Run Obsidian's unload path: registered cleanups in reverse order. */
  disable() {
    for (const cleanup of this.cleanups.splice(0).reverse()) cleanup()
  }
}
