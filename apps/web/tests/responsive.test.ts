import { describe, expect, it } from 'vitest'
import { dockedSidebars, NARROW_MAX } from '../src/responsive'

describe('sidebar docking', () => {
  const sidebar = { leftOpen: true, rightOpen: true, leftWidth: 280, rightWidth: 320 }

  it.each([
    [320, false, false],
    [NARROW_MAX, false, false],
    [NARROW_MAX + 1, false, false],
    [764, false, false],
    [765, true, false],
    [766, true, false],
    [1089, true, false],
    [1090, true, true],
    [1091, true, true],
  ] as const)('leaves room for the editor at %i px', (width, left, right) => {
    expect(dockedSidebars(width, sidebar)).toEqual({ left, right })
  })

  it('only charges for preferred panels and accounts for custom widths', () => {
    expect(dockedSidebars(805, { ...sidebar, leftOpen: false })).toEqual({
      left: false,
      right: true,
    })
    expect(dockedSidebars(900, { ...sidebar, leftWidth: 520 })).toEqual({
      left: false,
      right: true,
    })
    expect(dockedSidebars(1280, { ...sidebar, rightOpen: false })).toEqual({
      left: true,
      right: false,
    })
  })
})
