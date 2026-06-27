import type { PolymorphicProps } from '@kobalte/core/polymorphic'
import * as SliderPrimitive from '@kobalte/core/slider'
import { splitProps, type ValidComponent } from 'solid-js'
import { cn } from '../../lib/utils'

type SliderProps<T extends ValidComponent = 'div'> = SliderPrimitive.SliderRootProps<T> & {
  class?: string
}

const Slider = <T extends ValidComponent = 'div'>(props: PolymorphicProps<T, SliderProps<T>>) => {
  const [local, rest] = splitProps(props as SliderProps, ['class'])
  return (
    <SliderPrimitive.Root
      class={cn('relative flex w-full touch-none select-none items-center', local.class)}
      {...rest}
    >
      <SliderPrimitive.Track class="relative h-2 grow rounded-full bg-secondary">
        <SliderPrimitive.Fill class="absolute h-full rounded-full bg-primary" />
        <SliderPrimitive.Thumb class="-top-1 block h-4 w-4 rounded-full border border-primary bg-background outline-none ring-ring transition-colors focus-visible:ring-2 disabled:pointer-events-none disabled:opacity-50">
          <SliderPrimitive.Input />
        </SliderPrimitive.Thumb>
      </SliderPrimitive.Track>
    </SliderPrimitive.Root>
  )
}

export { Slider }
