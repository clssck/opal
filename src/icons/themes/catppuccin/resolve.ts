import { extensionCandidates } from '../../match'
import type { IconCtx } from '../../types'
import {
  defaults,
  fileExtensions,
  fileNames,
  folderNames,
  folderNamesExpanded,
} from './associations.generated'

// Pure association lookup -> catppuccin icon id (the ./svg/<flavor>/<id>.svg basename).
//   folders: exact name (open/closed variant) else generic folder
//   files:   exact name, then longest-to-shortest compound extension, else file
// Kept free of the SVG glob so it runs in plain Node (tests) and is trivially
// verifiable in isolation.
export function resolveCatppuccinIconId(ctx: IconCtx): string {
  if (ctx.kind === 'folder') {
    const key = ctx.name.toLowerCase()
    if (ctx.expanded) return folderNamesExpanded[key] ?? defaults.folderExpanded
    return folderNames[key] ?? defaults.folder
  }
  const byName = fileNames[ctx.name.toLowerCase()]
  if (byName) return byName
  for (const cand of extensionCandidates(ctx.name)) {
    const byExt = fileExtensions[cand]
    if (byExt) return byExt
  }
  return defaults.file
}
