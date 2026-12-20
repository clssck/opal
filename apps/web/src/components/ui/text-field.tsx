import type { ComponentProps } from '@solidjs/web'
import { omit } from 'solid-js'
import { cn } from '../../lib/utils'

export function TextField(props: ComponentProps<'div'>) {
  return <div data-scope='field' data-part='root' {...props} />
}

export function TextFieldInput(props: ComponentProps<'input'>) {
  return (
    <input
      data-scope='field'
      data-part='input'
      class={cn(
        'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        props.class,
      )}
      {...omit(props, 'class')}
    />
  )
}
