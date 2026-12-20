import fuzzysort, { type Prepared } from 'fuzzysort'
import { type Component, createMemo, createSignal, createUniqueId, For, onSettled } from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeOverlays, openFile, vaultTree } from '../store'
import { openableFilesForTree } from '../tree'
import type { TFile, TFolder } from '../types'
import { Highlight, indicesToRanges } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

interface SwitcherIndex {
  files: readonly TFile[]
  prepared: Prepared[]
  byPath: Map<string, TFile>
}

// Fuzzysort targets and the path -> file map depend only on the (immutable)
// tree snapshot, so reopening the switcher on the same tree reuses them. At tens
// of thousands of notes this keeps open and each keystroke off the prepare cost.
const indexCache = new WeakMap<TFolder, SwitcherIndex>()
const EMPTY_INDEX: SwitcherIndex = { files: [], prepared: [], byPath: new Map() }

function switcherIndexForTree(tree: TFolder | null): SwitcherIndex {
  if (!tree) return EMPTY_INDEX
  let index = indexCache.get(tree)
  if (!index) {
    const files = openableFilesForTree(tree)
    index = {
      files,
      prepared: files.map((file) => fuzzysort.prepare(file.path)),
      byPath: new Map(files.map((file): [string, TFile] => [file.path, file])),
    }
    indexCache.set(tree, index)
  }
  return index
}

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

  const index = createMemo(() => switcherIndexForTree(vaultTree()))
  const search = (value: string) => {
    const term = value.trim()
    if (!term)
      return index()
        .files.slice(0, 100)
        .map((file) => ({ file, ranges: [] as [number, number][] }))
    const { prepared, byPath } = index()
    const out: { file: TFile; ranges: [number, number][] }[] = []
    for (const r of fuzzysort.go(term, prepared, { limit: 50 })) {
      const file = byPath.get(r.target)
      if (file) out.push({ file, ranges: indicesToRanges(r.indexes) })
    }
    return out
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
