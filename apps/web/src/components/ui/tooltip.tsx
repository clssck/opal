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

interface TooltipProps {
  children: JSX.Element
  openDelay?: number
  closeDelay?: number
  open?: boolean
  defaultOpen?: boolean
  disabled?: boolean
  positioning?: { placement?: Placement }
  onOpenChange?: (details: { open: boolean }) => void
}

const TooltipContext = createContext<{
  id: string
  open: () => boolean
  show: (immediate: boolean) => void
  keepOpen: () => void
  leave: () => void
  close: () => void
  trigger: HTMLButtonElement | undefined
  placement: () => Placement
}>()

let closeActiveTooltip: (() => void) | undefined

export function Tooltip(props: TooltipProps) {
  const [open, setOpen] = createSignal(() => props.defaultOpen ?? false)
  const visible = () => !props.disabled && (props.open ?? open())
  let timer: number | undefined

  function cancel() {
    window.clearTimeout(timer)
    timer = undefined
  }
  function update(next: boolean) {
    if (next === visible()) return
    if (props.open === undefined) setOpen(next)
    props.onOpenChange?.({ open: next })
  }
  function close() {
    cancel()
    if (closeActiveTooltip === close) closeActiveTooltip = undefined
    update(false)
  }
  function show() {
    if (props.disabled) return
    if (closeActiveTooltip !== close) closeActiveTooltip?.()
    closeActiveTooltip = close
    update(true)
  }
  const context = {
    id: `tooltip-${createUniqueId()}`,
    open: visible,
    trigger: undefined as HTMLButtonElement | undefined,
    placement: () => props.positioning?.placement ?? ('top' as const),
    show(immediate: boolean) {
      cancel()
      if (immediate) show()
      else if (!visible()) timer = window.setTimeout(show, props.openDelay ?? 300)
    },
    keepOpen: cancel,
    leave() {
      cancel()
      if (visible()) timer = window.setTimeout(close, props.closeDelay ?? 500)
    },
    close,
  }
  onSettled(() => () => {
    cancel()
    if (closeActiveTooltip === close) closeActiveTooltip = undefined
  })
  return <TooltipContext value={context}>{props.children}</TooltipContext>
}

export function TooltipTrigger(props: ComponentProps<'button'>) {
  const tooltip = useContext(TooltipContext)
  let keyboardFocus = false
  return (
    <button
      type='button'
      data-scope='tooltip'
      data-part='trigger'
      data-state={tooltip.open() ? 'open' : 'closed'}
      aria-describedby={
        tooltip.open()
          ? [props['aria-describedby'], tooltip.id].filter(Boolean).join(' ')
          : props['aria-describedby']
      }
      ref={[
        (el) => {
          tooltip.trigger = el
        },
        props.ref,
      ]}
      {...omit(
        props,
        'ref',
        'aria-describedby',
        'onPointerEnter',
        'onPointerLeave',
        'onPointerDown',
        'onFocus',
        'onBlur',
        'onKeyDown',
      )}
      onPointerEnter={(event) => {
        callEvent(props.onPointerEnter, event)
        if (!event.defaultPrevented && event.pointerType !== 'touch') tooltip.show(false)
      }}
      onPointerLeave={(event) => {
        callEvent(props.onPointerLeave, event)
        if (!keyboardFocus && event.pointerType !== 'touch') tooltip.leave()
      }}
      onPointerDown={(event) => {
        callEvent(props.onPointerDown, event)
        keyboardFocus = false
        tooltip.close()
      }}
      onFocus={(event) => {
        callEvent(props.onFocus, event)
        keyboardFocus = !event.defaultPrevented && event.currentTarget.matches(':focus-visible')
        if (keyboardFocus) tooltip.show(true)
      }}
      onBlur={(event) => {
        callEvent(props.onBlur, event)
        keyboardFocus = false
        tooltip.close()
      }}
      onKeyDown={(event) => {
        callEvent(props.onKeyDown, event)
        if (!event.defaultPrevented && (event.key === 'Enter' || event.key === ' ')) tooltip.close()
      }}
    />
  )
}

function TooltipPopup(props: ComponentProps<'div'>) {
  const tooltip = useContext(TooltipContext)
  let positioner!: HTMLDivElement
  onSettled(() => {
    const trigger = tooltip.trigger
    if (!trigger) return
    const unanchor = anchorPopup(trigger, positioner, tooltip.placement, 8)
    const doc = trigger.ownerDocument
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing) {
        event.preventDefault()
        tooltip.close()
      }
    }
    function onFocusIn(event: FocusEvent) {
      if (event.target !== trigger) tooltip.close()
    }
    doc.addEventListener('keydown', onKeyDown)
    doc.addEventListener('focusin', onFocusIn)
    return () => {
      unanchor()
      doc.removeEventListener('keydown', onKeyDown)
      doc.removeEventListener('focusin', onFocusIn)
    }
  })
  return (
    <div
      ref={positioner}
      data-scope='tooltip'
      data-part='positioner'
      class='group fixed z-50 max-w-[calc(100vw-16px)]'
    >
      <div
        id={tooltip.id}
        role='tooltip'
        data-scope='tooltip'
        data-part='content'
        data-state='open'
        class={cn(
          'z-50 rounded-md border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-xs',
          'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
          props.class,
        )}
        {...omit(props, 'class', 'children', 'onPointerEnter', 'onPointerLeave')}
        onPointerEnter={(event) => {
          callEvent(props.onPointerEnter, event)
          if (event.pointerType !== 'touch') tooltip.keepOpen()
        }}
        onPointerLeave={(event) => {
          callEvent(props.onPointerLeave, event)
          if (event.pointerType !== 'touch' && !tooltip.trigger?.matches(':focus-visible'))
            tooltip.leave()
        }}
      >
        {props.children}
        <div
          data-scope='tooltip'
          data-part='arrow'
          aria-hidden='true'
          class='pointer-events-none absolute top-0 -translate-x-1/2 -translate-y-1/2 group-data-[placement^=top]:top-full [--arrow-size:10px]'
          style={{ left: 'var(--arrow-left)' }}
        >
          <div
            data-scope='tooltip'
            data-part='arrow-tip'
            class='size-[var(--arrow-size)] rotate-45 border-l border-t border-border bg-[var(--arrow-background)] group-data-[placement^=top]:rotate-225 [--arrow-background:var(--bg-alt)]'
          />
        </div>
      </div>
    </div>
  )
}

export function TooltipContent(props: ComponentProps<'div'>) {
  const tooltip = useContext(TooltipContext)
  return (
    <Show when={tooltip.open()}>
      <Portal>
        <TooltipPopup {...props} />
      </Portal>
    </Show>
  )
}
