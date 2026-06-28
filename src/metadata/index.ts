import type { DvPage } from '../dataview/types'
import type { RequestMessage } from './protocol'
import type { Backlink, GraphData, IndexProgress, SearchHit, TagCount, TaskItem } from './types'

interface Pending {
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
}

// Main-thread bridge to the indexing worker: a typed, promise-based RPC plus
// progress/change subscriptions the store turns into Solid signals.
export class MetadataClient {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
  private seq = 0
  private readonly pending = new Map<number, Pending>()
  private readonly progressCbs = new Set<(p: IndexProgress) => void>()
  private readonly changeCbs = new Set<() => void>()

  constructor() {
    this.worker.onmessage = (e: MessageEvent) => this.onMessage(e.data)
  }

  init(root: FileSystemDirectoryHandle, vaultId: string): Promise<{ count: number }> {
    return this.request<{ count: number }>({ type: 'init', root, vaultId })
  }
  pause(): Promise<void> {
    return this.request<void>({ type: 'pause' })
  }
  resume(): Promise<void> {
    return this.request<void>({ type: 'resume' })
  }
  update(path: string, content: string): Promise<void> {
    return this.request<void>({ type: 'update', path, content })
  }
  remove(path: string): Promise<void> {
    return this.request<void>({ type: 'remove', path })
  }
  rename(from: string, to: string): Promise<void> {
    return this.request<void>({ type: 'rename', from, to })
  }
  search(query: string, limit = 50): Promise<SearchHit[]> {
    return this.request<SearchHit[]>({ type: 'search', query, limit })
  }
  backlinks(path: string): Promise<Backlink[]> {
    return this.request<Backlink[]>({ type: 'backlinks', path })
  }
  tags(): Promise<TagCount[]> {
    return this.request<TagCount[]>({ type: 'tags' })
  }
  graph(): Promise<GraphData> {
    return this.request<GraphData>({ type: 'graph' })
  }
  tasks(): Promise<TaskItem[]> {
    return this.request<TaskItem[]>({ type: 'tasks' })
  }
  pages(): Promise<DvPage[]> {
    return this.request<DvPage[]>({ type: 'pages' })
  }

  purgeLocalIndexes(): Promise<void> {
    return this.request<void>({ type: 'purge-local-indexes' })
  }

  onProgress(cb: (p: IndexProgress) => void): () => void {
    this.progressCbs.add(cb)
    return () => this.progressCbs.delete(cb)
  }
  onChange(cb: () => void): () => void {
    this.changeCbs.add(cb)
    return () => this.changeCbs.delete(cb)
  }
  dispose(): void {
    this.worker.terminate()
    this.pending.clear()
  }

  private request<T>(msg: RequestMessage): Promise<T> {
    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      // Trusted in-process RPC: the worker returns the result type each method
      // declares, so the raw value is handed back through the typed resolve.
      this.pending.set(id, { resolve: (value) => resolve(value as T), reject })
      // Handle objects are cloneable but NOT transferable — post without a list.
      this.worker.postMessage({ ...msg, id })
    })
  }

  private onMessage(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null || !('type' in msg)) return

    if (msg.type === 'response' && 'id' in msg && typeof msg.id === 'number') {
      this.handleResponse(msg.id, msg)
      return
    }

    if (msg.type === 'progress' && 'progress' in msg) {
      this.handleProgress(msg)
      return
    }

    if (msg.type === 'changed') {
      for (const cb of this.changeCbs) cb()
    }
  }

  private handleResponse(id: number, msg: object): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    if ('ok' in msg && msg.ok === true) {
      entry.resolve('result' in msg ? msg.result : undefined)
    } else {
      const error = 'error' in msg && typeof msg.error === 'string' ? msg.error : 'worker error'
      entry.reject(new Error(error))
    }
  }

  private handleProgress(msg: { progress: unknown }): void {
    // Trusted worker payload shaped as IndexProgress.
    const p = msg.progress as IndexProgress
    for (const cb of this.progressCbs) cb(p)
  }
}

export * from './types'
