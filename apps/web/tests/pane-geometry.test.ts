import { describe, expect, it } from 'vitest'
import {
  clampSplitRatio,
  containsSplit,
  orderedPaneGroupIds,
  PANE_RESIZE_STEP,
  parseTabDrag,
  ratioFromKey,
  ratioFromPointer,
  scrollTargetsPane,
  serializeTabDrag,
  TAB_DRAG_MIME,
  tabDropIndex,
} from '../src/paneGeometry'
import {
  MAX_PANE_SPLIT_RATIO,
  MIN_PANE_SPLIT_RATIO,
  type PaneLayoutNode,
} from '../src/workspace/types'

describe('clampSplitRatio', () => {
  it('clamps below the minimum and above the maximum', () => {
    expect(clampSplitRatio(0.01)).toBe(MIN_PANE_SPLIT_RATIO)
    expect(clampSplitRatio(0.99)).toBe(MAX_PANE_SPLIT_RATIO)
    expect(clampSplitRatio(-5)).toBe(MIN_PANE_SPLIT_RATIO)
    expect(clampSplitRatio(Number.POSITIVE_INFINITY)).toBe(MAX_PANE_SPLIT_RATIO)
  })

  it('passes through in-range values unchanged', () => {
    expect(clampSplitRatio(0.5)).toBe(0.5)
    expect(clampSplitRatio(0.33)).toBe(0.33)
  })

  it('collapses non-finite input to a centered split', () => {
    expect(clampSplitRatio(Number.NaN)).toBe(0.5)
  })
})

describe('ratioFromPointer', () => {
  const rect = { left: 100, top: 50, width: 800, height: 400 }

  it('divides a horizontal split along X from the left edge', () => {
    expect(ratioFromPointer('horizontal', { x: 500, y: 0 }, rect)).toBe(0.5)
    expect(ratioFromPointer('horizontal', { x: 300, y: 0 }, rect)).toBeCloseTo(0.25, 5)
  })

  it('divides a vertical split along Y from the top edge', () => {
    expect(ratioFromPointer('vertical', { x: 0, y: 250 }, rect)).toBe(0.5)
    expect(ratioFromPointer('vertical', { x: 0, y: 150 }, rect)).toBeCloseTo(0.25, 5)
  })

  it('ignores the off-axis coordinate', () => {
    expect(ratioFromPointer('horizontal', { x: 500, y: 9999 }, rect)).toBe(0.5)
    expect(ratioFromPointer('vertical', { x: 9999, y: 250 }, rect)).toBe(0.5)
  })

  it('clamps a pointer dragged past either edge to the bounds', () => {
    expect(ratioFromPointer('horizontal', { x: 0, y: 0 }, rect)).toBe(MIN_PANE_SPLIT_RATIO)
    expect(ratioFromPointer('horizontal', { x: 5000, y: 0 }, rect)).toBe(MAX_PANE_SPLIT_RATIO)
  })

  it('centers the split when the container has no extent', () => {
    expect(
      ratioFromPointer('horizontal', { x: 100, y: 0 }, { left: 100, top: 0, width: 0, height: 0 }),
    ).toBe(0.5)
  })
})

