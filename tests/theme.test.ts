import { describe, expect, it } from 'vitest'

import { FLAVORS, isFlavor, PALETTES } from '../src/theme/catppuccin'

describe('theme flavors', () => {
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
