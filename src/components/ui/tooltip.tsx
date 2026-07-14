import {
  type TooltipContentProps as ArkTooltipContentProps,
  Tooltip as TooltipPrimitive,
  type TooltipRootProps,
} from '@ark-ui/solid/tooltip'
import { type JSX, mergeProps, splitProps } from 'solid-js'
import { Portal } from 'solid-js/web'
import { cn } from '../../lib/utils'

const Tooltip = (props: TooltipRootProps) => {
  const merged = mergeProps({ openDelay: 300 }, props)
  return <TooltipPrimitive.Root {...merged} />
}

const TooltipTrigger = TooltipPrimitive.Trigger

type TooltipContentProps = ArkTooltipContentProps & {
  class?: string
  children?: JSX.Element
}

const TooltipContent = (props: TooltipContentProps) => {
  const [local, rest] = splitProps(props, ['class', 'children'])
  return (
    <Portal>
      <TooltipPrimitive.Positioner>
        <TooltipPrimitive.Content
          class={cn(
            'z-50 overflow-hidden rounded-md border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-sm',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
            local.class,
          )}
          {...rest}
        >
          {local.children}
          <TooltipPrimitive.Arrow class="[--arrow-size:10px]">
            <TooltipPrimitive.ArrowTip class="[--arrow-background:var(--bg-alt)] border-l border-t border-border" />
          </TooltipPrimitive.Arrow>
        </TooltipPrimitive.Content>
      </TooltipPrimitive.Positioner>
    </Portal>
  )
}

export { Tooltip, TooltipContent, TooltipTrigger }
