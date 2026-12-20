import { BookOpen, Code, PenLine } from '~/icons/lucide'
import { type Component, Show } from 'solid-js'
import { activeDocument, setMode, state, type ViewMode } from '../store'
import { createDebouncedDocument } from './debouncedDocument'
import './StatusBar.css'

const MODES: { id: ViewMode; label: string; icon: typeof Code }[] = [
  { id: 'source', label: 'Source', icon: Code },
  { id: 'live', label: 'Live preview', icon: PenLine },
  { id: 'read', label: 'Reading', icon: BookOpen },
]

export const StatusBar: Component = () => {
  const { path, content } = createDebouncedDocument()
  return (
    <footer class='statusbar'>
      <div class='sb-section'>
        <Show when={!state.active}>
          <span class='sb-item'>Paused — active in another tab</span>
        </Show>
        <Show when={!state.index.done}>
          <span class='sb-item sb-indexing'>
            Indexing {state.index.indexed}/{state.index.total}…
          </span>
        </Show>
        <Show when={state.index.done && state.index.total > 0}>
          <span class='sb-item'>{state.index.total} notes</span>
        </Show>
      </div>
      <Show when={activeDocument()}>
        <div class='sb-section sb-section-right'>
          <Show when={path()} fallback={<span class='sb-item'>Canvas</span>}>
            <span class='sb-item sb-words'>
              {content().trim().match(/\S+/g)?.length ?? 0} words
            </span>
          </Show>
          <span class='sb-item sb-save'>
            {activeDocument()?.revision !== activeDocument()?.savedRevision ? 'Saving…' : 'Saved'}
          </span>
          <Show when={path()}>
            <div class='sb-modes' role='toolbar' aria-label='View mode'>
              {MODES.map(({ id, label, icon: Icon }) => (
                <button
                  type='button'
                  class={['sb-mode', { active: state.mode === id }]}
                  title={`${label} view`}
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
