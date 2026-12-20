import { type Component, createEffect, createSignal, Show } from 'solid-js'
import { extensionOf, IMAGE_MIME_TYPES } from '../markdown/util'
import { activeDocument, activePath, getAdapter, state } from '../store'
import { nameOf } from '../vault/walk'
import './ImagePreview.css'

interface ImagePreviewProps {
  group: string
}

interface PreviewImage {
  url: string
  path: string
}

export const ImagePreview: Component<ImagePreviewProps> = (props) => {
  const path = () => activePath(props.group) ?? ''
  const [image, setImage] = createSignal<PreviewImage | null>(null)
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal<string | null>(null)

  let currentImage: PreviewImage | null = null
  const releaseImage = () => {
    if (!currentImage) return
    URL.revokeObjectURL(currentImage.url)
    currentImage = null
  }

  createEffect(
    () => ({
      currentPath: path(),
      adapter: getAdapter(),
      sourceStat: activeDocument(props.group)?.baseStat,
      vaultId: state.session?.vaultId,
    }),
    ({ currentPath, adapter, sourceStat, vaultId }) => {
      setImage(null)

      if (!currentPath || !adapter || !vaultId || !sourceStat) {
        setLoading(false)
        setError('This image is no longer available.')
        return
      }

      setError(null)
      setLoading(true)
      let disposed = false

      void adapter
        .readBinary(currentPath)
        .then(({ data }) => {
          if (disposed) return
          const type = IMAGE_MIME_TYPES[extensionOf(currentPath)] ?? 'application/octet-stream'
          currentImage = { url: URL.createObjectURL(new Blob([data], { type })), path: currentPath }
          setImage(currentImage)
        })
        .catch(() => {
          if (disposed) return
          setLoading(false)
          setError(`Couldn't preview ${nameOf(currentPath)}.`)
        })

      return () => {
        disposed = true
        releaseImage()
      }
    },
  )

  return (
    <div class='asset-preview' data-path={path()}>
      <Show when={loading()}>
        <p class='asset-preview-state' role='status'>
          Loading image…
        </p>
      </Show>
      <Show when={error()}>
        {(message) => (
          <p class='asset-preview-state error' role='alert'>
            {message()}
          </p>
        )}
      </Show>
      <Show when={image()} keyed>
        {(source) => (
          // SVG stays in the browser's inert image context; vault markup is never injected into the DOM.
          <img
            class={['asset-preview-image', { 'is-loading': loading() }]}
            src={source.url}
            alt={nameOf(source.path)}
            onLoad={() => {
              if (currentImage === source) setLoading(false)
            }}
            onError={() => {
              if (currentImage !== source) return
              releaseImage()
              setImage(null)
              setLoading(false)
              setError(`Couldn't preview ${nameOf(source.path)}.`)
            }}
          />
        )}
      </Show>
    </div>
  )
}
