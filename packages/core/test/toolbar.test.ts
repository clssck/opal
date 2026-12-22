import { expect, test } from 'bun:test'
import { stepFontSize, toolbarZoom } from '../src/toolbar'
import { toolbarIndex } from '../src/toolbarNavigation'

test('toolbar arrows wrap and vertical arrows match horizontal ones', () => {
  expect(toolbarIndex('ArrowUp', 0, 4)).toBe(3)
  expect(toolbarIndex('ArrowLeft', 0, 4)).toBe(3)
  expect(toolbarIndex('ArrowDown', 3, 4)).toBe(0)
  expect(toolbarIndex('ArrowRight', 3, 4)).toBe(0)
  expect(toolbarIndex('Home', 2, 4)).toBe(0)
  expect(toolbarIndex('End', 1, 4)).toBe(3)
  expect(toolbarIndex('a', 1, 4)).toBe(-1)
})

test('toolbar navigation ignores focus outside the enabled buttons', () => {
  expect(toolbarIndex('ArrowRight', -1, 4)).toBe(-1)
  expect(toolbarIndex('End', -1, 4)).toBe(-1)
  expect(toolbarIndex('Home', 0, 0)).toBe(-1)
})

test('font zoom steps stay inside the shared bounds', () => {
  expect(stepFontSize(toolbarZoom.min, -1)).toBe(toolbarZoom.min)
  expect(stepFontSize(toolbarZoom.max, 1)).toBe(toolbarZoom.max)
  expect(stepFontSize(toolbarZoom.min - 5, -1)).toBe(toolbarZoom.min)
  expect(stepFontSize(toolbarZoom.max + 5, 1)).toBe(toolbarZoom.max)
  expect(stepFontSize(toolbarZoom.min - 5, 1)).toBe(toolbarZoom.min)
  expect(stepFontSize(15, 1)).toBe(16)
  expect(stepFontSize(15, -1)).toBe(14)
})