describe('ratioFromKey', () => {
  it('grows the first pane on ArrowRight and shrinks on ArrowLeft for a horizontal split', () => {
    expect(ratioFromKey('ArrowRight', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBeCloseTo(0.52, 5)
    expect(ratioFromKey('ArrowLeft', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBeCloseTo(0.48, 5)
  })

  it('uses the vertical axis for a vertical split', () => {
    expect(ratioFromKey('ArrowDown', 'vertical', 0.5, PANE_RESIZE_STEP)).toBeCloseTo(0.52, 5)
    expect(ratioFromKey('ArrowUp', 'vertical', 0.5, PANE_RESIZE_STEP)).toBeCloseTo(0.48, 5)
  })

  it('ignores the wrong-axis arrows for each orientation', () => {
    expect(ratioFromKey('ArrowUp', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBeNull()
    expect(ratioFromKey('ArrowDown', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBeNull()
    expect(ratioFromKey('ArrowLeft', 'vertical', 0.5, PANE_RESIZE_STEP)).toBeNull()
    expect(ratioFromKey('ArrowRight', 'vertical', 0.5, PANE_RESIZE_STEP)).toBeNull()
  })

  it('jumps to bounds on Home and End', () => {
    expect(ratioFromKey('Home', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBe(MIN_PANE_SPLIT_RATIO)
    expect(ratioFromKey('End', 'vertical', 0.5, PANE_RESIZE_STEP)).toBe(MAX_PANE_SPLIT_RATIO)
  })

  it('clamps a step that would cross a bound', () => {
    expect(
      ratioFromKey('ArrowLeft', 'horizontal', MIN_PANE_SPLIT_RATIO + 0.01, PANE_RESIZE_STEP),
    ).toBe(MIN_PANE_SPLIT_RATIO)
    expect(
      ratioFromKey('ArrowRight', 'horizontal', MAX_PANE_SPLIT_RATIO - 0.01, PANE_RESIZE_STEP),
    ).toBe(MAX_PANE_SPLIT_RATIO)
  })

  it('returns null for keys that are not resize controls', () => {
    expect(ratioFromKey('Enter', 'horizontal', 0.5, PANE_RESIZE_STEP)).toBeNull()
    expect(ratioFromKey(' ', 'vertical', 0.5, PANE_RESIZE_STEP)).toBeNull()
  })
})

describe('tabDropIndex', () => {
  const centers = [50, 150, 250] // three 100px tabs starting at x=0

  it('drops before the first tab whose center the pointer precedes', () => {
    expect(tabDropIndex(10, centers)).toBe(0)
    expect(tabDropIndex(120, centers)).toBe(1)
    expect(tabDropIndex(240, centers)).toBe(2)
  })

  it('drops at the end when past every center', () => {
    expect(tabDropIndex(300, centers)).toBe(3)
  })

  it('treats an empty strip as index 0', () => {
    expect(tabDropIndex(100, [])).toBe(0)
  })

  it('uses a strict comparison at the center boundary', () => {
    // Exactly on a center lands after it (the pointer is not strictly before).
    expect(tabDropIndex(150, centers)).toBe(2)
  })
})

describe('tab drag payload codec', () => {
  it('round-trips a group/tab reference', () => {
    const payload = { groupId: 'pane-2', tabId: 'tab-7' }
    expect(parseTabDrag(serializeTabDrag(payload))).toEqual(payload)
  })

  it('serializes only the identifying fields', () => {
    expect(JSON.parse(serializeTabDrag({ groupId: 'a', tabId: 'b' }))).toEqual({
      groupId: 'a',
      tabId: 'b',
    })
  })

  it('rejects absent, malformed, or foreign payloads', () => {
    expect(parseTabDrag(null)).toBeNull()
    expect(parseTabDrag(undefined)).toBeNull()
    expect(parseTabDrag('')).toBeNull()
    expect(parseTabDrag('not json')).toBeNull()
    expect(parseTabDrag('"a string"')).toBeNull()
    expect(parseTabDrag('42')).toBeNull()
    expect(parseTabDrag('null')).toBeNull()
    expect(parseTabDrag('{}')).toBeNull()
    expect(parseTabDrag(JSON.stringify({ groupId: 'a' }))).toBeNull()
    expect(parseTabDrag(JSON.stringify({ groupId: '', tabId: 'b' }))).toBeNull()
    expect(parseTabDrag(JSON.stringify({ groupId: 1, tabId: 2 }))).toBeNull()
  })

  it('exposes a private vendor MIME type', () => {
    expect(TAB_DRAG_MIME).toBe('application/x-opal-tab')
  })
})

describe('orderedPaneGroupIds', () => {
  it('returns the single group for a lone leaf', () => {
    expect(orderedPaneGroupIds({ kind: 'pane', groupId: 'main' })).toEqual(['main'])
  })

  it('walks depth-first, first child before second', () => {
    const layout: PaneLayoutNode = {
      kind: 'split',
      id: 's1',
      orientation: 'horizontal',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'a' },
      second: {
        kind: 'split',
        id: 's2',
        orientation: 'vertical',
        ratio: 0.5,
        first: { kind: 'pane', groupId: 'b' },
        second: { kind: 'pane', groupId: 'c' },
      },
    }
    expect(orderedPaneGroupIds(layout)).toEqual(['a', 'b', 'c'])
  })
})

describe('containsSplit', () => {
  const layout: PaneLayoutNode = {
    kind: 'split',
    id: 'outer',
    orientation: 'horizontal',
    ratio: 0.5,
    first: { kind: 'pane', groupId: 'a' },
    second: {
      kind: 'split',
      id: 'inner',
      orientation: 'vertical',
      ratio: 0.5,
      first: { kind: 'pane', groupId: 'b' },
      second: { kind: 'pane', groupId: 'c' },
    },
  }

  it('finds splits at the root and nested', () => {
    expect(containsSplit(layout, 'outer')).toBe(true)
    expect(containsSplit(layout, 'inner')).toBe(true)
  })

  it('returns false for a lone leaf or an unknown split id', () => {
    expect(containsSplit({ kind: 'pane', groupId: 'main' }, 'outer')).toBe(false)
    expect(containsSplit(layout, 'ghost')).toBe(false)
  })
})

describe('scrollTargetsPane', () => {
  it('matches when group and path both match', () => {
    expect(scrollTargetsPane({ groupId: 'p1', path: 'a.md' }, 'p1', 'a.md')).toBe(true)
  })

  it('rejects a different pane group', () => {
    expect(scrollTargetsPane({ groupId: 'p2', path: 'a.md' }, 'p1', 'a.md')).toBe(false)
  })

  it('rejects a matching group showing a different path', () => {
    expect(scrollTargetsPane({ groupId: 'p1', path: 'a.md' }, 'p1', 'b.md')).toBe(false)
  })

  it('treats an unset field as a wildcard (legacy broadcast)', () => {
    expect(scrollTargetsPane({}, 'p1', 'a.md')).toBe(true)
    expect(scrollTargetsPane({ path: 'a.md' }, 'p1', 'a.md')).toBe(true)
    expect(scrollTargetsPane({ groupId: 'p1' }, 'p1', null)).toBe(true)
  })
})
