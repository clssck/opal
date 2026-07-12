import { describe, expect, it } from 'vitest'
import {
  clampWidth,
  LEFT_BOUNDS,
  pointerWidth,
  RESIZE_STEP,
  RIGHT_BOUNDS,
  widthFromKey,
} from '../src/resize'

describe('clampWidth', () => {
  it('clamps below the minimum and above the maximum', () => {
    expect(clampWidth(50, LEFT_BOUNDS)).toBe(LEFT_BOUNDS.min)
    expect(clampWidth(9999, LEFT_BOUNDS)).toBe(LEFT_BOUNDS.max)
  })

  it('rounds fractional widths and passes through in-range values', () => {
    expect(clampWidth(300.6, LEFT_BOUNDS)).toBe(301)
    expect(clampWidth(300, LEFT_BOUNDS)).toBe(300)
  })
})

describe('pointerWidth', () => {
  const rect = { left: 100, right: 1000 }

  it('measures the left panel from the body left edge', () => {
    expect(pointerWidth('left', 400, rect, LEFT_BOUNDS)).toBe(300)
  })

  it('measures the right panel from the body right edge (opposite direction)', () => {
    expect(pointerWidth('right', 700, rect, RIGHT_BOUNDS)).toBe(300)
  })

  it('clamps the resulting width to the side bounds', () => {
    expect(pointerWidth('left', 120, rect, LEFT_BOUNDS)).toBe(LEFT_BOUNDS.min)
    expect(pointerWidth('right', 120, rect, RIGHT_BOUNDS)).toBe(RIGHT_BOUNDS.max)
  })
})

describe('widthFromKey', () => {
  it('grows the left panel on ArrowRight and shrinks on ArrowLeft', () => {
    expect(widthFromKey('ArrowRight', 'left', 300, RESIZE_STEP, LEFT_BOUNDS)).toBe(
      300 + RESIZE_STEP,
    )
    expect(widthFromKey('ArrowLeft', 'left', 300, RESIZE_STEP, LEFT_BOUNDS)).toBe(300 - RESIZE_STEP)
  })

  it('flips arrow direction for the right panel (inner edge)', () => {
    expect(widthFromKey('ArrowLeft', 'right', 300, RESIZE_STEP, RIGHT_BOUNDS)).toBe(
      300 + RESIZE_STEP,
    )
    expect(widthFromKey('ArrowRight', 'right', 300, RESIZE_STEP, RIGHT_BOUNDS)).toBe(
      300 - RESIZE_STEP,
    )
  })

  it('jumps to bounds on Home and End', () => {
    expect(widthFromKey('Home', 'left', 300, RESIZE_STEP, LEFT_BOUNDS)).toBe(LEFT_BOUNDS.min)
    expect(widthFromKey('End', 'left', 300, RESIZE_STEP, LEFT_BOUNDS)).toBe(LEFT_BOUNDS.max)
  })

  it('clamps a step that would cross a bound', () => {
    expect(widthFromKey('ArrowLeft', 'left', LEFT_BOUNDS.min + 4, RESIZE_STEP, LEFT_BOUNDS)).toBe(
      LEFT_BOUNDS.min,
    )
    expect(widthFromKey('ArrowRight', 'left', LEFT_BOUNDS.max - 4, RESIZE_STEP, LEFT_BOUNDS)).toBe(
      LEFT_BOUNDS.max,
    )
  })

  it('returns null for keys that are not resize controls', () => {
    expect(widthFromKey('Enter', 'left', 300, RESIZE_STEP, LEFT_BOUNDS)).toBeNull()
    expect(widthFromKey('a', 'right', 300, RESIZE_STEP, RIGHT_BOUNDS)).toBeNull()
  })
})
