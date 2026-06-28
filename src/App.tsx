import { type Component, lazy, onCleanup, onMount, Show, Suspense } from 'solid-js'
import { StartScreen } from './components/StartScreen'
import { addCommand, commands, eventMatchesHotkey, parseHotkey } from './plugins/api'
import { registerBuiltins } from './plugins/builtins'
import {
  closeCreator,
  closeOverlays,
  cycleMode,
  flushPendingSave,
  openCreator,
  openSnippetsFile,
  parentPath,
  setOverlay,
  setSettingsOpen,
  state,
  toggleLeft,
  toggleRight,
} from './store'

// AppShell pulls in the full editor/markdown/KaTeX/highlight.js stack; defer it
// behind the gate so the StartScreen first paint ships a minimal bundle.
const appShellLoaders = import.meta.glob<{ AppShell: Component }>('./components/AppShell.tsx')
const appShellLoader = appShellLoaders['./components/AppShell.tsx']
if (!appShellLoader) throw new Error('AppShell lazy loader missing')
const AppShell = lazy(() => appShellLoader().then((m) => ({ default: m.AppShell })))

const App: Component = () => {
  onMount(() => {
    registerCoreCommands()
    registerBuiltins()
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('blur', flushPendingSave)
    document.addEventListener('visibilitychange', onVisibility)
  })
  onCleanup(() => {
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('blur', flushPendingSave)
    document.removeEventListener('visibilitychange', onVisibility)
  })

  return (
    <Show when={state.status !== 'gate'} fallback={<StartScreen />}>
      <Suspense
        fallback={<div class="grid h-screen place-items-center text-sm opacity-60">Opening…</div>}
      >
        <AppShell />
      </Suspense>
    </Show>
  )
}

function onVisibility(): void {
  if (document.hidden) flushPendingSave()
}

function onKeyDown(e: KeyboardEvent): void {
  // CodeMirror (when focused) handles its keys first — e.g. Mod+B = bold. If it or
  // the browser already handled the event, don't also run a global command (which
  // would otherwise toggle the sidebar on Mod+B). Editor shortcuts take priority.
  if (e.defaultPrevented) return
  if (e.key === 'Escape') {
    closeOverlays()
    setSettingsOpen(false)
    closeCreator()
    return
  }
  for (const cmd of commands.list) {
    if (cmd.hotkey && eventMatchesHotkey(e, parseHotkey(cmd.hotkey))) {
      e.preventDefault()
      void cmd.run()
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
    name: 'Quick switcher: open note',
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
    run: () => cycleMode(),
  })
  addCommand({
    id: 'opal:new-note',
    name: 'Create new note',
    hotkey: 'Mod+N',
    icon: 'file-plus',
    run: () => openCreator('note', state.activeFile ? parentPath(state.activeFile) : ''),
  })
  addCommand({
    id: 'opal:new-folder',
    name: 'Create new folder',
    icon: 'folder-plus',
    run: () => openCreator('folder', state.activeFile ? parentPath(state.activeFile) : ''),
  })
  addCommand({
    id: 'opal:save',
    name: 'Save current note',
    hotkey: 'Mod+S',
    icon: 'save',
    run: () => flushPendingSave(),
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
