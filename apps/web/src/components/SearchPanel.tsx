import {
  type Component,
  createDeferred,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  isPending,
  onCleanup,
  onSettled,
  Show,
} from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import type { SearchHit } from '../metadata/types'
import { closeOverlays, getMetadata, openFile, state } from '../store'
import { Highlight } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

const NO_HITS: readonly SearchHit[] = []

export const SearchPanel: Component = () => {
  const [q, setQ] = createSignal('')
  const [term, setTerm] = createSignal('')
  let input: HTMLInputElement | undefined
  let listbox: HTMLDivElement | undefined
  let cursor = 0
  let cursorHits = NO_HITS
  let activated = false
  const listId = createUniqueId()
  const optionId = (i: number): string => `${listId}-opt-${i}`

  let searchTimer: number | undefined
  onCleanup(() => window.clearTimeout(searchTimer))
  const updateQuery = (value: string, immediate = false): void => {
    window.clearTimeout(searchTimer)
    setQ(value)
    const next = value.trim()
    if (immediate) {
      setTerm(next)
      return
    }
    // Short prefixes match broadly, so they keep the longer coalescing window.
    searchTimer = window.setTimeout(() => setTerm(next), next.length < 3 ? 150 : 50)
  }
  const hits = createDeferred<readonly SearchHit[]>(() => {
    const searchTerm = term()
    if (!searchTerm) return NO_HITS
    void state.indexVersion
    return getMetadata()?.search(searchTerm, 100) ?? NO_HITS
  })
  const searching = createMemo(() => isPending(hits))

  // Reset the highlighted row in the same update that installs a new result set.
  const [sel, setSel] = createSignal<number>(() => {
    hits()
    return 0
  })

  const open = (path: string): void => {
    if (activated) return
    activated = true
    closeOverlays()
    void openFile(path)
  }
  const selectIndex = (list: readonly SearchHit[], i: number): void => {
    cursorHits = list
    cursor = i
    setSel(i)
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return
    e.preventDefault()
    const list = hits()
    if (!list.length) return
    const index = cursorHits === list ? cursor : 0
    if (e.key === 'Enter') {
      if (!e.repeat) open(list[index].path)
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : -1
    const next = (index + step + list.length) % list.length
    selectIndex(list, next)
    listbox?.children[next]?.scrollIntoView({ block: 'nearest' })
  }

  // Cross-lane: the tags panel dispatches `opal:search` to prefill the query.
  const onSearchEvent = (e: Event): void => {
    const detail: unknown = e instanceof CustomEvent ? e.detail : null
    if (detail && typeof detail === 'object' && 'query' in detail) {
      const value = detail.query
      if (typeof value === 'string') {
        updateQuery(value, true)
        queueMicrotask(() => input?.focus())
      }
    }
  }

  onSettled(() => {
    window.addEventListener('opal:search', onSearchEvent)
    return () => window.removeEventListener('opal:search', onSearchEvent)
  })

  const count = () => hits().length

  return (
    <OverlayDialog
      onClose={closeOverlays}
      class='ov-tall'
      title='Search'
      description='Search the contents of all notes, then press Enter to open a result. Use the arrow keys to move between results.'
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={input}
          class='h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0'
          placeholder='Search all notes…'
          value={q()}
          role='combobox'
          aria-label='Search all notes'
          aria-expanded={term() ? 'true' : 'false'}
          aria-controls={term() ? listId : undefined}
          aria-activedescendant={count() ? optionId(sel()) : undefined}
          aria-autocomplete='list'
          onInput={(e) => updateQuery(e.currentTarget.value)}
          onKeyDown={onKey}
        />
      </TextField>
      <Show when={term()} fallback={<div class='ov-empty'>Type to search your vault</div>}>
        <div class='ov-meta' aria-live='polite'>
          <Show when={!searching()} fallback={<span class='ov-loading'>Searching…</span>}>
            <span>
              {count()} {count() === 1 ? 'result' : 'results'}
            </span>
          </Show>
        </div>
        <div ref={listbox} class='ov-list' role='listbox' id={listId} aria-label='Search results'>
          <For
            each={hits()}
            keyed={false}
            fallback={
              <Show when={!searching()}>
                <div class='ov-empty'>No matches</div>
              </Show>
            }
          >
            {(hit, i) => (
              <button
                type='button'
                tabindex={-1}
                role='option'
                id={optionId(i)}
                aria-selected={sel() === i ? 'true' : 'false'}
                class={['ov-item ov-search-item', { selected: sel() === i }]}
                onMouseMove={() => selectIndex(hits(), i)}
                onClick={() => open(hit().path)}
              >
                <span class='ov-item-title'>{hit().title}</span>
                <span class='ov-item-sub'>
                  <Highlight text={hit().excerpt} ranges={hit().ranges} />
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </OverlayDialog>
  )
}
