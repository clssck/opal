import type { PolymorphicProps } from '@kobalte/core/polymorphic'
import * as TabsPrimitive from '@kobalte/core/tabs'
import { splitProps, type ValidComponent } from 'solid-js'
import { cn } from '../../lib/utils'

const Tabs = TabsPrimitive.Root

type TabsListProps<T extends ValidComponent = 'div'> = TabsPrimitive.TabsListProps<T> & {
  class?: string
}

const TabsList = <T extends ValidComponent = 'div'>(
  props: PolymorphicProps<T, TabsListProps<T>>,
) => {
  const [local, rest] = splitProps(props as TabsListProps, ['class'])
  return (
    <TabsPrimitive.List
      class={cn(
        'inline-flex h-9 items-center justify-center rounded-md bg-muted p-1 text-muted-foreground',
        local.class,
      )}
      {...rest}
    />
  )
}

type TabsTriggerProps<T extends ValidComponent = 'button'> = TabsPrimitive.TabsTriggerProps<T> & {
  class?: string
}

const TabsTrigger = <T extends ValidComponent = 'button'>(
  props: PolymorphicProps<T, TabsTriggerProps<T>>,
) => {
  const [local, rest] = splitProps(props as TabsTriggerProps, ['class'])
  return (
    <TabsPrimitive.Trigger
      class={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1 text-sm font-medium outline-none transition-all focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[selected]:bg-background data-[selected]:text-foreground data-[selected]:shadow-sm',
        local.class,
      )}
      {...rest}
    />
  )
}

type TabsContentProps<T extends ValidComponent = 'div'> = TabsPrimitive.TabsContentProps<T> & {
  class?: string
}

const TabsContent = <T extends ValidComponent = 'div'>(
  props: PolymorphicProps<T, TabsContentProps<T>>,
) => {
  const [local, rest] = splitProps(props as TabsContentProps, ['class'])
  return (
    <TabsPrimitive.Content
      class={cn('mt-2 outline-none focus-visible:ring-2 focus-visible:ring-ring', local.class)}
      {...rest}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
