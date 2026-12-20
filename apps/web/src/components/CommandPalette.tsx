import fuzzysort from 'fuzzysort'
import {
  type Component,
  createMemo,
  createSignal,
  createUniqueId,
  For,
  onSettled,
  Show,
} from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { commands, runCommand } from '../plugins/api'
import { closeOverlays, state } from '../store'
import { Highlight, indicesToRanges } from './highlight'
import { OverlayDialog } from './ui/dialog'
import './Overlay.css'

const IS_MAC = /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent)

function formatHotkey(spec: string): string {
  return spec
    .split('+')
    .map((part) => {
      const k = part.toLowerCase()
      if (k === 'mod') return IS_MAC ? '\u2318' : 'Ctrl'
      if (k === 'shift') return IS_MAC ? '\u21e7' : 'Shift'
      if (k === 'alt') return IS_MAC ? '\u2325' : 'Alt'
      return part.length === 1 ? part.toUpperCase() : part
    })
    .join(IS_MAC ? '' : '+')
}

export const CommandPalette: Component = () => {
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
    const scoped = state.ui.palette === 'tables'
    const available = commands.list.filter(
      (cmd) => (!scoped || cmd.id.startsWith('opal:table-')) && cmd.enabled?.() !== false,
    )
    if (!term) return available.map((cmd) => ({ cmd, ranges: [] as [number, number][] }))
    return fuzzysort
      .go(term, available, { key: 'name', limit: 50 })
      .map((r) => ({ cmd: r.obj, ranges: indicesToRanges(r.indexes) }))
  }
  const results = createMemo(() => search(q()))
  const sel = createMemo(() => (selection() < results().length ? selection() : 0))

  const exec = (id: string): void => {
    if (activated) return
    activated = true
    closeOverlays()
    void runCommand(id)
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
      if (!e.repeat) exec(list[index].cmd.id)
      return
    }
    const step = e.key === 'ArrowDown' ? 1 : -1
    selectIndex((index + step + list.length) % list.length, true)
  }

  return (
    <OverlayDialog
      onClose={closeOverlays}
      title={state.ui.palette === 'tables' ? 'Table commands' : 'Command palette'}
      description='Search for a command, then press Enter to run it. Use the arrow keys to move between results.'
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={(el) => {
            input = el
          }}
          class='h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0'
          placeholder='Type a command…'
          value={q()}
          role='combobox'
          aria-label='Type a command'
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
      <div ref={listbox} class='ov-list' role='listbox' id={listId} aria-label='Commands'>
        <For
          each={results()}
          keyed={(item) => item.cmd.id}
          fallback={
            <div class='ov-empty'>
              {state.ui.palette === 'tables' && !q().trim()
                ? 'Place the cursor in a table to see available commands.'
                : 'No commands'}
            </div>
          }
        >
          {(item, i) => (
            <button
              type='button'
              tabindex={-1}
              role='option'
              id={optionId(i())}
              aria-selected={sel() === i() ? 'true' : 'false'}
              class={['ov-item', { selected: sel() === i() }]}
              onMouseMove={() => selectIndex(i())}
              onClick={() => exec(item().cmd.id)}
            >
              <span class='ov-item-title'>
                <Highlight text={item().cmd.name} ranges={item().ranges} />
              </span>
              <Show when={item().cmd.hotkey}>{(hk) => <kbd>{formatHotkey(hk())}</kbd>}</Show>
            </button>
          )}
        </For>
      </div>
    </OverlayDialog>
  )
}
