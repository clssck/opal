import { describe, expect, it } from 'vitest'
import { defaultSidebarOpen, drawerToClose, NARROW_MAX } from '../src/responsive'

describe('defaultSidebarOpen', () => {
  it('keeps sidebars closed at or below the narrow breakpoint (inclusive)', () => {
    expect(defaultSidebarOpen(320)).toBe(false)
    expect(defaultSidebarOpen(NARROW_MAX)).toBe(false)
  })

  it('opens sidebars above the narrow breakpoint', () => {
    expect(defaultSidebarOpen(NARROW_MAX + 1)).toBe(true)
    expect(defaultSidebarOpen(1280)).toBe(true)
  })
})

describe('drawerToClose', () => {
  it('closes the previously-open drawer so the just-opened one wins', () => {
    expect(drawerToClose(true, false)).toBe('left')
    expect(drawerToClose(false, true)).toBe('right')
  })

  it('defaults to closing the right when both were already open', () => {
    expect(drawerToClose(true, true)).toBe('right')
  })

  it('defaults to the right when neither drawer was open', () => {
    expect(drawerToClose(false, false)).toBe('right')
  })
})
