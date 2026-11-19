import Command from 'lucide-solid/icons/command'
import PanelLeft from 'lucide-solid/icons/panel-left'
import PanelRight from 'lucide-solid/icons/panel-right'
import Search from 'lucide-solid/icons/search'
import Settings from 'lucide-solid/icons/settings'
import { type Component, Show } from 'solid-js'
import { buttonVariants } from '~/components/ui/buttonVariants'
import { Tooltip, TooltipContent, TooltipTrigger } from '~/components/ui/tooltip'
import {
  activeDocument,
  setOverlay,
  state,
  toggleLeft,
  toggleRight,
  toggleSettings,
} from '../store'
import { basenameOf, nameOf } from '../vault/walk'
import { FlavorMenu } from './FlavorMenu'
import './Topbar.css'

export const Topbar: Component = () => (
  <header class="topbar">
    <div class="topbar-side">
      <Tooltip>
        <TooltipTrigger
          class={buttonVariants({ variant: 'ghost', size: 'icon' })}
          aria-label="Toggle file explorer (Ctrl/⌘+B)"
          onClick={toggleLeft}
        >
          <PanelLeft size={18} />
        </TooltipTrigger>
        <TooltipContent>Toggle file explorer (Ctrl/⌘+B)</TooltipContent>
      </Tooltip>
      <span class="topbar-vault">{state.vaultName}</span>
    </div>

    <div class="topbar-title">
      <Show when={activeDocument()}>
        {(doc) => (
          <>
            {basenameOf(nameOf(doc().path))}
            <Show when={doc().revision !== doc().savedRevision}>
              <span class="topbar-dot"> •</span>
            </Show>
          </>
        )}
      </Show>
    </div>

    <div class="topbar-side topbar-right">
      <Tooltip>
        <TooltipTrigger
          class={buttonVariants({ variant: 'ghost', size: 'icon' })}
          aria-label="Command palette (Ctrl/⌘+P)"
          onClick={() => setOverlay('palette', true)}
        >
          <Command size={18} />
        </TooltipTrigger>
        <TooltipContent>Command palette (Ctrl/⌘+P)</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          class={buttonVariants({ variant: 'ghost', size: 'icon' })}
          aria-label="Search all notes (Ctrl/⌘+Shift+F)"
          onClick={() => setOverlay('search', true)}
        >
          <Search size={18} />
        </TooltipTrigger>
        <TooltipContent>Search all notes (Ctrl/⌘+Shift+F)</TooltipContent>
      </Tooltip>
      <FlavorMenu />
      <Tooltip>
        <TooltipTrigger
          class={buttonVariants({ variant: 'ghost', size: 'icon' })}
          aria-label="Settings (Ctrl/⌘+,)"
          onClick={() => toggleSettings()}
        >
          <Settings size={18} />
        </TooltipTrigger>
        <TooltipContent>Settings (Ctrl/⌘+,)</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger
          class={buttonVariants({ variant: 'ghost', size: 'icon' })}
          aria-label="Toggle right sidebar (Ctrl/⌘+Shift+B)"
          onClick={toggleRight}
        >
          <PanelRight size={18} />
        </TooltipTrigger>
        <TooltipContent>Toggle right sidebar (Ctrl/⌘+Shift+B)</TooltipContent>
      </Tooltip>
    </div>
  </header>
)
