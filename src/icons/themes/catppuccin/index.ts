import type { IconTheme } from '../../types'
import { resolveCatppuccinIconId } from './resolve'

// SVGs inlined as ?raw strings (see ../material/index.ts), keyed by flavor
// subdir so the pack tracks the active Catppuccin flavor (ctx.flavor).
const svgs = import.meta.glob('./svg/**/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

export const catppuccinTheme: IconTheme = {
  id: 'catppuccin',
  label: 'Catppuccin',
  resolve(ctx) {
    const flavor = ctx.flavor ?? 'mocha'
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
