import { expect, test } from 'bun:test'
import { isCanvasPath, readModules } from '../src/modules'

test('partial or invalid settings do not disable unrelated modules', () => {
  expect(readModules({ canvas: false, diagrams: 'false' })).toEqual({
    canvas: false,
    diagrams: true,
    toc: true,
  })
  expect(readModules(null)).toEqual({ canvas: true, diagrams: true, toc: true })
  expect(readModules({ toc: false, diagrams: false })).toEqual({
    canvas: true,
    diagrams: false,
    toc: false,
  })
})

test('Opal leaves native Obsidian canvases and notes alone', () => {
  expect(isCanvasPath('Systems/API.OPALCANVAS')).toBe(true)
  expect(isCanvasPath('Systems/API.canvas')).toBe(false)
  expect(isCanvasPath('Systems/API.opalcanvas.md')).toBe(false)
})
