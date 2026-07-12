import fuzzysort from 'fuzzysort'
import { type Component, createMemo, createSignal, createUniqueId, For, Show } from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { commands, runCommand } from '../plugins/api'
import { closeOverlays } from '../store'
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
  const [sel, setSel] = createSignal(0)
  let input: HTMLInputElement | undefined
  const itemRefs: HTMLElement[] = []
  const listId = createUniqueId()
  const optionId = (i: number): string => `${listId}-opt-${i}`

  const results = createMemo(() => {
    const term = q().trim()
    if (!term) return commands.list.map((cmd) => ({ cmd, ranges: [] as [number, number][] }))
    return fuzzysort
      .go(term, commands.list, { key: 'name', limit: 50 })
      .map((r) => ({ cmd: r.obj, ranges: indicesToRanges(r.indexes) }))
  })

  const exec = (id: string): void => {
    closeOverlays()
    void runCommand(id)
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
      if (item) exec(item.cmd.id)
    }
  }

  return (
    <OverlayDialog
      onClose={closeOverlays}
      title="Command palette"
      description="Search for a command, then press Enter to run it. Use the arrow keys to move between results."
      initialFocus={() => input}
    >
      <TextField>
        <TextFieldInput
          ref={input}
          class="h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0"
          placeholder="Type a command…"
          value={q()}
          role="combobox"
          aria-label="Type a command"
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
      <div class="ov-list" role="listbox" id={listId} aria-label="Commands">
        <For each={results()} fallback={<div class="ov-empty">No commands</div>}>
          {(item, i) => (
            <button
              type="button"
              tabindex={-1}
              role="option"
              id={optionId(i())}
              aria-selected={sel() === i()}
              class="ov-item"
              classList={{ selected: sel() === i() }}
              ref={(el) => {
                itemRefs[i()] = el
              }}
              onMouseEnter={() => setSel(i())}
              onClick={() => exec(item.cmd.id)}
            >
              <span class="ov-item-title">
                <Highlight text={item.cmd.name} ranges={item.ranges} />
              </span>
              <Show when={item.cmd.hotkey}>{(hk) => <kbd>{formatHotkey(hk())}</kbd>}</Show>
            </button>
          )}
        </For>
      </div>
    </OverlayDialog>
  )
}
