import { type ComponentProps, type JSX, Portal } from '@solidjs/web'
import {
  createContext,
  createSignal,
  createUniqueId,
  omit,
  onSettled,
  Show,
  useContext,
} from 'solid-js'
import { cn } from '../../lib/utils'
import { anchorPopup, type Placement } from './anchor'
import { callEvent } from './events'

interface MenuProps {
  children: JSX.Element
  positioning?: { placement?: Placement }
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (details: { open: boolean }) => void
}

const MenuContext = createContext<{
  id: string
  open: () => boolean
  setOpen: (open: boolean) => void
  active: () => string | undefined
  setActive: (id: string | undefined) => void
  placement: () => Placement
  trigger: HTMLButtonElement | undefined
  initial: 'first' | 'last' | undefined
}>()

export function DropdownMenu(props: MenuProps) {
  const [open, setOpen] = createSignal(() => props.defaultOpen ?? false)
  const [active, setActive] = createSignal<string>()
  const context = {
    id: `menu-${createUniqueId()}`,
    open: () => props.open ?? open(),
    setOpen(next: boolean) {
      if (props.open === undefined) setOpen(next)
      props.onOpenChange?.({ open: next })
    },
    active,
    setActive: (id: string | undefined) => {
      setActive(id)
    },
    placement: () => props.positioning?.placement ?? ('bottom-start' as const),
    trigger: undefined as HTMLButtonElement | undefined,
    initial: undefined as 'first' | 'last' | undefined,
  }
  return <MenuContext value={context}>{props.children}</MenuContext>
}

export function DropdownMenuTrigger(props: ComponentProps<'button'>) {
  const menu = useContext(MenuContext)
  return (
    <button
      type='button'
      id={`${menu.id}-trigger`}
      data-scope='menu'
      data-part='trigger'
      data-state={menu.open() ? 'open' : 'closed'}
      aria-haspopup='menu'
      aria-controls={menu.open() ? menu.id : undefined}
      aria-expanded={menu.open() ? 'true' : 'false'}
      ref={[
        (el) => {
          menu.trigger = el
        },
        props.ref,
      ]}
      {...omit(props, 'ref', 'onClick', 'onKeyDown')}
      onClick={(event) => {
        callEvent(props.onClick, event)
        if (event.defaultPrevented) return
        menu.initial = event.detail === 0 ? 'first' : undefined
        menu.setOpen(!menu.open())
      }}
      onKeyDown={(event) => {
        callEvent(props.onKeyDown, event)
        if (event.defaultPrevented || event.isComposing) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          menu.initial = event.key === 'ArrowDown' ? 'first' : 'last'
          menu.setOpen(true)
        }
      }}
    />
  )
}

