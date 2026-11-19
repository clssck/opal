import { debounce } from '@solid-primitives/scheduled'
import BookOpen from 'lucide-solid/icons/book-open'
import Code from 'lucide-solid/icons/code'
import PenLine from 'lucide-solid/icons/pen-line'
import {
  type Component,
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from 'solid-js'
import { Dynamic } from 'solid-js/web'
import { activeDocument, setMode, state, type ViewMode } from '../store'
import './StatusBar.css'

const MODES: { id: ViewMode; label: string; icon: typeof Code }[] = [
  { id: 'source', label: 'Source', icon: Code },
  { id: 'live', label: 'Live preview', icon: PenLine },
  { id: 'read', label: 'Reading', icon: BookOpen },
]

export const StatusBar: Component = () => {
  const [docContent, setStatusDocContent] = createSignal(activeDocument()?.content ?? '')
  const pushStatusContent = debounce((content: string) => setStatusDocContent(content), 300)
  let lastStatusPath = activeDocument()?.path

  createEffect(() => {
    const doc = activeDocument()
    const content = doc?.content ?? ''
    if (doc?.path !== lastStatusPath) {
      lastStatusPath = doc?.path
      pushStatusContent.clear()
      setStatusDocContent(content)
    } else {
      pushStatusContent(content)
    }
  })
  onCleanup(() => pushStatusContent.clear())

  const words = createMemo(() =>
    activeDocument() ? (docContent().trim().match(/\S+/g)?.length ?? 0) : 0,
  )

  return (
    <footer class="statusbar">
      <div class="sb-section">
        <Show when={!state.active}>
          <span class="sb-item">Paused — active in another tab</span>
        </Show>
        <Show when={!state.index.done}>
          <span class="sb-item sb-indexing">
            Indexing {state.index.indexed}/{state.index.total}…
          </span>
        </Show>
        <Show when={state.index.done && state.index.total > 0}>
          <span class="sb-item">{state.index.total} notes</span>
        </Show>
      </div>
      <Show when={activeDocument()}>
        <div class="sb-section sb-section-right">
          <span class="sb-item sb-words">{words()} words</span>
          <span class="sb-item sb-save">
            {activeDocument()?.revision !== activeDocument()?.savedRevision ? 'Saving…' : 'Saved'}
          </span>
          <div class="sb-modes" role="toolbar" aria-label="View mode">
            <For each={MODES}>
              {(m) => (
                <button
                  type="button"
                  class="sb-mode"
                  classList={{ active: state.mode === m.id }}
                  title={`${m.label} view`}
                  aria-pressed={state.mode === m.id}
                  onClick={() => setMode(m.id)}
                >
                  <Dynamic component={m.icon} size={16} />
                </button>
              )}
            </For>
          </div>
        </div>
      </Show>
    </footer>
  )
}
