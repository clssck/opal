import type { ComponentProps } from '@solidjs/web'
import { omit } from 'solid-js'
import { cn } from '../../lib/utils'
import { type ButtonVariantProps, buttonVariants } from './buttonVariants'

type ButtonProps = ComponentProps<'button'> & ButtonVariantProps

export function Button(props: ButtonProps) {
  return (
    <button
      type={props.type || 'button'}
      class={cn(buttonVariants({ variant: props.variant, size: props.size }), props.class)}
      {...omit(props, 'class', 'variant', 'size', 'type')}
    />
  )
}
