// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { flush } from 'solid-js'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SearchPanel } from '../src/components/SearchPanel'
import type { SearchHit } from '../src/metadata/types'

const { search, openFile, closeOverlays } = vi.hoisted(() => ({
  search: vi.fn<(query: string, limit: number) => Promise<SearchHit[]>>(),
  openFile: vi.fn(),
  closeOverlays: vi.fn(),
}))

vi.mock('../src/store', () => ({
  closeOverlays,
  getMetadata: () => ({ search }),
  openFile,
  state: { indexVersion: 1 },
}))

const hit = (title: string): SearchHit => ({
  path: `${title}.md`,
  title,
  excerpt: title,
  ranges: [],
  score: 1,
  line: 0,
})

let root: HTMLDivElement
let dispose: () => void

const type = (value: string): void => {
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  flush()
}
const tick = async (ms: number): Promise<void> => {
  await vi.advanceTimersByTimeAsync(ms)
  flush()
}

beforeEach(() => {
  vi.useFakeTimers()
  search.mockReset()
  search.mockImplementation(async (query) => [hit(query)])
  openFile.mockReset()
  closeOverlays.mockReset()
  root = document.createElement('div')
  document.body.append(root)
  dispose = render(() => <SearchPanel />, root)
  flush()
})

afterEach(() => {
  dispose()
  root.remove()
  vi.useRealTimers()
})

it('searches a selective query after 50ms and coalesces rapid edits into one request', async () => {
  type('opa')
  await tick(40)
  type('opal')
  await tick(40)
  type('opal notes')
  await tick(49)
  expect(search).not.toHaveBeenCalled()
  await tick(1)
  expect(search).toHaveBeenCalledExactlyOnceWith('opal notes', 100)
  await tick(0)
  expect(document.body.textContent).toContain('1 result')
})

it('keeps the longer window for short prefixes', async () => {
  type('op')
  await tick(149)
  expect(search).not.toHaveBeenCalled()
  await tick(1)
  expect(search).toHaveBeenCalledExactlyOnceWith('op', 100)
})

it('lets the latest edit win when a short prefix follows a longer term', async () => {
  type('opal')
  await tick(30)
  type('o')
  await tick(120)
  expect(search).not.toHaveBeenCalled()
  await tick(30)
  expect(search).toHaveBeenCalledExactlyOnceWith('o', 100)
})

it('never searches a term that was cleared before its window elapsed', async () => {
  type('opal')
  await tick(20)
  type('')
  await tick(300)
  expect(search).not.toHaveBeenCalled()
  expect(document.body.textContent).toContain('Type to search your vault')
})

it('cancels a pending search when the panel unmounts', async () => {
  type('opal')
  dispose()
  await tick(300)
  expect(search).not.toHaveBeenCalled()
  dispose = () => {}
})

it('prefills from opal:search immediately and drops the pending typed query', async () => {
  type('stale')
  window.dispatchEvent(new CustomEvent('opal:search', { detail: { query: '#tag' } }))
  flush()
  expect(search).toHaveBeenCalledExactlyOnceWith('#tag', 100)
  await tick(300)
  expect(search).toHaveBeenCalledTimes(1)
  expect(document.querySelector<HTMLInputElement>('[role=combobox]')!.value).toBe('#tag')
})

it('opens the selected hit once on Enter', async () => {
  type('opal')
  await tick(50)
  await tick(0)
  const input = document.querySelector<HTMLInputElement>('[role=combobox]')!
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  expect(openFile).toHaveBeenCalledExactlyOnceWith('opal.md')
  expect(closeOverlays).toHaveBeenCalledTimes(1)
})
