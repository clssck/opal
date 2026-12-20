import { type CanvasView, mountCanvas } from '@opal/canvas-ui'
import { isNotePath, parseCanvas } from '@opal/canvas-ui/file'
import { type Component, createEffect, createSignal, onCleanup, Show, untrack } from 'solid-js'
import {
  activePath,
  documentForPath,
  getAdapter,
  notify,
  openFile,
  overwriteConflict,
  readNoteForExport,
  reloadFromDisk,
  setDocContent,
  state,
  useRecoveredDraft,
  vaultTree,
} from '../store'
import { markdownFilesForTree } from '../tree'
import { isIgnoredName } from '../vault/walk'
import { Button } from './ui/button'

// A portable canvas can come from another vault. Only accept paths that the
// vault could expose through its note picker, even before discovery finishes.
function isVaultNote(path: string): boolean {
  return isNotePath(path) && !path.split('/').some(isIgnoredName)
}

async function saveExport(name: string, blob: Blob): Promise<void> {
  const link = document.createElement('a')
  const url = URL.createObjectURL(blob)
  link.download = name
  link.href = url
  document.body.append(link)
  try {
    link.click()
  } finally {
    link.remove()
    // Let the browser take ownership of the download before revoking its URL.
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}

// PaneLayout keys this component by path. Keep a single view (and its undo
// stack) through local commits, saves, and edits from a second pane.
export const CanvasPane: Component<{ group: string; path: string }> = (props) => {
  const { group, path } = props
  const adapter = getAdapter()
  const current = () =>
    getAdapter() === adapter && state.settings.modules.canvas && activePath(group) === path
  const doc = () => documentForPath(path)
  const [error, setError] = createSignal<string | null>(null)
  let container!: HTMLDivElement
  let view: CanvasView | undefined
  let revision = 0

  const destroy = (): void => {
    // Cleanup can commit inline edits. Keep the captured document/revision
    // valid until the view has flushed; never use the newly active tab here.
    view?.destroy()
    view = undefined
  }
  onCleanup(destroy)

  const sync = (): void => {
    const document = doc()
    if (!current() || !document) return
    try {
      if (view) view.setSource(document.content)
      else {
        view = mountCanvas(container, {
          path,
          source: document.content,
          onChange(source) {
            const editor = view
            if (!editor || getAdapter() !== adapter) return
            if (!setDocContent(path, source, revision)) {
              // A newer revision or a freeze can arrive before the next effect.
              // Don't re-enter the canvas while it's calling its host.
              queueMicrotask(() => {
                if (view === editor) sync()
              })
              return
            }
            revision = doc()?.revision ?? revision
          },
          listNotes: () =>
            current() ? markdownFilesForTree(vaultTree()).map((file) => file.path) : [],
          async readNote(target) {
            if (!current() || !isVaultNote(target)) throw new Error('Invalid vault note path.')
            return (await readNoteForExport(target)).content
          },
          openNote(target) {
            if (!current()) return
            if (!isVaultNote(target)) return notify('Invalid vault note path.')
            void openFile(target, { groupId: group, preview: false })
          },
          saveExport,
        })
      }
      revision = document.revision
      view.setReadOnly(state.editorMutationFrozen || !!document.conflict)
      setError(null)
    } catch (reason) {
      // A malformed external replacement must never leave the old editor live.
      destroy()
      container.replaceChildren()
      const message = reason instanceof Error ? reason.message : String(reason)
      setError(message.slice(0, 240) || 'The canvas editor could not open this file.')
    }
  }
  createEffect(
    () => {
      const document = doc()
      return [document?.revision, document?.content, document?.conflict, state.editorMutationFrozen]
    },
    () => untrack(sync),
  )

  const keepLocal = (): void => {
    const document = doc()
    if (!current() || !document?.conflict || state.editorMutationFrozen) return
    const recovered = document.conflict.kind === 'recovered-draft'
    const source = recovered ? state.session?.drafts[path]?.content : document.content
    try {
      parseCanvas(source ?? '')
    } catch {
      notify('This local canvas is invalid. The disk version was not overwritten.')
      return
    }
    if (recovered) useRecoveredDraft(path)
    else void overwriteConflict(path)
  }

  return (
    <>
      <Show when={doc()?.conflict}>
        {(conflict) => (
          <div
            class='flex flex-wrap items-center gap-2 border-b border-border p-2 text-sm'
            role='alert'
          >
            <span class='flex-1'>This canvas has a different version on disk.</span>
            <Button
              variant='secondary'
              size='sm'
              disabled={state.editorMutationFrozen}
              onClick={() => void reloadFromDisk(path)}
            >
              Use disk
            </Button>
            <Button size='sm' disabled={state.editorMutationFrozen} onClick={keepLocal}>
              {conflict().kind === 'recovered-draft' ? 'Use recovered draft' : 'Keep mine'}
            </Button>
          </div>
        )}
      </Show>
      <Show when={error()}>
        {(message) => (
          <div class='opal-empty overflow-auto' role='alert'>
            <div class='max-w-md break-words'>
              <h2>Couldn’t open this canvas</h2>
              <p>{message()}</p>
              <p>Check the file and reopen it. The original has not been changed.</p>
            </div>
          </div>
        )}
      </Show>
      <div class='min-h-0 min-w-0 flex-1 overflow-hidden' ref={container} hidden={!!error()} />
    </>
  )
}
