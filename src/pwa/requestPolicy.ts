export type ServiceWorkerRoute =
  | 'passthrough'
  | 'navigation-network-first'
  | 'hashed-asset-cache-first'
  | 'same-origin-stale-while-revalidate'

export interface RoutableRequest {
  method: string
  url: string
  mode?: string
  hasRangeHeader?: boolean
}

const HASHED_ASSET_PATH = /\/assets\/(?:[^/]+\/)*[^/]+-[a-z\d_-]{6,}\.[^/]+$/i

export function serviceWorkerRoute(
  request: RoutableRequest,
  serviceWorkerOrigin: string,
): ServiceWorkerRoute {
  if (request.method.toUpperCase() !== 'GET' || request.hasRangeHeader) return 'passthrough'

  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return 'passthrough'
  }

  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.origin !== serviceWorkerOrigin
  ) {
    return 'passthrough'
  }
  if (request.mode === 'navigate') return 'navigation-network-first'
  if (HASHED_ASSET_PATH.test(url.pathname)) return 'hashed-asset-cache-first'
  return 'same-origin-stale-while-revalidate'
}
