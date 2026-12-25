import { fetchAsset as embeddedAsset } from '../src/embeddedAssets'

// The Bun renderer tests exercise font loading from local fixture URLs.
// Vault drawings must never turn a remote reference into a test request.
export function fetchAsset(src: string | URL): Promise<Response> {
  if (src instanceof URL && src.protocol === 'file:') return self.fetch(src)
  return embeddedAsset(src)
}
