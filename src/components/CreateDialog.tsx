import { type Component, createMemo, createSignal, createUniqueId, For } from 'solid-js'
import { Button } from '~/components/ui/button'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeCreator, createFolder, createNote, vaultTree } from '../store'
import { collectFolders, entryNameError, findFolder, uniqueChildName } from '../tree'
import { ensureMdExt } from '../vault/walk'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

// Floating window for creating a note/folder: choose the NAME and the
// DESTINATION folder before anything is written. Mounted (keyed) by AppShell
// only while state.creator is set, so its signals start fresh on every open.
export const CreateDialog: Component<{ kind: 'note' | 'folder'; folder: string }> = (props) => {
  const isNote = props.kind === 'note'
  const suggested = isNote
    ? uniqueChildName(findFolder(vaultTree(), props.folder), 'Untitled', 'md').replace(/\.md$/i, '')
    : uniqueChildName(findFolder(vaultTree(), props.folder), 'New folder', '')
  const [name, setName] = createSignal(suggested)
  const [folder, setFolder] = createSignal(props.folder)
  let input: HTMLInputElement | undefined
  const previewId = createUniqueId()

  const folders = createMemo(() => collectFolders(vaultTree()))
  const destFolder = createMemo(() => findFolder(vaultTree(), folder()))
  const finalName = createMemo(() => {
    const n = name().trim()
    return isNote ? ensureMdExt(n) : n
  })
  const error = createMemo(() => entryNameError(destFolder(), props.kind, name()))
  const previewPath = createMemo(() => {
    const dest = folder()
    return dest ? `${dest}/${finalName()}` : finalName()
  })

  const submit = async (): Promise<void> => {
    if (error() != null) return
    const ok = isNote ? await createNote(folder(), name()) : await createFolder(folder(), name())
    if (ok) closeCreator()
  }

  return (
    <OverlayDialog
      onClose={closeCreator}
      class="ov-create"
      title={isNote ? 'New note' : 'New folder'}
      titleClass="ov-create-title"
      description={
        isNote
          ? 'Choose a name and destination folder for the note.'
          : 'Choose a name and destination folder.'
      }
      descriptionClass="ov-create-desc"
      initialFocus={() => input}
      selectInitial
    >
      <form
        class="ov-create-form"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <label class="ov-field">
          <span class="ov-label">Name</span>
          <TextField>
            <TextFieldInput
              ref={input}
              value={name()}
              placeholder={isNote ? 'Untitled' : 'New folder'}
              aria-describedby={previewId}
              aria-invalid={error() != null}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </TextField>
        </label>

        <label class="ov-field">
          <span class="ov-label">Location</span>
          <select
            class="ov-select"
            value={folder()}
            onChange={(e) => setFolder(e.currentTarget.value)}
          >
            <option value="">Vault root</option>
            <For each={folders()}>{(f) => <option value={f}>{f}</option>}</For>
          </select>
        </label>

        <p
          id={previewId}
          class="ov-preview"
          classList={{ bad: error() != null }}
          aria-live="polite"
        >
          {error() ?? previewPath()}
        </p>

        <div class="ov-foot">
          <Button type="button" variant="ghost" onClick={() => closeCreator()}>
            Cancel
          </Button>
          <Button type="submit" disabled={error() != null}>
            Create
          </Button>
        </div>
      </form>
    </OverlayDialog>
  )
}
