import type { PolymorphicProps } from '@kobalte/core/polymorphic'
import * as TextFieldPrimitive from '@kobalte/core/text-field'
import { splitProps, type ValidComponent } from 'solid-js'
import { cn } from '../../lib/utils'

const TextField = TextFieldPrimitive.Root

type TextFieldInputProps<T extends ValidComponent = 'input'> =
  TextFieldPrimitive.TextFieldInputProps<T> & { class?: string }

const TextFieldInput = <T extends ValidComponent = 'input'>(
  props: PolymorphicProps<T, TextFieldInputProps<T>>,
) => {
  const [local, rest] = splitProps(props as TextFieldInputProps, ['class'])
  return (
    <TextFieldPrimitive.Input
      class={cn(
        'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        local.class,
      )}
      {...rest}
    />
  )
}

export { TextField, TextFieldInput }
