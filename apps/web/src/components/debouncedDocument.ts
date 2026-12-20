import { isCanvasPath } from '@opal/core/modules'
import { debounce } from '@solid-primitives/scheduled'
import { createEffect, createMemo, createSignal, untrack } from 'solid-js'
import { activeDocument } from '../store'

// A note switch must never show the previous document's outline or word count.
// Seed each path immediately, then delay only edits within that same note.
export function createDebouncedDocument() {
  const path = createMemo(() => {
    const current = activeDocument()?.path
    return current && !isCanvasPath(current) ? current : undefined
  })
  const [content, setContent] = createSignal(() =>
    path() ? untrack(() => activeDocument()?.content ?? '') : '',
  )
  const publish = debounce((text: string) => setContent(text), 300)
  createEffect(
    () => [path(), path() ? (activeDocument()?.content ?? '') : ''] as const,
    ([nextPath, text], prev) => {
      if (!prev || nextPath !== prev[0]) publish.clear()
      else if (text !== prev[1]) publish(text)
    },
  )
  return { path, content }
}