function MenuPopup(props: ComponentProps<'div'>) {
  const menu = useContext(MenuContext)
  let positioner!: HTMLDivElement
  let content!: HTMLDivElement
  let search = ''
  let lastSearch = 0

  const items = () =>
    Array.from(content.querySelectorAll<HTMLElement>('[data-part=item]:not([data-disabled])'))

  function highlight(item: HTMLElement | undefined) {
    menu.setActive(item?.id)
    item?.scrollIntoView({ block: 'nearest' })
  }

  onSettled(() => {
    const trigger = menu.trigger
    if (!trigger) return
    const doc = trigger.ownerDocument
    const unanchor = anchorPopup(trigger, positioner, menu.placement, 4)
    const initial = menu.initial
    menu.initial = undefined
    if (initial) {
      const available = items()
      highlight(initial === 'last' ? available.at(-1) : available[0])
    } else menu.setActive(undefined)
    content.focus({ preventScroll: true })

    function closeOutside(event: Event) {
      const target = event.target as Node
      if (!content.contains(target) && !trigger?.contains(target)) menu.setOpen(false)
    }
    doc.addEventListener('pointerdown', closeOutside, true)
    doc.addEventListener('focusin', closeOutside)
    return () => {
      unanchor()
      doc.removeEventListener('pointerdown', closeOutside, true)
      doc.removeEventListener('focusin', closeOutside)
    }
  })

  function onKeyDown(event: Parameters<JSX.EventHandler<HTMLDivElement, KeyboardEvent>>[0]) {
    callEvent(props.onKeyDown, event)
    if (event.defaultPrevented || event.isComposing) return
    const { key } = event
    if (key === 'Escape' || key === 'Tab') {
      if (key === 'Escape') event.preventDefault()
      // Tab continues from the trigger rather than from the portaled menu.
      menu.trigger?.focus({ preventScroll: true })
      menu.setOpen(false)
      return
    }
    const all = items()
    if (!all.length) return
    const index = all.findIndex((item) => item.id === menu.active())
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault()
      const next =
        index < 0
          ? key === 'ArrowDown'
            ? 0
            : all.length - 1
          : (index + (key === 'ArrowDown' ? 1 : -1) + all.length) % all.length
      highlight(all[next])
    } else if (key === 'Home' || key === 'End') {
      event.preventDefault()
      highlight(key === 'Home' ? all[0] : all.at(-1))
    } else if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      all[index]?.click()
    } else if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      const now = Date.now()
      const letter = key.toLocaleLowerCase()
      search = now - lastSearch > 350 || search === letter ? letter : search + letter
      lastSearch = now
      const start = search.length === 1 ? index + 1 : Math.max(0, index)
      for (let i = 0; i < all.length; i++) {
        const item = all[(start + i) % all.length]
        if (item.textContent?.trim().toLocaleLowerCase().startsWith(search)) {
          event.preventDefault()
          highlight(item)
          break
        }
      }
    }
  }

  return (
    <div
      ref={positioner}
      data-scope='menu'
      data-part='positioner'
      class='fixed z-50 max-w-[calc(100vw-16px)]'
    >
      <div
        ref={[
          (el) => {
            content = el
          },
          props.ref,
        ]}
        id={menu.id}
        role='menu'
        tabindex={-1}
        aria-labelledby={`${menu.id}-trigger`}
        aria-activedescendant={menu.active()}
        data-scope='menu'
        data-part='content'
        data-state='open'
        class={cn(
          'z-50 max-h-[var(--popup-available-height)] min-w-[8rem] overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xs outline-hidden',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
          props.class,
        )}
        {...omit(props, 'class', 'ref', 'onKeyDown')}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

export function DropdownMenuContent(props: ComponentProps<'div'>) {
  const menu = useContext(MenuContext)
  return (
    <Show when={menu.open()}>
      <Portal>
        <MenuPopup {...props} />
      </Portal>
    </Show>
  )
}

type ItemProps = Omit<ComponentProps<'div'>, 'onSelect'> & {
  value: string
  disabled?: boolean
  onSelect?: (details: { value: string }) => void
}

export function DropdownMenuItem(props: ItemProps) {
  const menu = useContext(MenuContext)
  const id = `${menu.id}-item-${createUniqueId()}`
  return (
    <div
      id={id}
      role='menuitem'
      tabindex={-1}
      data-scope='menu'
      data-part='item'
      data-value={props.value}
      data-highlighted={menu.active() === id ? '' : undefined}
      data-disabled={props.disabled ? '' : undefined}
      aria-disabled={props.disabled ? 'true' : undefined}
      class={cn(
        'relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-hidden transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        props.class,
      )}
      {...omit(props, 'class', 'value', 'onSelect', 'disabled', 'onClick', 'onPointerMove')}
      onPointerMove={(event) => {
        callEvent(props.onPointerMove, event)
        if (!event.defaultPrevented && !props.disabled && event.pointerType !== 'touch')
          menu.setActive(id)
      }}
      onClick={(event) => {
        if (props.disabled) return
        callEvent(props.onClick, event)
        if (event.defaultPrevented) return
        menu.trigger?.focus({ preventScroll: true })
        menu.setOpen(false)
        props.onSelect?.({ value: props.value })
      }}
    />
  )
}

export function DropdownMenuSeparator(props: ComponentProps<'div'>) {
  return (
    <div
      role='separator'
      data-scope='menu'
      data-part='separator'
      class={cn('-mx-1 my-1 h-px bg-border', props.class)}
      {...omit(props, 'class')}
    />
  )
}
