import { Motion } from '@motionone/solid'
import fuzzysort from 'fuzzysort'
import { type Component, createMemo, createSignal, For, onMount, Show } from 'solid-js'
import { TextField, TextFieldInput } from '~/components/ui/text-field'
import { commands, runCommand } from '../plugins/api'
import { closeOverlays } from '../store'
import { Highlight, indicesToRanges } from './highlight'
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
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const [q, setQ] = createSignal('')
  const [sel, setSel] = createSignal(0)
  let input: HTMLInputElement | undefined
  const itemRefs: HTMLElement[] = []
  onMount(() => input?.focus())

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
    <div class="ov-backdrop">
      <button type="button" class="ov-dismiss" aria-label="Close" onClick={() => closeOverlays()} />
      <Motion.div
        class="ov-panel bg-popover border border-border rounded-lg shadow-lg text-popover-foreground"
        initial={reduce ? false : { opacity: 0, y: -10, scale: 0.98 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        transition={reduce ? { duration: 0 } : { duration: 0.16, easing: [0.16, 1, 0.3, 1] }}
      >
        <TextField>
          <TextFieldInput
            ref={input}
            class="h-auto rounded-none border-0 border-b border-border bg-transparent px-4 py-4 text-base text-foreground shadow-none focus-visible:ring-0"
            placeholder="Type a command…"
            value={q()}
            onInput={(e) => {
              setQ(e.currentTarget.value)
              setSel(0)
            }}
            onKeyDown={onKey}
          />
        </TextField>
        <div class="ov-list">
          <For each={results()} fallback={<div class="ov-empty">No commands</div>}>
            {(item, i) => (
              <button
                type="button"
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
      </Motion.div>
    </div>
  )
}
