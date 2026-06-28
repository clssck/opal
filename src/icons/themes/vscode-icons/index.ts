import type { IconTheme } from '../../types'
import { resolveVscodeIconsIconId } from './resolve'

// SVGs inlined as ?raw strings (see ../material/index.ts) — no network, CSP-safe.
const svgs = import.meta.glob('./svg/*.svg', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

export const vscodeIconsTheme: IconTheme = {
  id: 'vscode-icons',
  label: 'VS Code',
  resolve(ctx) {
    const id = resolveVscodeIconsIconId(ctx)
    return { kind: 'svg', markup: svgs[`./svg/${id}.svg`] ?? svgs['./svg/default_file.svg'] ?? '' }
  },
}
