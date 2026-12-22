declare const activeDocument: Document
declare function createEl<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K]
declare function createFragment(): DocumentFragment

export function currentDocument(): Document {
  return activeDocument
}

// Obsidian installs its helpers per window. Detached documents and windows
// without the helpers inherit a host-created node through adoptNode.
type HostWindow = Window & {
  createEl?<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K]
  createFragment?(): DocumentFragment
}

export function makeElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K) {
  const win: HostWindow | null = doc.defaultView
  return win?.createEl ? win.createEl(tag) : doc.adoptNode(createEl(tag))
}

export function makeFragment(doc: Document) {
  const win: HostWindow | null = doc.defaultView
  return win?.createFragment ? win.createFragment() : doc.adoptNode(createFragment())
}
