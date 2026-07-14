import { type Component, createEffect, createSignal, onCleanup, Show } from 'solid-js'
import { extensionOf, IMAGE_MIME_TYPES } from '../markdown/util'
import { activeDocument, activePath, getAdapter, state } from '../store'
import { nameOf } from '../vault/walk'
import './ImagePreview.css'

interface ImagePreviewProps {
  group: string
}

export const ImagePreview: Component<ImagePreviewProps> = (props) => {
  const path = () => activePath(props.group) ?? ''
  const [url, setUrl] = createSignal<string | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal<string | null>(null)

  createEffect(() => {
    const currentPath = path()
    const adapter = getAdapter()
    const sourceStat = activeDocument(props.group)?.baseStat
    const vaultId = state.session?.vaultId
    let disposed = false
    let objectUrl: string | null = null

    setUrl(null)
    setError(null)
    setLoading(true)

    if (!currentPath || !adapter || !vaultId || !sourceStat) {
      setLoading(false)
      setError('This image is no longer available.')
      return
    }

    void adapter
      .readBinary(currentPath)
      .then(({ data }) => {
        const type = IMAGE_MIME_TYPES[extensionOf(currentPath)] ?? 'application/octet-stream'
        const nextUrl = URL.createObjectURL(new Blob([data], { type }))
        if (disposed) {
          URL.revokeObjectURL(nextUrl)
          return
        }
        objectUrl = nextUrl
        setUrl(nextUrl)
      })
      .catch(() => {
        if (disposed) return
        setLoading(false)
        setError(`Couldn't preview ${nameOf(currentPath)}.`)
      })

    onCleanup(() => {
      disposed = true
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    })
  })

  return (
    <div class="asset-preview" data-path={path()}>
      <Show when={loading()}>
        <p class="asset-preview-state" role="status">
          Loading image…
        </p>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class="asset-preview-state error" role="alert">
            {message()}
          </p>
        )}
      </Show>
      <Show when={url()}>
        {(source) => (
          // SVG stays in the browser's inert image context; vault markup is never injected into the DOM.
          <img
            class="asset-preview-image"
            classList={{ 'is-loading': loading() }}
            src={source()}
            alt={nameOf(path())}
            onLoad={() => setLoading(false)}
            onError={() => {
              URL.revokeObjectURL(source())
              setUrl(null)
              setLoading(false)
              setError(`Couldn't preview ${nameOf(path())}.`)
            }}
          />
        )}
      </Show>
    </div>
  )
}
