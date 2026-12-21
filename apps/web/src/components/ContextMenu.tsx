import { type Component, createEffect, createSignal, For, onSettled, Show } from 'solid-js'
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
  const [position, setPosition] = createSignal<{ x: number; y: number } | null>(null)
  const [selected, setSelected] = createSignal(-1)
  let selection = -1
  const select = (index: number): void => {
    selection = index
    setSelected(index)
  }
  const close = (): void => props.onClose()

  createEffect(
    () => props.items,
    (items) => select(items.findIndex((item) => !isSeparator(item))),
  )
  createEffect(
    () => [props.x, props.y, props.items] as const,
    ([x, y]) => {
      if (!menuEl) return
      const pad = 8
      // Layout size is unscaled; the menu animates in from scale(0.96).
      setPosition({
        x: Math.max(pad, Math.min(x, window.innerWidth - menuEl.offsetWidth - pad)),
        y: Math.max(pad, Math.min(y, window.innerHeight - menuEl.offsetHeight - pad)),
      })
    },
  )

  const move = (dir: 1 | -1): void => {
    const items = props.items
    const n = items.length
    if (n === 0) return
    let i = selection === -1 && dir === -1 ? 0 : selection
    for (let k = 0; k < n; k++) {
      i = (i + dir + n) % n
      if (!isSeparator(items[i])) {
        select(i)
        menuEl?.children[i]?.scrollIntoView({ block: 'nearest' })
        return
      }
    }
  }

  const choose = (item: MenuAction): void => {
    item.onSelect()
    close()
  }

  const onKey = (e: KeyboardEvent): void => {
    if (!['Escape', 'ArrowDown', 'ArrowUp', 'Enter'].includes(e.key)) return
    // The tree row that opened the menu still has focus.
    e.preventDefault()
    e.stopPropagation()
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') move(1)
    else if (e.key === 'ArrowUp') move(-1)
    else {
      const it = props.items[selection]
      if (it && !isSeparator(it)) choose(it)
    }
  }

  onSettled(() => {
    // Capture phase so our Escape beats the app's global "close overlays" handler.
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    const onScroll = (event: Event): void => {
      if (event.target !== menuEl) close()
    }
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      window.removeEventListener('scroll', onScroll, true)
    }
  })

  return (
    <div class='ctx-backdrop'>
      <button
        type='button'
        class='ctx-dismiss'
        aria-label='Close menu'
        onPointerDown={close}
        onContextMenu={(e) => {
          e.preventDefault()
          close()
        }}
      />
      <div
        ref={menuEl}
        class={[
          'ctx-menu bg-popover border border-border rounded-md shadow-md p-1 text-popover-foreground',
          { ready: position() !== null },
        ]}
        role='menu'
        style={{ left: `${position()?.x ?? props.x}px`, top: `${position()?.y ?? props.y}px` }}
        onPointerDown={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        <For each={props.items}>
          {(item, i) =>
            isSeparator(item) ? (
              <hr class='-mx-1 my-1 h-px border-0 bg-border' />
            ) : (
              <button
                type='button'
                class={[
                  'ctx-item rounded-sm px-2 py-1.5 text-sm outline-hidden',
                  item.danger
                    ? 'text-destructive hover:bg-accent data-[selected]:bg-accent'
                    : 'hover:bg-accent hover:text-accent-foreground data-[selected]:bg-accent data-[selected]:text-accent-foreground',
                ]}
                data-selected={selected() === i() ? '' : undefined}
                role='menuitem'
                onMouseEnter={() => select(i())}
                onPointerDown={(e) => e.preventDefault()}
                onClick={() => choose(item)}
              >
                <Show when={item.icon} keyed fallback={<span class='ctx-icon-spacer' />}>
                  {(Icon) => <Icon size={15} class='ctx-icon' />}
                </Show>
                <span class='ctx-label'>{item.label}</span>
              </button>
            )
          }
        </For>
      </div>
    </div>
  )
}
