import { type Component, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import { cn } from '~/lib/utils'
import './ContextMenu.css'

export interface MenuAction {
  label: string
  icon?: Component<{ size?: number; class?: string }>
  danger?: boolean
  onSelect: () => void
}

export interface MenuSeparator {
  separator: true
}

export type MenuItem = MenuAction | MenuSeparator

export interface ContextMenuProps {
  x: number
  y: number
  items: MenuItem[]
  onClose: () => void
}

function isSeparator(item: MenuItem): item is MenuSeparator {
  return 'separator' in item
}

export const ContextMenu: Component<ContextMenuProps> = (props) => {
  let menuEl: HTMLDivElement | undefined
  const [px, setPx] = createSignal(props.x)
  const [py, setPy] = createSignal(props.y)
  const [ready, setReady] = createSignal(false)
  const [sel, setSel] = createSignal(props.items.findIndex((it) => !isSeparator(it)))

  const move = (dir: 1 | -1): void => {
    const items = props.items
    const n = items.length
    if (n === 0) return
    let i = sel()
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n
      if (!isSeparator(items[i])) {
        setSel(i)
        return
      }
    }
  }

  const choose = (item: MenuAction): void => {
    item.onSelect()
    props.onClose()
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      props.onClose()
    } else if (e.key === 'ArrowDown') {
      e.preventDefault()
      move(1)
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      move(-1)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      const it = props.items[sel()]
      if (it && !isSeparator(it)) choose(it)
    }
  }

  onMount(() => {
    const el = menuEl
    if (el) {
      const rect = el.getBoundingClientRect()
      const pad = 8
      if (props.x + rect.width + pad > window.innerWidth) {
        setPx(Math.max(pad, window.innerWidth - rect.width - pad))
      }
      if (props.y + rect.height + pad > window.innerHeight) {
        setPy(Math.max(pad, window.innerHeight - rect.height - pad))
      }
    }
    setReady(true)
    // Capture phase so our Escape beats the app's global "close overlays" handler.
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', props.onClose)
    window.addEventListener('blur', props.onClose)
    window.addEventListener('scroll', props.onClose, true)
  })
  onCleanup(() => {
    window.removeEventListener('keydown', onKey, true)
    window.removeEventListener('resize', props.onClose)
    window.removeEventListener('blur', props.onClose)
    window.removeEventListener('scroll', props.onClose, true)
  })

  return (
    <div class="ctx-backdrop">
      <button
        type="button"
        class="ctx-dismiss"
        aria-label="Close menu"
        onPointerDown={() => props.onClose()}
        onContextMenu={(e) => {
          e.preventDefault()
          props.onClose()
        }}
      />
      <div
        ref={menuEl}
        class="ctx-menu bg-popover border border-border rounded-md shadow-md p-1 text-popover-foreground"
        classList={{ ready: ready() }}
        role="menu"
        style={{ left: `${px()}px`, top: `${py()}px` }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        <For each={props.items}>
          {(item, i) =>
            isSeparator(item) ? (
              <hr class="-mx-1 my-1 h-px border-0 bg-border" />
            ) : (
              <button
                type="button"
                class={cn(
                  'ctx-item rounded-sm px-2 py-1.5 text-sm outline-hidden',
                  item.danger
                    ? 'text-destructive hover:bg-accent data-[selected]:bg-accent'
                    : 'hover:bg-accent hover:text-accent-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground',
                )}
                data-selected={sel() === i() ? '' : undefined}
                role="menuitem"
                onMouseEnter={() => setSel(i())}
                onClick={() => choose(item)}
              >
                <Show when={item.icon} fallback={<span class="ctx-icon-spacer" />}>
                  {(icon) => {
                    const Icon = icon()
                    return <Icon size={15} class="ctx-icon" />
                  }}
                </Show>
                <span class="ctx-label">{item.label}</span>
              </button>
            )
          }
        </For>
      </div>
    </div>
  )
}
