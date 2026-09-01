import {
  Menu,
  type MenuContentProps,
  type MenuItemProps,
  type MenuSeparatorProps,
} from '@ark-ui/solid/menu'
import { splitProps } from 'solid-js'
import { Portal } from 'solid-js/web'
import { cn } from '../../lib/utils'

const DropdownMenu = Menu.Root
const DropdownMenuTrigger = Menu.Trigger

type DropdownMenuContentProps = MenuContentProps

const DropdownMenuContent = (props: DropdownMenuContentProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <Portal>
      <Menu.Positioner>
        <Menu.Content
          class={cn(
            'z-50 min-w-[8rem] overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-xs',
            'data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0',
            local.class,
          )}
          {...rest}
        />
      </Menu.Positioner>
    </Portal>
  )
}

type DropdownMenuItemProps = MenuItemProps

const DropdownMenuItem = (props: DropdownMenuItemProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return (
    <Menu.Item
      class={cn(
        'relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-sm outline-hidden transition-colors data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        local.class,
      )}
      {...rest}
    />
  )
}

type DropdownMenuSeparatorProps = MenuSeparatorProps

const DropdownMenuSeparator = (props: DropdownMenuSeparatorProps) => {
  const [local, rest] = splitProps(props, ['class'])
  return <Menu.Separator class={cn('-mx-1 my-1 h-px bg-border', local.class)} {...rest} />
}

export {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
}
