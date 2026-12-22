// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { loadEmbeddedImages } from '../src/markdown/embeds'
import {
  MAX_CONCURRENT_EMBEDDED_IMAGE_READS,
  MAX_EMBEDDED_IMAGE_BYTES,
} from '../src/markdown/imageLoader'
import { buildResolveIndex } from '../src/metadata/resolve'
import type { FileStat } from '../src/types'
import type { ReadBinaryResult, VaultAdapter } from '../src/vault/adapter'

const stat = vi.fn<VaultAdapter['stat']>()
const readBinary = vi.fn<VaultAdapter['readBinary']>()
const adapter = { stat, readBinary }
vi.mock('../src/store', () => ({ getAdapter: () => adapter }))

const createObjectURL = vi.fn<(_blob: Blob) => string>()
const revokeObjectURL = vi.fn()
const smallStat: FileStat = { size: 3, mtimeMs: 1 }
const smallImage: ReadBinaryResult = {
  data: new Uint8Array([1, 2, 3]).buffer,
  stat: smallStat,
}

beforeEach(() => {
  let nextUrl = 0
  vi.stubGlobal(
    'URL',
    class extends URL {
      static createObjectURL = createObjectURL
      static revokeObjectURL = revokeObjectURL
    },
  )
  createObjectURL.mockReset().mockImplementation(() => `blob:embed-${++nextUrl}`)
  revokeObjectURL.mockReset()
  stat.mockReset().mockResolvedValue(smallStat)
  readBinary.mockReset().mockResolvedValue(smallImage)
})

afterEach(() => vi.unstubAllGlobals())

it('deduplicates resolved paths while preserving ordinary target spellings', async () => {
  const resolve = buildResolveIndex(['Assets/pic.png', 'Assets/other.png'])
  const result = await loadEmbeddedImages(
    '![[PIC.PNG]]\n![[pic.png|320]]\n![[other.png]]',
    resolve,
    'Note.md',
  )

  expect(stat.mock.calls.map(([path]) => path).sort()).toEqual([
    'Assets/other.png',
    'Assets/pic.png',
  ])
  expect(readBinary.mock.calls.map(([path]) => path).sort()).toEqual([
    'Assets/other.png',
    'Assets/pic.png',
  ])
  expect(result.images.get('PIC.PNG')).toBe(result.images.get('pic.png'))
  expect(result.images.get('other.png')).toMatch(/^blob:embed-/)
  expect(result.blobs).toHaveLength(2)
})

it('rejects oversized images before invoking the binary read sink', async () => {
  stat.mockResolvedValue({ size: MAX_EMBEDDED_IMAGE_BYTES + 1, mtimeMs: 1 })
  const result = await loadEmbeddedImages(
    '![[large.png]]',
    buildResolveIndex(['large.png']),
    'Note.md',
  )

  expect(readBinary).not.toHaveBeenCalled()
  expect(createObjectURL).not.toHaveBeenCalled()
  expect(result).toEqual({ images: new Map(), blobs: [] })
})

it('bounds concurrent reads and discards work from an aborted render', async () => {
  const pending = Array.from({ length: MAX_CONCURRENT_EMBEDDED_IMAGE_READS }, () =>
    Promise.withResolvers<ReadBinaryResult>(),
  )
  let nextRead = 0
  readBinary.mockImplementation((_path, _options) => pending[nextRead++]!.promise)
  const controller = new AbortController()
  const loading = loadEmbeddedImages(
    '![[one.png]]\n![[two.png]]\n![[three.png]]',
    buildResolveIndex(['one.png', 'two.png', 'three.png']),
    'Note.md',
    controller.signal,
  )

  await vi.waitFor(() =>
    expect(readBinary).toHaveBeenCalledTimes(MAX_CONCURRENT_EMBEDDED_IMAGE_READS),
  )
  controller.abort(new DOMException('stale', 'AbortError'))
  for (const read of pending) read.resolve(smallImage)
  const result = await loading

  expect(readBinary).toHaveBeenCalledTimes(MAX_CONCURRENT_EMBEDDED_IMAGE_READS)
  expect(createObjectURL).not.toHaveBeenCalled()
  expect(result).toEqual({ images: new Map(), blobs: [] })
})
