import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import { getAdapter } from '../store'
import { extensionOf, isImagePath } from './util'

// Embed targets reference all kinds of files; only images get inlined.
const EMBED_RE = /!\[\[([^\]\n]+?)\]\]/g

// Without an explicit MIME, <img> can't render SVG (and sniffing varies), so
// stamp the blob type from the extension.
const MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
}

export interface LoadedImages {
  /** Embed target (no `#`/size suffix) -> object URL. */
  images: Map<string, string>
  /** Object URLs created here, for the caller to revoke. */
  blobs: string[]
}

// Pre-scan the body for image embeds, resolve each to a vault path, and load it
// as a blob: URL. The prod CSP forbids remote/self images, so vault images MUST
// travel through the adapter and an object URL — never a network request.
export async function loadEmbeddedImages(
  body: string,
  resolve: ResolveIndex,
  fromPath: string,
): Promise<LoadedImages> {
  const images = new Map<string, string>()
  const blobs: string[] = []
  const adapter = getAdapter()
  if (!adapter) return { images, blobs }

  const targets = new Map<string, string>() // embed target -> resolved vault path
  EMBED_RE.lastIndex = 0
  for (let m = EMBED_RE.exec(body); m; m = EMBED_RE.exec(body)) {
    const target = m[1].split('|')[0].split('#')[0].trim()
    if (!isImagePath(target) || targets.has(target)) continue
    const path = resolveLink(target, resolve, fromPath)
    if (path) targets.set(target, path)
  }
  if (targets.size === 0) return { images, blobs }

  await Promise.all(
    [...targets].map(async ([target, path]) => {
      try {
        const { data } = await adapter.readBinary(path)
        const url = URL.createObjectURL(new Blob([data], { type: MIME[extensionOf(target)] ?? '' }))
        images.set(target, url)
        blobs.push(url)
      } catch {
        // Missing/unreadable file -> renderer shows the embed as unresolved.
      }
    }),
  )
  return { images, blobs }
}
