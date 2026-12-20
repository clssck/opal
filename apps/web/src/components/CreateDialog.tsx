import { CANVAS_EXTENSION } from '@opal/core/modules'
import { type Component, createMemo, createSignal, createUniqueId, For, untrack } from 'solid-js'
import { Button } from '~/components/ui/button'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import {
  closeCreator,
  createCanvas,
  createFolder,
  createNote,
  type CreatorState,
  state,
  vaultTree,
} from '../store'
import { entryName, entryNameError, findFolder, foldersForTree, uniqueChildName } from '../tree'
import { basenameOf } from '../vault/walk'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

// Keyed by AppShell so the form starts fresh for each creation request.
export const CreateDialog: Component<CreatorState> = (props) => {
  // The keyed host remounts this form for each request. Seed the name once:
  // vault discovery must not overwrite edits when its tree snapshot changes.
  const { kind, initialFolder, suggested } = untrack(() => {
    const { kind, folder } = props
    const parent = findFolder(vaultTree(), folder)
    const ext = kind === 'note' ? 'md' : kind === 'canvas' ? CANVAS_EXTENSION : ''
    const template = kind === 'folder' ? 'New folder' : 'Untitled'
    const unique = uniqueChildName(parent, template, ext)
    return { kind, initialFolder: folder, suggested: ext ? basenameOf(unique) : unique }
  })
  const [name, setName] = createSignal(suggested)
  const [folder, setFolder] = createSignal(initialFolder)
  let input!: HTMLInputElement
  let destination!: HTMLSelectElement
  let submitting = false
  const previewId = createUniqueId()

  const folders = createMemo(() => foldersForTree(vaultTree()))
  const destFolder = createMemo(() => findFolder(vaultTree(), folder()))
  const finalName = createMemo(() => entryName(kind, name().trim()))
  const disabled = () => kind === 'canvas' && !state.settings.modules.canvas
  const error = createMemo(() => entryNameError(destFolder(), kind, name()))
  const previewPath = createMemo(() => {
    const dest = folder()
    return dest ? `${dest}/${finalName()}` : finalName()
  })

  const submit = async (): Promise<void> => {
    if (submitting || disabled() || destination.selectedIndex < 0) return
    // Native submission can happen before the input signals have settled.
    const dest = destination.value
    const draft = input.value
    if (entryNameError(findFolder(vaultTree(), dest), kind, draft) != null) return
    submitting = true
    try {
      const create = kind === 'note' ? createNote : kind === 'canvas' ? createCanvas : createFolder
      const ok = await create(dest, draft)
      if (ok && input.isConnected) closeCreator()
    } finally {
      submitting = false
    }
  }

  return (
    <OverlayDialog
      onClose={closeCreator}
      class='ov-create'
      title={`New ${kind}`}
      titleClass='ov-create-title'
      description={`Choose a name and destination folder for the ${kind}.`}
      descriptionClass='ov-create-desc'
      initialFocus={() => input}
      selectInitial
    >
      <form
        class='ov-create-form'
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label class='ov-field'>
          <span class='ov-label'>Name</span>
          <TextField>
            <TextFieldInput
              ref={(el) => {
                input = el
              }}
              value={name()}
              placeholder={kind === 'folder' ? 'New folder' : 'Untitled'}
              aria-describedby={previewId}
              aria-invalid={error() != null ? 'true' : 'false'}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </TextField>
        </label>

        <label class='ov-field'>
          <span class='ov-label'>Location</span>
          <select
            ref={destination}
            class='ov-select'
            value={folder()}
            onChange={(e) => setFolder(e.currentTarget.value)}
          >
            <option value=''>Vault root</option>
            <For each={folders()}>{(f) => <option value={f}>{f}</option>}</For>
          </select>
        </label>

        <p id={previewId} class={['ov-preview', { bad: error() != null }]} aria-live='polite'>
          {disabled()
            ? 'Enable Canvas in Settings → Modules to create a board.'
            : (error() ?? previewPath())}
        </p>

        <div class='ov-foot'>
          <Button type='button' variant='ghost' onClick={() => closeCreator()}>
            Cancel
          </Button>
          <Button type='submit' disabled={disabled() || error() != null}>
            Create
          </Button>
        </div>
      </form>
    </OverlayDialog>
  )
}
