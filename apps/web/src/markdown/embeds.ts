import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import { getAdapter } from '../store'
import { EmbeddedImageLoader, MAX_EMBEDDED_IMAGE_TARGETS } from './imageLoader'
import { isImagePath } from './util'

// Embed targets reference all kinds of files; only images get inlined.
const EMBED_RE = /!\[\[([^\]\n]+?)\]\]/g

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
  signal?: AbortSignal,
): Promise<LoadedImages> {
  const images = new Map<string, string>()
  const blobs: string[] = []
  const adapter = getAdapter()
  if (!adapter) return { images, blobs }

  const targets = new Map<string, string[]>() // resolved vault path -> embed target spellings
  const seenTargets = new Set<string>()
  EMBED_RE.lastIndex = 0
  for (let m = EMBED_RE.exec(body); m; m = EMBED_RE.exec(body)) {
    const target = m[1].split('|')[0].split('#')[0].trim()
    if (!isImagePath(target) || seenTargets.has(target)) continue
    const path = resolveLink(target, resolve, fromPath)
    if (!path) continue
    seenTargets.add(target)
    const aliases = targets.get(path)
    if (aliases) aliases.push(target)
    else targets.set(path, [target])
    if (seenTargets.size >= MAX_EMBEDDED_IMAGE_TARGETS) break
  }
  if (targets.size === 0) return { images, blobs }

  const loader = new EmbeddedImageLoader(adapter, signal)
  await Promise.all(
    [...targets].map(async ([path, aliases]) => {
      try {
        const blob = await loader.load(path)
        if (!blob || signal?.aborted) return
        const url = URL.createObjectURL(blob)
        for (const target of aliases) images.set(target, url)
        blobs.push(url)
      } catch {
        // Missing/unreadable file -> renderer shows the embed as unresolved.
      }
    }),
  )
  return { images, blobs }
}
