import { isToolbarKey, toolbarIndex } from '@opal/core/toolbar-navigation'
import { BookOpen, Code, PenLine } from '~/icons/lucide'
import { type Component, createSignal, Show } from 'solid-js'
import { activeDocument, setMode, state, type ViewMode } from '../store'
import { createDebouncedDocument } from './debouncedDocument'
import './StatusBar.css'

const MODES: { id: ViewMode; label: string; icon: typeof Code }[] = [
  { id: 'source', label: 'Source', icon: Code },
  { id: 'live', label: 'Live preview', icon: PenLine },
  { id: 'read', label: 'Reading', icon: BookOpen },
]

// "Saved" means the disk has this revision; a dirty document is only "Saving…"
// while a write runs, so a paused or failed one never claims progress.
function saveLabel(): string {
  const doc = activeDocument()
  if (!doc) return ''
  const status = state.saveStatus[doc.path]
  if (status === 'saving') return 'Saving…'
  if (doc.conflict) return 'Conflict'
  if (doc.revision === doc.savedRevision) return 'Saved'
  return status === 'failed' ? 'Save failed' : 'Unsaved'
}

export const StatusBar: Component = () => {
  const { path, content } = createDebouncedDocument()
  const [focusedMode, setFocusedMode] = createSignal<ViewMode | null>(null)
  return (
    <footer class='statusbar'>
      <div class='sb-section'>
        <Show when={!state.active}>
          <span class='sb-item sb-paused'>Paused — active in another tab</span>
        </Show>
        <Show when={!state.index.done}>
          <span class='sb-item sb-indexing'>
            Indexing {state.index.indexed}/{state.index.total}…
          </span>
        </Show>
        <Show when={state.index.done && state.index.total > 0}>
          <span class='sb-item sb-count'>{state.index.total} notes</span>
        </Show>
        <Show when={state.index.done && state.index.oversized > 0}>
          <span class='sb-item sb-count'>
            {state.index.oversized} {state.index.oversized === 1 ? 'note' : 'notes'} too large to
            index
          </span>
        </Show>
      </div>
      <Show when={activeDocument()}>
        <div class='sb-section sb-section-right'>
          <Show when={path()} fallback={<span class='sb-item'>Canvas</span>}>
            <span class='sb-item sb-words'>
              {content().trim().match(/\S+/g)?.length ?? 0} words
            </span>
          </Show>
          <span
            class={[
              'sb-item sb-save',
              { 'sb-save-problem': saveLabel() === 'Save failed' || saveLabel() === 'Conflict' },
            ]}
          >
            {saveLabel()}
          </span>
          <Show when={path()}>
            <div class='sb-modes' role='toolbar' aria-label='View mode'>
              {MODES.map(({ id, label, icon: Icon }, index) => (
                <button
                  type='button'
                  class={['sb-mode', { active: state.mode === id }]}
                  title={`${label} view`}
                  tabindex={(focusedMode() ?? state.mode) === id ? 0 : -1}
                  onFocus={() => setFocusedMode(id)}
                  onBlur={() => setFocusedMode(null)}
                  onKeyDown={(event) => {
                    if (!isToolbarKey(event)) return
                    const next = toolbarIndex(event.key, index, MODES.length)
                    if (next < 0) return
                    event.preventDefault()
                    event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus()
                  }}
                  aria-pressed={state.mode === id ? 'true' : 'false'}
                  onClick={() => setMode(id)}
                >
                  <Icon size={16} />
                </button>
              ))}
            </div>
          </Show>
        </div>
      </Show>
    </footer>
  )
}
