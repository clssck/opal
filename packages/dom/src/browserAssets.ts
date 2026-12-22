// The renderer runs in both the Web window and its dedicated worker.
export function fetchAsset(src: string | URL): Promise<Response> {
  return self.fetch(src, { credentials: 'same-origin' })
}
