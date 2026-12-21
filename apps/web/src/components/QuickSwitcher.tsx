import fuzzysort, { type SnapshotKey } from 'fuzzysort'
import { type Component, createMemo, createSignal, createUniqueId, For, onSettled } from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeOverlays, openFile, vaultTree } from '../store'
import { openableFilesForTree } from '../tree'
import type { TFile } from '../types'
import { Highlight, indicesToRanges } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

// The cached file list belongs to one immutable tree. A keyed snapshot returns
// the file directly and avoids preparing every path just to open the switcher.
const indexCache = new WeakMap<readonly TFile[], SnapshotKey<TFile>>()

export const QuickSwitcher: Component = () => {
  const [q, setQ] = createSignal('')
  // Keyboard events can arrive before the previous selection has rendered.
  let cursor = 0
  let activated = false
  const [selection, setSelection] = createSignal(cursor)
  let input: HTMLInputElement | undefined
  let listbox: HTMLDivElement | undefined
  const listId = createUniqueId()
  const optionId = (i: number): string => `${listId}-opt-${i}`

  const search = (value: string) => {
    const term = value.trim()
    const files = openableFilesForTree(vaultTree())
    if (!term)
      return files.slice(0, 100).map((file) => ({ file, ranges: [] as [number, number][] }))
    let index = indexCache.get(files)
    if (!index) {
      index = fuzzysort.snapshot(files, { key: 'path' })
      indexCache.set(files, index)
    }
    return fuzzysort
      .go(term, index, { limit: 50 })
      .map((r) => ({ file: r.obj, ranges: indicesToRanges(r.indexes) }))
  }
  const results = createMemo(() => search(q()))
  const sel = createMemo(() => (selection() < results().length ? selection() : 0))

  const open = (path: string): void => {
    if (activated) return
    activated = true
    closeOverlays()
    void openFile(path)
  }
  const selectIndex = (i: number, scroll = false): void => {
    cursor = i
    setSelection(i)
    if (scroll) {
      onSettled(() => {
        const row = listbox?.children[cursor]
        if (!activated && row instanceof HTMLButtonElement) row.scrollIntoView({ block: 'nearest' })
      })
    }
  }
  const onKey = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Enter') return
    e.preventDefault()
    const list = input && input.value !== q() ? search(input.value) : results()
    if (!list.length) return
    const index = cursor < list.length ? cursor : 0
    if (e.key === 'Enter') {
      if (!e.repeat) open(list[index].file.path)
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : -1
    selectIndex((index + step + list.length) % list.length, true)
  }

  return (
    <OverlayDialog
      onClose={closeOverlays}
      title='Quick switcher'
      description='Search notes and canvases by name, then press Enter to open. Use the arrow keys to move between results.'
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={(el) => {
            input = el
          }}
          class='h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0'
          placeholder='Search notes and canvases…'
          value={q()}
          role='combobox'
          aria-label='Search notes and canvases'
          aria-expanded='true'
          aria-controls={listId}
          aria-activedescendant={results().length ? optionId(sel()) : undefined}
          aria-autocomplete='list'
          onInput={(e) => {
            setQ(e.currentTarget.value)
            selectIndex(0, true)
          }}
          onKeyDown={onKey}
        />
      </TextField>
      <div ref={listbox} class='ov-list' role='listbox' id={listId} aria-label='Notes and canvases'>
        <For
          each={results()}
          keyed={(item) => item.file.path}
          fallback={<div class='ov-empty'>No matching files</div>}
        >
          {(item, i) => (
            <button
              type='button'
              tabindex={-1}
              role='option'
              id={optionId(i())}
              aria-selected={sel() === i() ? 'true' : 'false'}
              class={['ov-item ov-search-item', { selected: sel() === i() }]}
              onMouseMove={() => selectIndex(i())}
              onClick={() => open(item().file.path)}
            >
              <span class='ov-item-title'>{item().file.basename}</span>
              <span class='ov-item-sub'>
                <Highlight text={item().file.path} ranges={item().ranges} />
              </span>
            </button>
          )}
        </For>
      </div>
    </OverlayDialog>
  )
}
