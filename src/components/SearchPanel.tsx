import { debounce } from '@solid-primitives/scheduled'
import {
  type Component,
  createEffect,
  createResource,
  createSignal,
  createUniqueId,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeOverlays, getMetadata, openFile, state } from '../store'
import { Highlight } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

export const SearchPanel: Component = () => {
  const [q, setQ] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [sel, setSel] = createSignal(0)
  let input: HTMLInputElement | undefined
  const itemRefs: HTMLElement[] = []
  const listId = createUniqueId()
  const optionId = (i: number): string => `${listId}-opt-${i}`

  const enqueue = debounce((value: string) => setQuery(value), 150)

  const [hits] = createResource(
    () => [query().trim(), state.indexVersion] as const,
    async ([term]) => (term ? ((await getMetadata()?.search(term, 100)) ?? []) : []),
  )

  // Reset the highlighted row whenever the result set changes.
  createEffect(on(hits, () => setSel(0)))

  const open = (path: string): void => {
    closeOverlays()
    void openFile(path)
  }
  const selectIndex = (i: number): void => {
    setSel(i)
    itemRefs[i]?.scrollIntoView({ block: 'nearest' })
  }
  const onKey = (e: KeyboardEvent): void => {
    const list = hits() ?? []
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (list.length) selectIndex((sel() + 1) % list.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (list.length) selectIndex((sel() - 1 + list.length) % list.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const hit = list[sel()]
      if (hit) open(hit.path)
    }
  }

  // Cross-lane: the tags panel dispatches `opal:search` to prefill the query.
  const onSearchEvent = (e: Event): void => {
    const detail: unknown = e instanceof CustomEvent ? e.detail : null
    if (detail && typeof detail === 'object' && 'query' in detail) {
      const value = detail.query
      if (typeof value === 'string') {
        setQ(value)
        setQuery(value) // skip the debounce so results appear immediately
        queueMicrotask(() => input?.focus())
      }
    }
  }

  onMount(() => window.addEventListener('opal:search', onSearchEvent))
  onCleanup(() => window.removeEventListener('opal:search', onSearchEvent))

  const term = () => query().trim()
  const count = () => hits()?.length ?? 0

  return (
    <OverlayDialog
      onClose={closeOverlays}
      class="ov-tall"
      title="Search"
      description="Search the contents of all notes, then press Enter to open a result. Use the arrow keys to move between results."
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={input}
          class="h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0"
          placeholder="Search all notes…"
          value={q()}
          role="combobox"
          aria-label="Search all notes"
          aria-expanded={term().length > 0}
          aria-controls={term() ? listId : undefined}
          aria-activedescendant={count() ? optionId(sel()) : undefined}
          aria-autocomplete="list"
          onInput={(e) => {
            setQ(e.currentTarget.value)
            enqueue(e.currentTarget.value)
          }}
          onKeyDown={onKey}
        />
      </TextField>
      <Show when={term()} fallback={<div class="ov-empty">Type to search your vault</div>}>
        <div class="ov-meta" aria-live="polite">
          <Show when={!hits.loading} fallback={<span class="ov-loading">Searching…</span>}>
            <span>
              {count()} {count() === 1 ? 'result' : 'results'}
            </span>
          </Show>
        </div>
        <div class="ov-list" role="listbox" id={listId} aria-label="Search results">
          <For
            each={hits() ?? []}
            fallback={
              <Show when={!hits.loading}>
                <div class="ov-empty">No matches</div>
              </Show>
            }
          >
            {(hit, i) => (
              <button
                type="button"
                tabindex={-1}
                role="option"
                id={optionId(i())}
                aria-selected={sel() === i()}
                class="ov-item ov-search-item"
                classList={{ selected: sel() === i() }}
                ref={(el) => {
                  itemRefs[i()] = el
                }}
                onMouseEnter={() => setSel(i())}
                onClick={() => open(hit.path)}
              >
                <span class="ov-item-title">{hit.title}</span>
                <span class="ov-item-sub">
                  <Highlight text={hit.excerpt} ranges={hit.ranges} />
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </OverlayDialog>
  )
}
