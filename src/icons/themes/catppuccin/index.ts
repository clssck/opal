import type { IconTheme } from '../../types'
import { resolveCatppuccinIconId } from './resolve'

// SVGs inlined as ?raw strings (see ../material/index.ts), keyed by Catppuccin
// flavor subdir. Non-Catppuccin app themes reuse mocha assets.
const svgs = import.meta.glob('./svg/**/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

type CatppuccinSvgFlavor = 'latte' | 'frappe' | 'macchiato' | 'mocha'

function catppuccinSvgFlavor(flavor: unknown): CatppuccinSvgFlavor {
  switch (flavor) {
    case 'latte':
    case 'frappe':
    case 'macchiato':
    case 'mocha':
      return flavor
    default:
      return 'mocha'
  }
}

export const catppuccinTheme: IconTheme = {
  id: 'catppuccin',
  label: 'Catppuccin',
  resolve(ctx) {
    const flavor = catppuccinSvgFlavor(ctx.flavor)
    const id = resolveCatppuccinIconId(ctx)
    return {
      kind: 'svg',
      markup:
        svgs[`./svg/${flavor}/${id}.svg`] ??
        svgs[`./svg/${flavor}/_file.svg`] ??
        svgs['./svg/mocha/_file.svg'] ??
        '',
    }
  },
}
