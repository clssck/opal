// @vitest-environment happy-dom
/** @jsxImportSource @solidjs/web */

import { render } from '@solidjs/web'
import { type Component, createSignal, flush } from 'solid-js'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileStat } from '../src/types'
import type { ReadBinaryResult, VaultAdapter } from '../src/vault/adapter'

const initialStat: FileStat = { size: 3, mtimeMs: 1 }
const [mockPath, setMockPath] = createSignal('Assets/preview.png')
const [mockStat, setMockStat] = createSignal(initialStat)
const createdBlobs: Blob[] = []
const createObjectURL = vi.fn((blob: Blob) => {
  createdBlobs.push(blob)
  return `blob:image-preview-${createdBlobs.length}`
})
const revokeObjectURL = vi.fn()
const readBinary = vi.fn(async () => ({ data: new Uint8Array([1, 2, 3]).buffer, stat: mockStat() }))
const adapter = { readBinary } as unknown as VaultAdapter
let ImagePreview: Component<{ group: string }>
let originalCreateObjectURL: PropertyDescriptor | undefined
let originalRevokeObjectURL: PropertyDescriptor | undefined

beforeAll(async () => {
  originalCreateObjectURL = Object.getOwnPropertyDescriptor(URL, 'createObjectURL')
  originalRevokeObjectURL = Object.getOwnPropertyDescriptor(URL, 'revokeObjectURL')
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: createObjectURL })
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: revokeObjectURL })
  vi.doMock('../src/store', () => ({
    activeDocument: () => ({ baseStat: mockStat() }),
    activePath: () => mockPath(),
    getAdapter: () => adapter,
    state: { session: { vaultId: 'image-preview-test' } },
  }))
  // Dynamic import is required so the non-hoisted store mock owns the component boundary.
  ;({ ImagePreview } = await import('../src/components/ImagePreview'))
})

beforeEach(() => {
  setMockPath('Assets/preview.png')
  setMockStat(initialStat)
  flush()
  createdBlobs.length = 0
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  readBinary.mockReset()
})

afterAll(() => {
  vi.doUnmock('../src/store')
  if (originalCreateObjectURL) {
    Object.defineProperty(URL, 'createObjectURL', originalCreateObjectURL)
  } else {
    Reflect.deleteProperty(URL, 'createObjectURL')
  }
  if (originalRevokeObjectURL) {
    Object.defineProperty(URL, 'revokeObjectURL', originalRevokeObjectURL)
  } else {
    Reflect.deleteProperty(URL, 'revokeObjectURL')
  }
})

describe('ImagePreview', () => {
  it('renders raster and SVG blobs and revokes each replaced URL', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ImagePreview group='main' />, root)

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1))
    flush()
    expect(createdBlobs[0].type).toBe('image/png')
    const png = root.querySelector<HTMLImageElement>('.asset-preview-image')
    expect(png?.src).toBe('blob:image-preview-1')
    expect(png?.alt).toBe('preview.png')
    png?.dispatchEvent(new Event('load'))
    flush()
    expect(root.textContent).not.toContain('Loading image')

    setMockPath('Assets/icon.svg')
    setMockStat({ size: 4, mtimeMs: 2 })
    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2))
    flush()

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:image-preview-1')
    expect(createdBlobs[1].type).toBe('image/svg+xml')
    const svg = root.querySelector<HTMLImageElement>('.asset-preview-image')
    expect(svg?.src).toBe('blob:image-preview-2')
    expect(svg?.alt).toBe('icon.svg')

    dispose()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:image-preview-2')
    root.remove()
  })

  it('ignores a binary read that finishes after the active image changes', async () => {
    const { promise, resolve } = Promise.withResolvers<ReadBinaryResult>()
    readBinary.mockReturnValueOnce(promise)
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ImagePreview group='main' />, root)

    try {
      await vi.waitFor(() => expect(readBinary).toHaveBeenCalledWith('Assets/preview.png'))
      setMockPath('Assets/replacement.svg')
      await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1))

      resolve({ data: new Uint8Array([1, 2, 3]).buffer, stat: initialStat })
      await promise
      flush()

      const image = root.querySelector<HTMLImageElement>('.asset-preview-image')
      expect(image?.alt).toBe('replacement.svg')
      expect(image?.src).toBe('blob:image-preview-1')
      expect(createdBlobs[0].type).toBe('image/svg+xml')
      expect(createObjectURL).toHaveBeenCalledTimes(1)
      expect(revokeObjectURL).not.toHaveBeenCalled()
    } finally {
      dispose()
      root.remove()
    }
  })

  it('reports decode failure and releases the failed image only once', async () => {
    const root = document.createElement('div')
    document.body.append(root)
    const dispose = render(() => <ImagePreview group='main' />, root)

    try {
      await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1))
      flush()
      const image = root.querySelector<HTMLImageElement>('.asset-preview-image')
      image?.dispatchEvent(new Event('error'))
      flush()

      expect(root.querySelector('.asset-preview-image')).toBeNull()
      expect(root.querySelector('[role=status]')).toBeNull()
      expect(root.querySelector('[role=alert]')?.textContent).toBe("Couldn't preview preview.png.")
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:image-preview-1')
    } finally {
      dispose()
      root.remove()
    }
    expect(revokeObjectURL).toHaveBeenCalledTimes(1)
  })
})
