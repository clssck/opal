import fuzzysort from 'fuzzysort'
import { type Component, createMemo, createSignal, createUniqueId, For } from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { closeOverlays, openFile, vaultTree } from '../store'
import { collectFiles } from '../tree'
import type { TFile } from '../types'
import { Highlight, indicesToRanges } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

export const QuickSwitcher: Component = () => {
  const [q, setQ] = createSignal('')
  const [sel, setSel] = createSignal(0)
  let input: HTMLInputElement | undefined
  const itemRefs: HTMLElement[] = []
  const listId = createUniqueId()
  const optionId = (i: number): string => `${listId}-opt-${i}`

  const files = createMemo(() => collectFiles(vaultTree(), 'md'))
  // Prepare fuzzysort targets once per tree change (not per keystroke), with a
  // path -> file map to recover the file from each result. At tens of thousands
  // of notes this keeps every keystroke to the scoring pass, off the prepare cost.
  const prepared = createMemo(() => files().map((file) => fuzzysort.prepare(file.path)))
  const byPath = createMemo(
    () => new Map(files().map((file): [string, TFile] => [file.path, file])),
  )
  const results = createMemo(() => {
    const term = q().trim()
    if (!term)
      return files()
        .slice(0, 100)
        .map((file) => ({ file, ranges: [] as [number, number][] }))
    const lookup = byPath()
    const out: { file: TFile; ranges: [number, number][] }[] = []
    for (const r of fuzzysort.go(term, prepared(), { limit: 50 })) {
      const file = lookup.get(r.target)
      if (file) out.push({ file, ranges: indicesToRanges(r.indexes) })
    }
    return out
  })

  const open = (path: string): void => {
    closeOverlays()
    void openFile(path)
  }
  const selectIndex = (i: number): void => {
    setSel(i)
    itemRefs[i]?.scrollIntoView({ block: 'nearest' })
  }
  const onKey = (e: KeyboardEvent): void => {
    const list = results()
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (list.length) selectIndex((sel() + 1) % list.length)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (list.length) selectIndex((sel() - 1 + list.length) % list.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const item = list[sel()]
      if (item) open(item.file.path)
    }
  }

  return (
    <OverlayDialog
      onClose={closeOverlays}
      title="Quick switcher"
      description="Search notes by name, then press Enter to open. Use the arrow keys to move between results."
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={input}
          class="h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0"
          placeholder="Search notes by name…"
          value={q()}
          role="combobox"
          aria-label="Search notes by name"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={results().length ? optionId(sel()) : undefined}
          aria-autocomplete="list"
          onInput={(e) => {
            setQ(e.currentTarget.value)
            setSel(0)
          }}
          onKeyDown={onKey}
        />
      </TextField>
      <div class="ov-list" role="listbox" id={listId} aria-label="Notes">
        <For each={results()} fallback={<div class="ov-empty">No notes</div>}>
          {(item, i) => (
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
              onMouseMove={() => setSel(i())}
              onClick={() => open(item.file.path)}
            >
              <span class="ov-item-title">{item.file.basename}</span>
              <span class="ov-item-sub">
                <Highlight text={item.file.path} ranges={item.ranges} />
              </span>
            </button>
          )}
        </For>
      </div>
    </OverlayDialog>
  )
}
