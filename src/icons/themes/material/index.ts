import type { IconTheme } from '../../types'
import { resolveMaterialIconId } from './resolve'

// SVGs are inlined as strings (not <img>) so icons render straight from the JS
// bundle with no network fetch — this keeps the app's connect-src 'none' /
// img-src CSP untouched and works fully offline.
const svgs = import.meta.glob('./svg/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

export const materialTheme: IconTheme = {
  id: 'material',
  label: 'Material',
  resolve(ctx) {
    const id = resolveMaterialIconId(ctx)
    return { kind: 'svg', markup: svgs[`./svg/${id}.svg`] ?? svgs['./svg/file.svg'] ?? '' }
  },
}
