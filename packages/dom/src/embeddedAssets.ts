// Vault canvases are self-contained. Never follow URLs supplied by a drawing.
export function fetchAsset(_src: string | URL): Promise<Response> {
  return Promise.reject(new Error('Vault canvases require embedded assets.'))
}
