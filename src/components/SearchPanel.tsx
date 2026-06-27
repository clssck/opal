import { Motion } from '@motionone/solid'
import { debounce } from '@solid-primitives/scheduled'
import {
  type Component,
  createEffect,
  createResource,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeOverlays, getMetadata, openFile, state } from '../store'
import { Highlight } from './highlight'
import './Overlay.css'

export const SearchPanel: Component = () => {
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const [q, setQ] = createSignal('')
  const [query, setQuery] = createSignal('')
  const [sel, setSel] = createSignal(0)
  let input: HTMLInputElement | undefined
  const itemRefs: HTMLElement[] = []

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

  onMount(() => {
    input?.focus()
    window.addEventListener('opal:search', onSearchEvent)
  })
  onCleanup(() => window.removeEventListener('opal:search', onSearchEvent))

  const term = () => query().trim()
  const count = () => hits()?.length ?? 0

  return (
    <div class="ov-backdrop">
      <button type="button" class="ov-dismiss" aria-label="Close" onClick={() => closeOverlays()} />
      <Motion.div
        class="ov-panel ov-tall bg-popover border border-border rounded-lg shadow-lg text-popover-foreground"
        initial={reduce ? false : { opacity: 0, y: -10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={reduce ? { duration: 0 } : { duration: 0.16, easing: [0.16, 1, 0.3, 1] }}
      >
        <TextField>
          <TextFieldInput
            ref={input}
            class="h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0"
            placeholder="Search all notes…"
            value={q()}
            onInput={(e) => {
              setQ(e.currentTarget.value)
              enqueue(e.currentTarget.value)
            }}
            onKeyDown={onKey}
          />
        </TextField>
        <Show when={term()} fallback={<div class="ov-empty">Type to search your vault</div>}>
          <div class="ov-meta">
            <Show when={!hits.loading} fallback={<span class="ov-loading">Searching…</span>}>
              <span>
                {count()} {count() === 1 ? 'result' : 'results'}
              </span>
            </Show>
          </div>
          <div class="ov-list">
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
      </Motion.div>
    </div>
  )
}
