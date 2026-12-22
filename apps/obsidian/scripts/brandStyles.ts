/// <reference types="bun" />
import { brands } from '../../../packages/canvas/ui/src/icons.generated'

// Obsidian installs just main.js, styles.css and manifest.json. Move the largest
// offline artwork into the stylesheet so both assets fit on Sync Standard.
const rules = Object.entries(brands).map(([key, data]) => {
  if (!/^[a-z-]+:[a-z0-9-]+$/.test(key)) throw new Error(`Invalid icon chunk: ${key}`)
  return `[data-opal-brand="${key}"]{--opal-brand:"${data}"}`
})
await Bun.write('.cache/brands.css', rules.join('\n'))
