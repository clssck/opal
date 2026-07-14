// @vitest-environment happy-dom

import { batch, type Component, createSignal } from 'solid-js'
import { render } from 'solid-js/web'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FileStat } from '../src/types'
import type { VaultAdapter } from '../src/vault/adapter'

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
  batch(() => {
    setMockPath('Assets/preview.png')
    setMockStat(initialStat)
  })
  createdBlobs.length = 0
  createObjectURL.mockClear()
  revokeObjectURL.mockClear()
  readBinary.mockClear()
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
    const dispose = render(() => <ImagePreview group="main" />, root)

    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1))
    expect(createdBlobs[0].type).toBe('image/png')
    const png = root.querySelector<HTMLImageElement>('.asset-preview-image')
    expect(png?.src).toBe('blob:image-preview-1')
    expect(png?.alt).toBe('preview.png')
    png?.dispatchEvent(new Event('load'))
    expect(root.textContent).not.toContain('Loading image')

    batch(() => {
      setMockPath('Assets/icon.svg')
      setMockStat({ size: 4, mtimeMs: 2 })
    })
    await vi.waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2))

    expect(revokeObjectURL).toHaveBeenCalledWith('blob:image-preview-1')
    expect(createdBlobs[1].type).toBe('image/svg+xml')
    const svg = root.querySelector<HTMLImageElement>('.asset-preview-image')
    expect(svg?.src).toBe('blob:image-preview-2')
    expect(svg?.alt).toBe('icon.svg')

    dispose()
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:image-preview-2')
    root.remove()
  })
})
