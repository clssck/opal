import {
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  observeElementRect,
  type Range,
  type Rect,
  type VirtualItem,
  Virtualizer,
} from '@tanstack/virtual-core'
import { type Accessor, createEffect, createSignal, onSettled } from 'solid-js'
import type { FlatNode } from '../tree'

const ROW_HEIGHT = 28

export interface ExplorerRow {
  node: FlatNode
  position: VirtualItem
}

export interface ExplorerRowRef {
  path: string
  index: number
}

// Keep the focus owner (including its rename input) and the native drag source
// mounted outside overscan. Their indices can shift when a folder springs open.
function retainedIndex(rows: readonly FlatNode[], row: ExplorerRowRef | null): number {
  if (!row) return -1
  const { index, path } = row
  return rows[index]?.entry.path === path ? index : rows.findIndex((r) => r.entry.path === path)
}

function retainRows(focus: number, drag: number) {
  if (focus < 0 && drag < 0) return defaultRangeExtractor
  return (range: Range): number[] => {
    const indices = defaultRangeExtractor(range)
    for (const index of [focus, drag]) {
      if (index < 0 || indices.includes(index)) continue
      const next = indices.findIndex((visible) => visible > index)
      if (next === -1) indices.push(index)
      else indices.splice(next, 0, index)
    }
    return indices
  }
}

export function createExplorerVirtualizer(
  rows: Accessor<readonly FlatNode[]>,
  getScrollElement: () => HTMLDivElement | null,
  focused: Accessor<ExplorerRowRef | null>,
  dragged: Accessor<ExplorerRowRef | null>,
) {
  const [items, setItems] = createSignal<readonly ExplorerRow[]>([])
  const [height, setHeight] = createSignal(0)
  const [hasViewport, setHasViewport] = createSignal(false)
  let source: readonly FlatNode[] = []
  let previous: VirtualItem[] | undefined

  // Publish positions with the matching tree snapshot. A shrinking tree must
  // never render yesterday's visible indices against today's shorter array.
  const publish = (instance: Virtualizer<HTMLDivElement, HTMLDivElement>): void => {
    setHeight(instance.getTotalSize())
    const positions = instance.getVirtualItems()
    if (positions === previous) return
    previous = positions
    setItems(positions.map((position) => ({ node: source[position.index], position })))
  }
  const options = {
    getScrollElement,
    estimateSize: () => ROW_HEIGHT,
    overscan: 8,
    observeElementOffset,
    observeElementRect: (
      instance: Virtualizer<HTMLDivElement, HTMLDivElement>,
      callback: (rect: Rect) => void,
    ) =>
      observeElementRect(instance, (rect) => {
        setHasViewport(rect.height > 0)
        callback(rect)
      }),
    scrollToFn: elementScroll,
    onChange: publish,
  }
  const core = new Virtualizer<HTMLDivElement, HTMLDivElement>({ ...options, count: 0 })

  createEffect(
    () => ({ data: rows(), focus: focused(), drag: dragged() }),
    ({ data, focus, drag }) => {
      if (source !== data) previous = undefined
      source = data
      core.setOptions({
        ...options,
        count: data.length,
        rangeExtractor: retainRows(retainedIndex(data, focus), retainedIndex(data, drag)),
      })
      publish(core)
    },
  )
  onSettled(() => {
    const dispose = core._didMount()
    core._willUpdate()
    return dispose
  })
  createEffect(height, () => {
    if (core.scrollElement) core._willUpdate()
  })

  return { items, height, hasViewport, scrollToIndex: core.scrollToIndex }
}
