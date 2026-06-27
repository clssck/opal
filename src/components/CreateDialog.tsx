import { Motion } from '@motionone/solid'
import { type Component, createMemo, createSignal, For, onMount } from 'solid-js'
import { Button } from '~/components/ui/button'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeCreator, createFolder, createNote, state } from '../store'
import { collectFolders, entryNameError, findFolder, uniqueChildName } from '../tree'
import { ensureMdExt } from '../vault/walk'
import './Overlay.css'

// Floating window for creating a note/folder: choose the NAME and the
// DESTINATION folder before anything is written. Mounted (keyed) by AppShell
// only while state.creator is set, so its signals start fresh on every open.
export const CreateDialog: Component<{ kind: 'note' | 'folder'; folder: string }> = (props) => {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const isNote = props.kind === 'note'
  const suggested = isNote
    ? uniqueChildName(findFolder(state.tree, props.folder), 'Untitled', 'md').replace(/\.md$/i, '')
    : uniqueChildName(findFolder(state.tree, props.folder), 'New folder', '')
  const [name, setName] = createSignal(suggested)
  const [folder, setFolder] = createSignal(props.folder)
  let input: HTMLInputElement | undefined
  onMount(() => {
    input?.focus()
    input?.select()
  })

  const folders = createMemo(() => collectFolders(state.tree))
  const destFolder = createMemo(() => findFolder(state.tree, folder()))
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

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Enter') {
      e.preventDefault()
      void submit()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      closeCreator()
    }
  }

  return (
    <div class="ov-backdrop">
      <button type="button" class="ov-dismiss" aria-label="Close" onClick={() => closeCreator()} />
      <Motion.div
        class="ov-panel ov-create bg-popover border border-border rounded-lg shadow-lg text-popover-foreground"
        initial={reduce ? false : { opacity: 0, y: -10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={reduce ? { duration: 0 } : { duration: 0.16, easing: [0.16, 1, 0.3, 1] }}
      >
        <h2 class="ov-create-title">{isNote ? 'New note' : 'New folder'}</h2>

        <label class="ov-field">
          <span class="ov-label">Name</span>
          <TextField>
            <TextFieldInput
              ref={input}
              value={name()}
              placeholder={isNote ? 'Untitled' : 'New folder'}
              onInput={(e) => setName(e.currentTarget.value)}
              onKeyDown={onKey}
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

        <p class="ov-preview" classList={{ bad: error() != null }}>
          {error() ?? previewPath()}
        </p>

        <div class="ov-foot">
          <Button variant="ghost" onClick={() => closeCreator()}>
            Cancel
          </Button>
          <Button onClick={() => void submit()} disabled={error() != null}>
            Create
          </Button>
        </div>
      </Motion.div>
    </div>
  )
}
