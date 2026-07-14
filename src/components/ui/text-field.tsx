import { Field, type FieldInputProps } from '@ark-ui/solid/field'
import { splitProps } from 'solid-js'
import { cn } from '../../lib/utils'

const TextField = Field.Root

type TextFieldInputProps = FieldInputProps

const TextFieldInput = (props: TextFieldInputProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <Field.Input
      class={cn(
        'flex h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50',
        local.class,
      )}
      {...rest}
    />
  )
}

export { TextField, TextFieldInput }
