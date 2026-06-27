import type { PolymorphicProps } from '@kobalte/core/polymorphic'
import * as TooltipPrimitive from '@kobalte/core/tooltip'
import { type JSX, mergeProps, splitProps, type ValidComponent } from 'solid-js'
import { cn } from '../../lib/utils'

const Tooltip = (props: TooltipPrimitive.TooltipRootProps) => {
  const merged = mergeProps({ openDelay: 300 }, props)
  return <TooltipPrimitive.Root {...merged} />
}

const TooltipTrigger = TooltipPrimitive.Trigger

type TooltipContentProps<T extends ValidComponent = 'div'> =
  TooltipPrimitive.TooltipContentProps<T> & {
    class?: string
    children?: JSX.Element
  }

const TooltipContent = <T extends ValidComponent = 'div'>(
  props: PolymorphicProps<T, TooltipContentProps<T>>,
) => {
  const [local, rest] = splitProps(props as TooltipContentProps, ['class', 'children'])
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        class={cn(
          'z-50 overflow-hidden rounded-md border border-border bg-popover px-2.5 py-1 text-xs text-popover-foreground shadow-md',
          'data-[expanded]:animate-in data-[expanded]:fade-in-0 data-[closed]:animate-out data-[closed]:fade-out-0',
          local.class,
        )}
        {...rest}
      >
        {local.children}
        <TooltipPrimitive.Arrow />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  )
}

export { Tooltip, TooltipContent, TooltipTrigger }
