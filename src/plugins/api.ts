import { createStore } from 'solid-js/store'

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

// Reactive command list so the palette updates live as plugins register.
const [commandStore, setCommandStore] = createStore<{ list: Command[] }>({ list: [] })
export const commands = commandStore

export function addCommand(cmd: Command): void {
  setCommandStore('list', (list) => [...list.filter((c) => c.id !== cmd.id), cmd])
}

export function removeCommand(id: string): void {
  setCommandStore('list', (list) => list.filter((c) => c.id !== id))
}

export function getCommand(id: string): Command | undefined {
  return commandStore.list.find((c) => c.id === id)
}

export async function runCommand(id: string): Promise<void> {
  await getCommand(id)?.run()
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
