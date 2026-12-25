// @vitest-environment jsdom

import { expect, test } from 'vitest'
import { currentDocument, makeElement, makeFragment } from '../../../packages/dom/browser'

test('standalone controls belong to the requested document without Obsidian helpers', () => {
  const original = currentDocument()
  const detached = original.implementation.createHTMLDocument()
  expect(original).toBe(window.document)
  expect(makeElement(detached, 'button').ownerDocument).toBe(detached)
  expect(makeFragment(detached).ownerDocument).toBe(detached)
})
