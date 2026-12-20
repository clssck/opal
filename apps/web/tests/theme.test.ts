import { describe, expect, it } from 'vitest'

import { DEFAULT_FLAVOR, FLAVORS, isFlavor, PALETTES } from '../src/theme/catppuccin'

describe('theme flavors', () => {
  it('uses the restrained Neutral palette as the default', () => {
    expect(DEFAULT_FLAVOR).toBe('neutral')
    expect(FLAVORS[0]).toEqual({ id: 'neutral', label: 'Neutral', dark: true })
    expect(isFlavor('neutral')).toBe(true)
  })

  it('maps Neutral palette slots to the Astryx-inspired dark scale', () => {
    expect(PALETTES.neutral).toMatchObject({
      base: '#1b1b1b',
      crust: '#0a0a0a',
      surface0: '#262626',
      surface2: '#404040',
      text: '#fafafa',
      subtext0: '#a3a3a3',
      blue: '#a0caff',
      green: '#a6d2a2',
      red: '#ffc6c1',
      yellow: '#eec12f',
    })
  })

  it('exposes GitHub Dark as a first-class dark flavor', () => {
    expect(FLAVORS).toContainEqual({ id: 'github-dark', label: 'GitHub Dark', dark: true })
    expect(isFlavor('github-dark')).toBe(true)
  })

  it('maps GitHub Dark palette slots to the expected Primer values', () => {
    expect(PALETTES['github-dark']).toMatchObject({
      base: '#0d1117',
      crust: '#010409',
      surface0: '#161b22',
      surface2: '#30363d',
      text: '#e6edf3',
      subtext0: '#7d8590',
      blue: '#2f81f7',
      green: '#3fb950',
      red: '#f85149',
      yellow: '#d29922',
    })
  })
})
