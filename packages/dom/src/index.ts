declare const activeDocument: Document | undefined

export function currentDocument(): Document {
  return typeof activeDocument === 'undefined' ? window.document : activeDocument
}

// Obsidian installs its helpers per window. Standalone Web and detached
// documents use the native constructors on that same document instead.
type HostWindow = Window & {
  createEl?<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K]
  createFragment?(): DocumentFragment
}

export function makeElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K) {
  const win: HostWindow | null = doc.defaultView
  return win?.createEl ? win.createEl(tag) : doc.createElement(tag)
}

export function makeFragment(doc: Document) {
  const win: HostWindow | null = doc.defaultView
  return win?.createFragment ? win.createFragment() : doc.createDocumentFragment()
}
