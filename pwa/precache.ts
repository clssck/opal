export interface PrecacheAsset {
  url: string
  revision: string
}

export interface PrecacheManifest {
  entries: readonly string[]
  version: string
}

function normalizeAssetUrl(url: string): string {
  if (url === './') return './'
  const normalized = url.replaceAll('\\', '/').replace(/^\.\//, '').replace(/^\/+/, '')
  if (
    !normalized ||
    normalized === '.' ||
    normalized.split('/').includes('..') ||
    /^[a-z][a-z\d+.-]*:/i.test(normalized) ||
    normalized.includes('?') ||
    normalized.includes('#')
  ) {
    throw new Error(`Invalid precache asset URL: ${url}`)
  }
  return `./${normalized}`
}

// FNV-1a 64 is used only to name a cache from already content-addressed revisions.
// It is compact, stable across runtimes, and deliberately independent of file order.
function stableVersion(input: string): string {
  let hash = 0xcbf29ce484222325n
  for (const byte of new TextEncoder().encode(input)) {
    hash ^= BigInt(byte)
    hash = BigInt.asUintN(64, hash * 0x100000001b3n)
  }
  return `v1-${hash.toString(16).padStart(16, '0')}`
}

export function buildPrecacheManifest(assets: readonly PrecacheAsset[]): PrecacheManifest {
  const revisions = new Map<string, string>()
  for (const asset of assets) {
    const url = normalizeAssetUrl(asset.url)
    const existing = revisions.get(url)
    if (existing !== undefined && existing !== asset.revision) {
      throw new Error(`Conflicting revisions for precache asset: ${url}`)
    }
    revisions.set(url, asset.revision)
  }

  const records = [...revisions].sort(([left], [right]) => left.localeCompare(right))
  const entries = records.map(([url]) => url)
  const fingerprint = records.map(([url, revision]) => `${url}\0${revision}`).join('\n')

  return { entries, version: stableVersion(fingerprint) }
}
