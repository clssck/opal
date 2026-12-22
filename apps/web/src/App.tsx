import { isCanvasPath } from '@opal/core/modules'
import { type Component, Errored, Loading, onSettled, Show } from 'solid-js'
import { StartScreen } from './components/StartScreen'
import { buttonVariants } from './components/ui/buttonVariants'
import { addCommand, commands, eventMatchesHotkey, parseHotkey } from './plugins/api'
import { registerBuiltins } from './plugins/builtins'
import { AppShell } from './prefetch'
import { NARROW_MAX } from './responsive'
import {
  activePath,
  activeTab,
  closeOverlays,
  closeTab,
  cycleMode,
  cycleWorkspaceTab,
  flushPendingSave,
  installUnsavedChangesGuard,
  openCreator,
  openSnippetsFile,
  parentPath,
  reopenClosedTab,
  setOverlay,
  setSettingsOpen,
  state,
  toggleLeft,
  toggleRight,
} from './store'

const App: Component = () => {
  onSettled(() => {
    registerCoreCommands()
    registerBuiltins()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', flushPendingSave)
    document.addEventListener('visibilitychange', onVisibility)
    const removeUnsavedChangesGuard = installUnsavedChangesGuard()
    return () => {
      removeUnsavedChangesGuard()
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('blur', flushPendingSave)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  })

  return (
    <Show when={state.status !== 'gate'} fallback={<StartScreen />}>
      <Errored fallback={(error) => <ShellLoadError error={error()} />}>
        <Loading
          fallback={<div class='grid h-screen place-items-center text-sm opacity-60'>Opening…</div>}
        >
          <AppShell />
        </Loading>
      </Errored>
    </Show>
  )
}

// A failed AppShell chunk load (e.g. a tab left open across a redeploy) or a
// render error would otherwise leave the "Opening…" fallback up forever.
const ShellLoadError: Component<{ error: unknown }> = (props) => (
  <div class='grid h-screen place-items-center p-6 text-sm'>
    <div class='grid max-w-md gap-3 text-center' role='alert'>
      <p>Opal couldn’t finish loading.</p>
      <p class='opacity-60'>
        {props.error instanceof Error ? props.error.message : String(props.error)}
      </p>
      <button
        type='button'
        class={buttonVariants({ class: 'justify-self-center' })}
        onClick={() => location.reload()}
      >
        Reload
      </button>
    </div>
  </div>
)

function onVisibility(): void {
  if (document.hidden) flushPendingSave()
}

function onKeyDown(e: KeyboardEvent): void {
  // CodeMirror (when focused) handles its keys first — e.g. Mod+B = bold. If it or
  // the browser already handled the event, don't also run a global command (which
  // would otherwise toggle the sidebar on Mod+B). Editor shortcuts take priority.
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || (e.metaKey && e.ctrlKey)) return
  // Native template and task dialogs aren't represented in workspace state.
  // Leave their Escape/cancel behavior to the dialog even if no control has focus.
  if (document.querySelector('dialog[open]')) return

  const { ui } = state
  const overlay = ui.palette || ui.switcher || ui.search || ui.graph || state.creator
  const mod = e.metaKey || e.ctrlKey
  if (e.key === 'Escape') {
    if (e.repeat || mod || e.altKey || e.shiftKey) return
    // Route the entire stack here, after focused controls have had their turn.
    if (overlay) closeOverlays()
    else if (ui.settings) setSettingsOpen(false)
    else if (ui.planner) closeOverlays()
    else if (
      state.status !== 'gate' &&
      (ui.left || ui.right) &&
      window.matchMedia(`(max-width: ${NARROW_MAX}px)`).matches
    ) {
      if (ui.left) toggleLeft()
      if (ui.right) toggleRight()
    } else return
    e.preventDefault()
    return
  }

  if (overlay) return
  // Settings and the planner don't block the workspace. Only their inputs
  // suppress global shortcuts when they have focus.
  const target = e.target instanceof Element ? e.target : document.activeElement
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable || target.matches('input, textarea, select')) &&
    target.closest('[role=dialog], .opal-workspace-planner')
  )
    return

  const plainMod = mod && !e.shiftKey && !e.altKey
  if (plainMod && (e.key === 'PageUp' || e.key === 'PageDown')) {
    e.preventDefault()
    void cycleWorkspaceTab(e.key === 'PageUp' ? 'previous' : 'next')
    return
  }
  if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === 'Tab') {
    e.preventDefault()
    void cycleWorkspaceTab(e.shiftKey ? 'previous' : 'next')
    return
  }
  if (plainMod && e.key.toLowerCase() === 'w') {
    const tab = activeTab()
    if (!tab && !e.repeat) return
    e.preventDefault()
    if (tab && !e.repeat) void closeTab(tab.id)
    return
  }
  for (const cmd of commands.list) {
    if (cmd.hotkey && eventMatchesHotkey(e, parseHotkey(cmd.hotkey)) && cmd.enabled?.() !== false) {
      e.preventDefault()
      if (!e.repeat) void cmd.run()
      return
    }
  }
}

