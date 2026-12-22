export function currentDocument(): Document {
  return window.document
}

export function makeElement<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K) {
  return doc.createElement(tag)
}

export function makeFragment(doc: Document) {
  return doc.createDocumentFragment()
}
