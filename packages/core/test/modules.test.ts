import { expect, test } from 'bun:test'
import { isCanvasPath, readModules } from '../src/modules'

test('partial or invalid settings do not disable unrelated modules', () => {
  expect(readModules({ canvas: false, diagrams: 'false' })).toEqual({
    canvas: false,
    diagrams: true,
    tables: true,
    toolbar: true,
    dataview: true,
    tasks: true,
    folders: true,
    toc: true,
  })
  expect(readModules(null)).toEqual({
    canvas: true,
    diagrams: true,
    tables: true,
    toolbar: true,
    dataview: true,
    tasks: true,
    folders: true,
    toc: true,
  })
  expect(readModules({ toc: false, diagrams: false, tables: false })).toEqual({
    canvas: true,
    diagrams: false,
    tables: false,
    toolbar: true,
    dataview: true,
    tasks: true,
    folders: true,
    toc: false,
  })
})

test('Opal leaves native Obsidian canvases and notes alone', () => {
  expect(isCanvasPath('Systems/API.OPALCANVAS')).toBe(true)
  expect(isCanvasPath('Systems/API.canvas')).toBe(false)
  expect(isCanvasPath('Systems/API.opalcanvas.md')).toBe(false)
})
