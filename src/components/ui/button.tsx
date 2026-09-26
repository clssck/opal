import { ark, type HTMLArkProps } from '@ark-ui/solid/factory'
import { splitProps } from 'solid-js'
import { cn } from '../../lib/utils'
import { type ButtonVariantProps, buttonVariants } from './buttonVariants'

type ButtonProps = HTMLArkProps<'button'> & ButtonVariantProps

const Button = (props: ButtonProps) => {
  const [local, rest] = splitProps(props, ['class', 'variant', 'size', 'type'])
  return (
    <ark.button
      type={local.type ?? 'button'}
      class={cn(buttonVariants({ variant: local.variant, size: local.size }), local.class)}
      {...rest}
    />
  )
}

export { Button }
