import {
  type TabContentProps,
  type TabListProps,
  Tabs as TabsPrimitive,
  type TabTriggerProps,
} from '@ark-ui/solid/tabs'
import { splitProps } from 'solid-js'
import { cn } from '../../lib/utils'

const Tabs = TabsPrimitive.Root

const TabsList = (props: TabListProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <TabsPrimitive.List
      class={cn(
        'inline-flex h-8 items-center justify-center rounded-md border border-border bg-muted p-0.5 text-muted-foreground',
        local.class,
      )}
      {...rest}
    />
  )
}

const TabsTrigger = (props: TabTriggerProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <TabsPrimitive.Trigger
      class={cn(
        'inline-flex items-center justify-center whitespace-nowrap rounded-sm px-3 py-1 text-sm font-medium outline-hidden transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-[selected]:bg-background data-[selected]:text-foreground',
        local.class,
      )}
      {...rest}
    />
  )
}

const TabsContent = (props: TabContentProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <TabsPrimitive.Content
      class={cn('mt-2 outline-hidden focus-visible:ring-2 focus-visible:ring-ring', local.class)}
      {...rest}
    />
  )
}

export { Tabs, TabsContent, TabsList, TabsTrigger }
