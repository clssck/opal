import type { ComponentProps } from '@solidjs/web'
import { createMemo, createSignal, omit } from 'solid-js'
import { cn } from '../../lib/utils'

interface SliderProps extends Omit<ComponentProps<'div'>, 'aria-label'> {
  'aria-label'?: readonly string[]
  min?: number
  max?: number
  step?: number
  value?: readonly number[]
  defaultValue?: readonly number[]
  onValueChange?: (details: { value: [number] }) => void
  onValueChangeEnd?: (details: { value: [number] }) => void
  disabled?: boolean
  name?: string
}

export function Slider(props: SliderProps) {
  const [uncontrolled, setUncontrolled] = createSignal(() => props.defaultValue?.[0])
  const min = () => props.min ?? 0
  const max = () => props.max ?? 100
  const step = () => props.step ?? 1
  const value = createMemo(() => {
    const low = min()
    const high = Math.max(low, max())
    const increment = step()
    const raw = props.value?.[0] ?? uncontrolled() ?? low
    const highestStep = Math.floor((high - low) / increment + 1e-10)
    return Math.min(
      high,
      low + Math.max(0, Math.min(highestStep, Math.round((raw - low) / increment))) * increment,
    )
  })
  const fraction = () => (max() > min() ? (value() - min()) / (max() - min()) : 0)

  return (
    <div
      data-scope='slider'
      data-part='root'
      data-orientation='horizontal'
      data-disabled={props.disabled ? '' : undefined}
      class={cn('relative flex w-full touch-none select-none items-center', props.class)}
      {...omit(
        props,
        'class',
        'aria-label',
        'aria-labelledby',
        'aria-describedby',
        'min',
        'max',
        'step',
        'value',
        'defaultValue',
        'onValueChange',
        'onValueChangeEnd',
        'disabled',
        'name',
      )}
    >
      <div
        data-scope='slider'
        data-part='control'
        data-orientation='horizontal'
        class='relative flex w-full touch-none select-none items-center'
      >
        <input
          type='range'
          role='slider'
          data-scope='slider'
          data-part='hidden-input'
          class='peer absolute inset-x-0 top-1/2 z-10 m-0 h-6 w-full -translate-y-1/2 cursor-pointer appearance-none opacity-0 [&::-moz-range-thumb]:size-3.5 [&::-webkit-slider-thumb]:size-3.5 [&::-webkit-slider-thumb]:appearance-none'
          min={min()}
          max={max()}
          step={step()}
          value={value()}
          disabled={props.disabled}
          name={props.name}
          aria-label={props['aria-label']?.[0]}
          aria-labelledby={props['aria-labelledby']}
          aria-describedby={props['aria-describedby']}
          onInput={(event) => {
            const next = event.currentTarget.valueAsNumber
            if (props.value === undefined) setUncontrolled(next)
            props.onValueChange?.({ value: [next] })
          }}
          onChange={(event) => {
            props.onValueChangeEnd?.({ value: [event.currentTarget.valueAsNumber] })
          }}
        />
        <div
          data-scope='slider'
          data-part='track'
          data-orientation='horizontal'
          aria-hidden='true'
          class='relative h-1.5 grow rounded-sm bg-secondary'
        >
          <div
            data-scope='slider'
            data-part='range'
            data-orientation='horizontal'
            class='absolute h-full rounded-sm bg-primary'
            style={{ width: `${fraction() * 100}%` }}
          />
        </div>
        <div
          data-scope='slider'
          data-part='thumb'
          data-orientation='horizontal'
          data-index='0'
          aria-hidden='true'
          data-disabled={props.disabled ? '' : undefined}
          class='pointer-events-none absolute -top-1 block h-3.5 w-3.5 -translate-x-1/2 rounded-sm border border-[var(--border-strong)] bg-background shadow-xs outline-hidden ring-ring transition-colors peer-focus-visible:ring-2 data-[disabled]:opacity-50 rtl:translate-x-1/2'
          style={{ 'inset-inline-start': `calc(0.4375rem + (100% - 0.875rem) * ${fraction()})` }}
        />
      </div>
    </div>
  )
}
