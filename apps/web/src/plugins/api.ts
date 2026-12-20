import { createSignal, createStore, getObserver } from 'solid-js'

// Opal's own plugin surface. Obsidian community plugins can't run here (they
// need Obsidian/Electron/Node), so built-in features register web-native
// equivalents through this API: commands (for the palette + hotkeys) and
// reading-view markdown post-processors.

export interface Command {
  id: string
  name: string
  /** e.g. "Mod+P" (Mod = Cmd on macOS, Ctrl elsewhere). */
  hotkey?: string
  /** Lucide icon name for the palette, optional. */
  icon?: string
  /** Shared condition for visibility in the palette and execution by hotkey. */
  enabled?: () => boolean
  run: () => void | Promise<void>
}

export type MarkdownPostProcessor = (root: HTMLElement, ctx: { path: string }) => void

export interface PluginContext {
  addCommand: (cmd: Command) => void
  registerMarkdownPostProcessor: (fn: MarkdownPostProcessor) => void
}

export interface OpalPlugin {
  id: string
  name: string
  setup: (ctx: PluginContext) => void
}

// Registration takes effect immediately for command dispatch. The palette
// subscribes to the same snapshots on Solid's next frame.
let [registeredCommands] = createStore<Command[]>([])
const [commandView, publishCommands] = createSignal(registeredCommands)
const [commands] = createStore({
  get list() {
    return getObserver() ? commandView() : registeredCommands
  },
})
export { commands }

export function addCommand(cmd: Command): void {
  const next = registeredCommands.filter((c) => c.id !== cmd.id)
  next.push(cmd)
  registeredCommands = publishCommands(createStore(next)[0])
}

export function removeCommand(id: string): void {
  const next = registeredCommands.filter((c) => c.id !== id)
  registeredCommands = publishCommands(createStore(next)[0])
}

export function getCommand(id: string): Command | undefined {
  return commands.list.find((c) => c.id === id)
}

export async function runCommand(id: string): Promise<void> {
  const cmd = getCommand(id)
  if (cmd && cmd.enabled?.() !== false) await cmd.run()
}

// Post-processors run once at startup; a plain array is enough.
const postProcessors: MarkdownPostProcessor[] = []

export function registerMarkdownPostProcessor(fn: MarkdownPostProcessor): void {
  postProcessors.push(fn)
}

export function getMarkdownPostProcessors(): readonly MarkdownPostProcessor[] {
  return postProcessors
}

export function registerPlugin(plugin: OpalPlugin): void {
  plugin.setup({ addCommand, registerMarkdownPostProcessor })
}

// --- Hotkeys -------------------------------------------------------------

export interface Hotkey {
  mod: boolean
  shift: boolean
  alt: boolean
  key: string
}

export function parseHotkey(spec: string): Hotkey {
  const parts = spec.toLowerCase().split('+')
  return {
    mod: parts.includes('mod') || parts.includes('ctrl') || parts.includes('cmd'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt') || parts.includes('option'),
    key: parts[parts.length - 1],
  }
}

export function eventMatchesHotkey(e: KeyboardEvent, h: Hotkey): boolean {
  return (
    (e.metaKey || e.ctrlKey) === h.mod &&
    e.shiftKey === h.shift &&
    e.altKey === h.alt &&
    e.key.toLowerCase() === h.key
  )
}
