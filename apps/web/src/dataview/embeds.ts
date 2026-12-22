import type { DvLink } from '@opal/core/dataview'
import { embeddedNoteText } from '@opal/core/dataview/embed'
import { EmbeddedImageLoader } from '../markdown/imageLoader'
import { extensionOf, IMAGE_MIME_TYPES } from '../markdown/util'
import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import type { VaultAdapter } from '../vault/adapter'

function isLocalPath(path: string): boolean {
  return (
    !/^(?:\/|[a-z][a-z\d+.-]*:)/i.test(path) &&
    !path.includes('\\') &&
    !path.includes('\0') &&
    !path.split('/').includes('..')
  )
}

// Only the DQL renderer can register a link. The HTML marker is a one-use
// correlation id, not a path or a request to read anything from the vault.
export class DataviewEmbeds {
  private links = new Map<string, DvLink>()
  private nonce?: string
  private disposed = false
  private readonly controller = new AbortController()
  private readonly imageLoader: EmbeddedImageLoader | null
  private unlinkSignal?: () => void
  readonly blobs: string[] = []

  constructor(
    private readonly adapter: Pick<VaultAdapter, 'read' | 'readBinary' | 'stat'> | null,
    private readonly resolve: ResolveIndex,
    private readonly fromPath: string,
    signal?: AbortSignal,
  ) {
    if (signal?.aborted) this.controller.abort(signal.reason)
    else if (signal) {
      const abort = () => this.controller.abort(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      this.unlinkSignal = () => signal.removeEventListener('abort', abort)
    }
    this.imageLoader = adapter ? new EmbeddedImageLoader(adapter, this.controller.signal) : null
  }

  readonly mark = (link: DvLink): string => {
    this.nonce ??= crypto.randomUUID()
    const marker = `${this.nonce}-${this.links.size}`
    this.links.set(marker, link)
    return marker
  }

  get pending(): boolean {
    return this.links.size > 0
  }

  async mount(root: ParentNode, isCurrent: () => boolean): Promise<void> {
    const adapter = this.adapter
    const files = new Map<string, Promise<Blob | string | null>>()
    const work: Promise<{
      slot: HTMLElement
      anchor: Element
      link: DvLink
      path: string
      file: Blob | string | null
    }>[] = []
    for (const slot of root.querySelectorAll<HTMLElement>('[data-dv-embed]')) {
      const marker = slot.getAttribute('data-dv-embed')!
      slot.removeAttribute('data-dv-embed')
      const link = this.links.get(marker)
      this.links.delete(marker)
      const anchor = slot.firstElementChild
      if (!link || !anchor?.matches('a.internal-link') || this.disposed || !isCurrent()) continue
      const target = link.path.trim() || (link.target.startsWith('#') ? this.fromPath : '')
      if (!target || !isLocalPath(target)) continue
      const path = resolveLink(target, this.resolve, this.fromPath)
      if (!path || !isLocalPath(path)) continue
      anchor.setAttribute('data-path', path)
      if (!adapter) continue
      const ext = extensionOf(path)
      const type = Object.hasOwn(IMAGE_MIME_TYPES, ext) ? IMAGE_MIME_TYPES[ext] : undefined
      if (!type && ext !== 'md') continue
      let load = files.get(path)
      if (!load) {
        load = (
          type
            ? this.imageLoader!.load(path)
            : adapter.read(path).then(({ content }) => content)
        ).catch(() => null)
        files.set(path, load)
      }
      work.push(load.then((file) => ({ slot, anchor, link, path, file })))
    }
    this.links.clear()
    const loaded = await Promise.all(work)
    if (this.disposed || !isCurrent()) return

    // Mint object URLs only once we have a still-current render to own them.
    const urls = new Map<string, string>()
    for (const { slot, anchor, link, path, file } of loaded) {
      if (file === null || !root.contains(slot)) continue
      if (typeof file === 'string') {
        const text = embeddedNoteText(file, link.target)
        if (!text) continue
        const preview = slot.ownerDocument.createElement('span')
        preview.className = 'dv-embed-preview'
        preview.tabIndex = 0
        preview.setAttribute('role', 'region')
        preview.setAttribute('aria-label', link.label)
        preview.textContent = text
        slot.append(preview)
      } else {
        let url = urls.get(path)
        if (!url) {
          url = URL.createObjectURL(file)
          this.blobs.push(url)
          urls.set(path, url)
        }
        const image = slot.ownerDocument.createElement('img')
        image.className = 'dv-embed-image'
        image.alt = '' // The accompanying link already supplies the label.
        image.src = url
        anchor.prepend(image)
      }
    }
  }

  dispose(): void {
    this.disposed = true
    this.controller.abort(new DOMException('Embedded image render disposed', 'AbortError'))
    this.unlinkSignal?.()
    this.unlinkSignal = undefined
    this.links.clear()
    for (const url of this.blobs) URL.revokeObjectURL(url)
    this.blobs.length = 0
  }
}
