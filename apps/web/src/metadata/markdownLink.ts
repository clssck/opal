import { type ResolveIndex, resolveLink } from './resolve'

// Inline links and images. Give each scanner its own lastIndex.
export function markdownLinkPattern(): RegExp {
  return /(!?)\[((?:\\.|[^\]\\\n])*)\]\(([^)\n]*)\)/g
}

export function markdownLabel(label: string): string {
  return label.replace(/\\([!-/:-@[-`{-~])/g, '$1')
}

function decode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

const EXTERNAL = /^(?:[a-z][\w+.-]*:|[/\\]{2})/i

// LinkRef targets also carry wiki headings/block references. Escape literal
// filename delimiters before storing them so graph and backlink lookups can
// distinguish them from references, without decoding wiki paths like 100%23.
export function markdownTarget(href: string): string | null {
  if (EXTERNAL.test(href)) return null
  const hash = href.indexOf('#')
  const path = decode(hash < 0 ? href : href.slice(0, hash))
  if (!path) return null
  return path.replace(/[#^]/g, '\\$&').replace(/^(\.?\/)?(\s)/, '$1\\$2')
}

export function resolveMarkdownNote(href: string, index: ResolveIndex, fromPath: string) {
  const target = markdownTarget(href)
  if (!target || !/\.md$/i.test(target)) return null
  const path = resolveLink(target, index, fromPath)
  if (!path || !/\.md$/i.test(path)) return null
  // Both click handlers split data-target on the first literal '#'. Keep the
  // path encoded and decode only the heading text for openFileAtHeading.
  const hash = href.indexOf('#')
  return { path, target: hash < 0 ? href : href.slice(0, hash + 1) + decode(href.slice(hash + 1)) }
}
