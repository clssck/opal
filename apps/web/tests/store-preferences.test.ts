import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS } from '../src/settings'

const globals = vi.hoisted(() => {
  const attrs = new Map<string, string>()
  const storage = new Map<string, string>()
  const getItem = vi.fn((key: string) => storage.get(key) ?? null)
  const style = {
    setProperty: vi.fn(),
    removeProperty: vi.fn(),
  }

  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    value: {
      visibilityState: 'visible',
      documentElement: {
        style,
        getAttribute: (name: string) => attrs.get(name) ?? null,
        setAttribute: (name: string, value: string) => attrs.set(name, value),
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  })

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      clear: () => storage.clear(),
    },
  })

  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      setTimeout,
      clearTimeout,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    },
  })

  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true,
    value: vi.fn(() => 0),
  })

  return { attrs, getItem, storage, style }
})

vi.mock('../src/vault/ownership', () => ({
  createVaultOwnership: () => ({
    start: vi.fn(),
    whenActive: () => Promise.resolve(),
    isActive: () => true,
    holdsLock: () => true,
    dispose: vi.fn(),
  }),
}))

async function bootStore() {
  vi.resetModules()
  // Dynamic loading is intentional: each test exercises a fresh module-boot boundary.
  return import('../src/store')
}

beforeEach(() => {
  globals.attrs.clear()
  globals.storage.clear()
  globals.getItem.mockReset()
  globals.getItem.mockImplementation((key: string) => globals.storage.get(key) ?? null)
  globals.style.setProperty.mockClear()
  globals.style.removeProperty.mockClear()
})

describe('store boot preferences', () => {
  it('boots with defaults when localStorage reads are blocked', async () => {
    globals.getItem.mockImplementation(() => {
      throw new Error('storage access blocked')
    })

    const { state } = await bootStore()

    expect(state.flavor).toBe('neutral')
    expect(state.mode).toBe('live')
    expect(state.leftWidth).toBe(280)
    expect(state.rightWidth).toBe(320)
    expect(state.settings).toEqual(DEFAULT_SETTINGS)
  })

  it('applies and persists successive settings changes in the same turn', async () => {
    const { state, setSetting } = await bootStore()

    setSetting('fontSize', 18)
    setSetting('lineWidth', 900)

    expect(state.settings).toMatchObject({ fontSize: 18, lineWidth: 900 })
    expect(JSON.parse(globals.storage.get('opal-settings') ?? 'null')).toMatchObject({
      fontSize: 18,
      lineWidth: 900,
    })
    expect(globals.style.setProperty).toHaveBeenCalledWith('--opal-font-size', '18px')
    expect(globals.style.setProperty).toHaveBeenCalledWith('--readable-width', '900px')
  })

  it('restores independent module choices across boots and resets them to defaults', async () => {
    const store = await bootStore()
    const modules = {
      canvas: false,
      folders: false,
      diagrams: true,
      tables: false,
      toolbar: false,
      dataview: false,
      tasks: false,
      toc: false,
    }
    store.setSetting('modules', modules)
    store.setSetting('fontSize', 18)

    const restored = await bootStore()
    expect(restored.state.settings).toMatchObject({ modules, fontSize: 18 })
    restored.resetSettings()
    expect((await bootStore()).state.settings.modules).toEqual(DEFAULT_SETTINGS.modules)
  })

  it('uses default settings when persisted settings JSON is malformed', async () => {
    globals.storage.set('opal-settings', '{not-json')

    const { state } = await bootStore()

    expect(state.settings).toEqual(DEFAULT_SETTINGS)
  })

  it('honors valid preferences and clamps persisted sidebar widths', async () => {
    globals.storage.set('opal-flavor', 'latte')
    globals.storage.set('opal-mode', 'read')
    globals.storage.set('opal-left-w', '999')
    globals.storage.set('opal-right-w', '100')
    globals.storage.set(
      'opal-settings',
      JSON.stringify({
        accent: 'blue',
        fontSize: 18,
        lineWidth: 900,
        tabReusePreview: false,
      }),
    )

    const { state } = await bootStore()

    expect(state.flavor).toBe('latte')
    expect(state.mode).toBe('read')
    expect(state.leftWidth).toBe(520)
    expect(state.rightWidth).toBe(220)
    expect(state.settings).toMatchObject({
      accent: 'blue',
      fontSize: 18,
      lineWidth: 900,
      tabReusePreview: false,
    })
  })
})
