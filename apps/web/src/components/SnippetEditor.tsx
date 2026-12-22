import { snippetsProblem } from '@opal/core/snippets'
import { createSignal, createUniqueId, onSettled, Show, untrack } from 'solid-js'
import { Button } from '~/components/ui/button'
import { notify, type SnippetSession } from '../store'

const SAVE_FAILED = 'Could not save. Check the file for changes and reopen it before editing again.'

/** The inline editor for the snippets file, matching the Obsidian settings one. */
export function SnippetEditor(props: { session: SnippetSession; onClose: () => void }) {
  const session = untrack(() => props.session)
  const headingId = createUniqueId()
  const helpId = createUniqueId()
  const errorId = createUniqueId()
  let root!: HTMLDivElement
  let input!: HTMLTextAreaElement
  // Signals are batched, so a second click is stopped by a plain flag.
  let busy = false
  let failed = false
  const [saving, setSaving] = createSignal(false)
  const [locked, setLocked] = createSignal(false)
  const [invalid, setInvalid] = createSignal(false)
  const [error, setError] = createSignal('')

  onSettled(() => {
    input.focus()
    root.scrollIntoView?.({ block: 'nearest' })
  })

  const save = async (): Promise<void> => {
    if (busy || failed) return
    const text = input.value
    const problem = snippetsProblem(text)
    // The buttons are disabled while saving; keep the focus in the editor.
    input.focus()
    if (problem) {
      setError(
        `${problem}. Use a YAML map of letters, numbers or underscores to plain text, e.g. btw: by the way.`,
      )
      setInvalid(true)
      return
    }
    busy = true
    setSaving(true)
    setInvalid(false)
    setError('')
    try {
      await session.save(text)
      if (root.isConnected) props.onClose()
    } catch {
      // The draft stays, read-only, so it can be copied before reopening.
      failed = true
      setLocked(true)
      setError(SAVE_FAILED)
      if (!root.isConnected) notify(`${session.path}: ${SAVE_FAILED}`)
    } finally {
      busy = false
      setSaving(false)
    }
  }

  return (
    <div
      ref={root}
      class='settings-snippet'
      role='group'
      aria-labelledby={headingId}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return
        // Escape leaves the editor, not the whole Settings window.
        e.preventDefault()
        if (!busy && !e.repeat) props.onClose()
      }}
    >
      <div>
        <h4 class='settings-label settings-snippet-title' id={headingId}>
          {session.create ? `Create ${session.path}` : `Edit ${session.path}`}
        </h4>
        <p class='settings-help' id={helpId}>
          One trigger: expansion per line. Quote values containing a colon or #.
        </p>
      </div>
      <textarea
        ref={(el) => {
          input = el
          el.value = session.source
        }}
        class='settings-snippet-input'
        aria-label='YAML substitutions'
        aria-describedby={error() ? `${helpId} ${errorId}` : helpId}
        aria-invalid={invalid() ? 'true' : undefined}
        readonly={saving() || locked()}
        spellcheck={false}
        autocomplete='off'
        rows={10}
      />
      <div id={errorId} class='settings-error' role='alert'>
        <Show when={error()}>{error()}</Show>
      </div>
      <div class='settings-actions'>
        <Button variant='secondary' disabled={saving()} onClick={() => props.onClose()}>
          Cancel
        </Button>
        <Button disabled={saving() || locked()} onClick={() => void save()}>
          {session.create ? 'Create' : 'Save'}
        </Button>
      </div>
    </div>
  )
}
