import type { ComponentProps } from '@solidjs/web'
import { createContext, createSignal, createUniqueId, omit, onSettled, useContext } from 'solid-js'
import { cn } from '../../lib/utils'
import { callEvent } from './events'

type TabsProps = Omit<ComponentProps<'div'>, 'onChange'> & {
  value?: string
  defaultValue?: string
  onValueChange?: (details: { value: string }) => void
  activationMode?: 'automatic' | 'manual'
  orientation?: 'horizontal' | 'vertical'
}

const TabsContext = createContext<{
  id: () => string
  selected: () => string | undefined
  tabStop: () => string | undefined
  setValue: (value: string) => void
  setFocused: (value: string | undefined) => void
  automatic: () => boolean
  orientation: () => 'horizontal' | 'vertical'
}>()

export function Tabs(props: TabsProps) {
  const id = `tabs-${createUniqueId()}`
  const [value, setValue] = createSignal(() => props.defaultValue)
  const [focused, setFocused] = createSignal<string>()
  const selected = () => props.value ?? value()
  const context = {
    id: () => props.id || id,
    selected,
    tabStop: () => focused() ?? selected(),
    setValue(next: string) {
      if (next === selected()) return
      if (props.value === undefined) setValue(next)
      props.onValueChange?.({ value: next })
    },
    setFocused: (next: string | undefined) => {
      setFocused(next)
    },
    automatic: () => props.activationMode !== 'manual',
    orientation: () => props.orientation ?? ('horizontal' as const),
  }
  return (
    <TabsContext value={context}>
      <div
        id={context.id()}
        data-scope='tabs'
        data-part='root'
        data-orientation={context.orientation()}
        {...omit(
          props,
          'id',
          'value',
          'defaultValue',
          'onValueChange',
          'activationMode',
          'orientation',
        )}
      />
    </TabsContext>
  )
}

const enabledTabs = (list: Element) =>
  Array.from(
    list.querySelectorAll<HTMLButtonElement>('[data-scope=tabs][data-part=trigger]:not(:disabled)'),
  )

export function TabsList(props: ComponentProps<'div'>) {
  const tabs = useContext(TabsContext)
  let list!: HTMLDivElement
  onSettled(() => {
    const first = enabledTabs(list)[0]?.dataset.value
    if (tabs.selected() === undefined && first !== undefined) tabs.setValue(first)
  })
  return (
    <div
      role='tablist'
      aria-orientation={tabs.orientation()}
      ref={[
        (el) => {
          list = el
        },
        props.ref,
      ]}
      data-scope='tabs'
      data-part='list'
      data-orientation={tabs.orientation()}
      class={cn(
        'inline-flex h-8 items-center justify-center rounded-md border border-border bg-muted p-0.5 text-muted-foreground',
        props.class,
      )}
      {...omit(props, 'class', 'ref', 'onFocusOut')}
      onFocusOut={(event) => {
        callEvent(props.onFocusOut, event)
        if (!event.currentTarget.contains(event.relatedTarget as Node | null))
          tabs.setFocused(undefined)
      }}
    />
  )
}

type TriggerProps = Omit<ComponentProps<'button'>, 'value'> & { value: string }

export function TabsTrigger(props: TriggerProps) {
  const tabs = useContext(TabsContext)
  const selected = () => tabs.selected() === props.value
  return (
    <button
      id={`${tabs.id()}-trigger-${props.value}`}
      type='button'
      role='tab'
      aria-controls={`${tabs.id()}-panel-${props.value}`}
      aria-selected={selected() ? 'true' : 'false'}
      tabindex={!props.disabled && tabs.tabStop() === props.value ? 0 : -1}
      data-scope='tabs'
      data-part='trigger'
      data-orientation={tabs.orientation()}
      data-value={props.value}
      data-selected={selected() ? '' : undefined}
      data-disabled={props.disabled ? '' : undefined}
      class={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1 text-sm font-medium outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[selected]:bg-background data-[selected]:text-foreground',
        props.class,
      )}
      {...omit(props, 'class', 'value', 'onClick', 'onKeyDown')}
      onClick={(event) => {
        callEvent(props.onClick, event)
        if (!event.defaultPrevented) {
          tabs.setFocused(props.value)
          tabs.setValue(props.value)
        }
      }}
      onKeyDown={(event) => {
        callEvent(props.onKeyDown, event)
        if (
          event.defaultPrevented ||
          event.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return
        const list = event.currentTarget.closest('[data-scope=tabs][data-part=list]')
        if (!list) return
        const keys =
          tabs.orientation() === 'vertical'
            ? ['ArrowUp', 'ArrowDown']
            : getComputedStyle(list).direction === 'rtl'
              ? ['ArrowRight', 'ArrowLeft']
              : ['ArrowLeft', 'ArrowRight']
        const { key } = event
        if (key !== 'Home' && key !== 'End' && !keys.includes(key)) return
        const triggers = enabledTabs(list)
        const index = triggers.indexOf(event.currentTarget)
        const next =
          key === 'Home'
            ? triggers[0]
            : key === 'End'
              ? triggers.at(-1)
              : triggers[(index + (key === keys[0] ? triggers.length - 1 : 1)) % triggers.length]
        if (next?.dataset.value === undefined) return
        event.preventDefault()
        next.focus()
        tabs.setFocused(next.dataset.value)
        if (tabs.automatic()) tabs.setValue(next.dataset.value)
      }}
    />
  )
}

type PanelProps = ComponentProps<'div'> & { value: string }

export function TabsContent(props: PanelProps) {
  const tabs = useContext(TabsContext)
  const selected = () => tabs.selected() === props.value
  return (
    <div
      id={`${tabs.id()}-panel-${props.value}`}
      role='tabpanel'
      tabindex={0}
      aria-labelledby={`${tabs.id()}-trigger-${props.value}`}
      hidden={!selected()}
      data-scope='tabs'
      data-part='content'
      data-orientation={tabs.orientation()}
      data-selected={selected() ? '' : undefined}
      class={cn('mt-2 outline-hidden focus-visible:ring-2 focus-visible:ring-ring', props.class)}
      {...omit(props, 'class', 'value')}
    />
  )
}