function registerCoreCommands(): void {
  addCommand({
    id: 'opal:command-palette',
    name: 'Command palette',
    hotkey: 'Mod+P',
    icon: 'command',
    run: () => setOverlay('palette', true),
  })
  addCommand({
    id: 'opal:quick-switcher',
    name: 'Quick switcher: open note or canvas',
    hotkey: 'Mod+O',
    icon: 'corner-down-left',
    run: () => setOverlay('switcher', true),
  })
  addCommand({
    id: 'opal:search',
    name: 'Search in all notes',
    hotkey: 'Mod+Shift+F',
    icon: 'search',
    run: () => setOverlay('search', true),
  })
  addCommand({
    id: 'opal:cycle-mode',
    name: 'Cycle view: source / live / reading',
    hotkey: 'Mod+E',
    icon: 'book-open',
    enabled: () => !isCanvasPath(activePath() ?? ''),
    run: () => cycleMode(),
  })
  addCommand({
    id: 'opal:new-note',
    name: 'Create new note',
    hotkey: 'Mod+N',
    icon: 'file-plus',
    run: () => {
      const path = activePath()
      openCreator('note', path ? parentPath(path) : '')
    },
  })
  addCommand({
    id: 'opal:new-folder',
    name: 'Create new folder',
    icon: 'folder-plus',
    run: () => {
      const path = activePath()
      openCreator('folder', path ? parentPath(path) : '')
    },
  })
  addCommand({
    id: 'opal:save',
    name: 'Save current file',
    hotkey: 'Mod+S',
    icon: 'save',
    run: () => flushPendingSave(),
  })
  addCommand({
    id: 'opal:close-tab',
    name: 'Close current tab',
    hotkey: 'Mod+W',
    icon: 'x',
    run: () => {
      const tab = activeTab()
      if (tab) void closeTab(tab.id)
    },
  })
  addCommand({
    id: 'opal:reopen-closed-tab',
    name: 'Reopen closed tab',
    hotkey: 'Mod+Shift+T',
    icon: 'rotate-ccw',
    run: () => void reopenClosedTab(),
  })
  addCommand({
    id: 'opal:previous-tab',
    name: 'Previous tab',
    hotkey: 'Mod+PageUp',
    icon: 'chevron-left',
    run: () => void cycleWorkspaceTab('previous'),
  })
  addCommand({
    id: 'opal:next-tab',
    name: 'Next tab',
    hotkey: 'Mod+PageDown',
    icon: 'chevron-right',
    run: () => void cycleWorkspaceTab('next'),
  })
  addCommand({
    id: 'opal:open-snippets',
    name: 'Open snippets file',
    icon: 'replace',
    run: () => void openSnippetsFile(),
  })
  addCommand({
    id: 'opal:toggle-left',
    name: 'Toggle file explorer',
    hotkey: 'Mod+B',
    icon: 'panel-left',
    run: () => toggleLeft(),
  })
  addCommand({
    id: 'opal:toggle-right',
    name: 'Toggle right sidebar',
    hotkey: 'Mod+Shift+B',
    icon: 'panel-right',
    run: () => toggleRight(),
  })
}

export default App
