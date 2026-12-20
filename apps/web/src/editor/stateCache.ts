import type { EditorState, StateEffect } from '@codemirror/state'

export function reconfigureCachedEditorState(
  state: EditorState,
  effects: readonly StateEffect<unknown>[],
): EditorState {
  return state.update({ effects }).state
}

export interface EditorStateCacheEntry<T> {
  tabId: string
  path: string
  state: T
  lastUsed: number
}

/** Bounded, non-reactive cache for ephemeral editor history/render state. */
export class EditorStateCache<T> {
  readonly #entries = new Map<string, EditorStateCacheEntry<T>>()
  #clock = 0

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1)
      throw new Error('Editor state cache limit must be positive.')
  }

  get size(): number {
    return this.#entries.size
  }

  take(tabId: string, path: string): T | null {
    const entry = this.#entries.get(tabId)
    if (!entry || entry.path !== path) return null
    entry.lastUsed = ++this.#clock
    return entry.state
  }

  put(tabId: string, path: string, state: T, protectedTabIds: ReadonlySet<string>): string[] {
    this.#entries.set(tabId, { tabId, path, state, lastUsed: ++this.#clock })
    return this.trim(protectedTabIds)
  }

  updateStates(update: (state: T) => T): void {
    for (const entry of this.#entries.values()) entry.state = update(entry.state)
  }

  delete(tabId: string): void {
    this.#entries.delete(tabId)
  }

  clear(): void {
    this.#entries.clear()
  }

  trim(protectedTabIds: ReadonlySet<string>): string[] {
    const evicted: string[] = []
    while (this.#entries.size > this.limit) {
      let candidate: EditorStateCacheEntry<T> | null = null
      for (const entry of this.#entries.values()) {
        if (protectedTabIds.has(entry.tabId)) continue
        if (!candidate || entry.lastUsed < candidate.lastUsed) candidate = entry
      }
      if (!candidate) break
      this.#entries.delete(candidate.tabId)
      evicted.push(candidate.tabId)
    }
    return evicted
  }
}
