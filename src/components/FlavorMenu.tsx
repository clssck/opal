import Check from 'lucide-solid/icons/check'
import Palette from 'lucide-solid/icons/palette'
import { type Component, For, Show } from 'solid-js'
import { buttonVariants } from '~/components/ui/buttonVariants'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
import { setFlavor, state } from '../store'
import { FLAVORS, PALETTES } from '../theme/catppuccin'
import './FlavorMenu.css'

export const FlavorMenu: Component = () => (
  <DropdownMenu positioning={{ placement: 'bottom-end' }}>
    <DropdownMenuTrigger
      class={buttonVariants({ variant: 'ghost', size: 'icon' })}
      title="Theme"
      aria-label="Theme"
    >
      <Palette size={18} />
    </DropdownMenuTrigger>
    <DropdownMenuContent>
      <For each={FLAVORS}>
        {(f) => (
          <DropdownMenuItem value={f.id} class="gap-2.5" onSelect={() => setFlavor(f.id)}>
            <span
              class="flavor-swatch"
              style={{ background: PALETTES[f.id].base, 'border-color': PALETTES[f.id].surface2 }}
            >
              <span class="flavor-dot" style={{ background: PALETTES[f.id].mauve }} />
            </span>
            <span class="flavor-label">{f.label}</span>
            <Show when={state.flavor === f.id}>
              <Check class="flavor-check" size={15} />
            </Show>
          </DropdownMenuItem>
        )}
      </For>
    </DropdownMenuContent>
  </DropdownMenu>
)
