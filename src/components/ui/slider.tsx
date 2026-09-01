import { Slider as SliderPrimitive } from '@ark-ui/solid/slider'
import { splitProps } from 'solid-js'
import { cn } from '../../lib/utils'

type SliderProps = SliderPrimitive.RootProps

const Slider = (props: SliderProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <SliderPrimitive.Root
      class={cn('relative flex w-full touch-none select-none items-center', local.class)}
      {...rest}
    >
      <SliderPrimitive.Control class="relative flex w-full touch-none select-none items-center">
        <SliderPrimitive.Track class="relative h-1.5 grow rounded-sm bg-secondary">
          <SliderPrimitive.Range class="absolute h-full rounded-sm bg-primary" />
        </SliderPrimitive.Track>
        <SliderPrimitive.Thumb
          index={0}
          class="-top-1 block h-3.5 w-3.5 rounded-sm border border-[var(--border-strong)] bg-background shadow-xs outline-hidden ring-ring transition-colors focus-visible:ring-2 data-[disabled]:pointer-events-none data-[disabled]:opacity-50"
        >
          <SliderPrimitive.HiddenInput />
        </SliderPrimitive.Thumb>
      </SliderPrimitive.Control>
    </SliderPrimitive.Root>
  )
}

export { Slider }
