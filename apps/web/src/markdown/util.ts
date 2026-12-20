// Small shared helpers for the reading-view markdown pipeline.

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
}

// Escapes text for safe insertion into HTML text nodes and double-quoted
// attributes. DOMPurify is the real guard, but escaping keeps our own generated
// markup well-formed when a target/alias/value contains markup characters.
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch])
}

// Image extensions Obsidian embeds inline. Loaded as blob: URLs (CSP blocks
// remote/self images), never via a network request.
export const IMAGE_EXTENSIONS: readonly string[] = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'svg',
  'webp',
  'bmp',
  'avif',
  'ico',
]

export const IMAGE_MIME_TYPES: Readonly<Record<string, string>> = {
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

export function extensionOf(path: string): string {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  if (dot <= slash + 1) return ''
  return path.slice(dot + 1).toLowerCase()
}

export function isYamlPath(path: string): boolean {
  const ext = extensionOf(path)
  return ext === 'yaml' || ext === 'yml'
}

export function isImagePath(path: string): boolean {
  return IMAGE_EXTENSIONS.includes(extensionOf(path))
}
