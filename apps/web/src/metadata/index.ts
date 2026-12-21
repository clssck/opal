import type { DvPage } from '@opal/core/dataview'
import type { TaskItem } from '@opal/core/tasks'
import type { FileStat } from '../types'
import { DEMO_VAULT_ID } from '../vault/demo'
import type {
  PageSnapshot,
  RequestMessage,
  TaskChunk,
  WorkerResponseError,
  WorkerResponseErrorCode,
} from './protocol'
import type { Backlink, GraphData, GraphMode, IndexProgress, SearchHit, TagCount } from './types'

interface PageCache {
  pending?: Promise<DvPage[]>
  snapshot?: WeakRef<DvPage[]>
}

interface Pending {
  type: RequestMessage['type']
  resolve: (value: unknown) => void
  reject: (error: unknown) => void
  // Chunks of one task snapshot, published only when its last chunk arrives.
  tasks?: TaskItem[]
}

export type MetadataClientErrorCode =
  | WorkerResponseErrorCode
  | 'disposed'
  | 'worker-crashed'
  | 'worker-message-error'
  | 'post-message-failed'
  | 'protocol-error'

export class MetadataClientError extends Error {
  constructor(
    readonly code: MetadataClientErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
    this.name = 'MetadataClientError'
  }
}

export class MetadataDisposedError extends MetadataClientError {
  constructor() {
    super('disposed', 'Metadata client has been disposed.')
    this.name = 'MetadataDisposedError'
  }
}

// Main-thread bridge to the indexing worker: a typed, promise-based RPC plus
// progress/change subscriptions the store turns into Solid signals.
export class MetadataClient {
  private readonly worker: Worker
  private seq = 0
  private readonly pending = new Map<number, Pending>()
  private readonly searches = new Map<string, Promise<SearchHit[]>>()
  private readonly full: PageCache = {}
  private readonly fields: PageCache = {}
  private recentFields?: DvPage[]
  private releaseFields?: Parameters<typeof clearTimeout>[0]
  private readonly progressCbs = new Set<(p: IndexProgress) => void>()
  private readonly changeCbs = new Set<() => void>()
  private readonly terminalErrorCbs = new Set<(error: MetadataClientError) => void>()
  private terminalError: MetadataClientError | null = null

  constructor(worker?: Worker) {
    this.worker = worker ?? new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })
    this.worker.onmessage = (event: MessageEvent) => this.onMessage(event.data)
    this.worker.onerror = (event: ErrorEvent) => {
      this.failTerminal(
        new MetadataClientError(
          'worker-crashed',
          event.message || 'Metadata worker crashed.',
          event.error === undefined ? undefined : { cause: event.error },
        ),
      )
    }
    this.worker.onmessageerror = () => {
      this.failTerminal(
        new MetadataClientError(
          'worker-message-error',
          'Metadata worker emitted an unreadable message.',
        ),
      )
    }
  }

  init(root: FileSystemDirectoryHandle, vaultId: string): Promise<{ count: number }> {
    // WebKit exposes OPFS handles but cannot structured-clone them to a worker.
    return this.request<{ count: number }>({
      type: 'init',
      root: vaultId === DEMO_VAULT_ID ? 'demo' : root,
      vaultId,
    })
  }
  pause(): Promise<void> {
    return this.request<void>({ type: 'pause' })
  }
  resume(): Promise<void> {
    return this.request<void>({ type: 'resume' })
  }
  update(path: string, content: string, stat?: FileStat): Promise<void> {
    return this.request<void>({ type: 'update', path, content, ...(stat && { stat }) })
  }
  remove(path: string): Promise<void> {
    return this.request<void>({ type: 'remove', path })
  }
  rename(from: string, to: string): Promise<void> {
    return this.request<void>({ type: 'rename', from, to })
  }
  search(query: string, limit = 50): Promise<SearchHit[]> {
    // Backspacing and revisiting results should not queue another FTS read
    // behind vault scans. Only retain small, interactive result windows.
    if (limit > 100 || query.length > 256 || this.terminalError)
      return this.request<SearchHit[]>({ type: 'search', query, limit })
    const key = `${limit}:${query}`
    let result = this.searches.get(key)
    if (!result) {
      result = this.request<SearchHit[]>({ type: 'search', query, limit })
      if (this.searches.size >= 8) this.searches.delete(this.searches.keys().next().value!)
      this.searches.set(key, result)
      void result.catch(() => {
        if (this.searches.get(key) === result) this.searches.delete(key)
      })
    }
    // Callers own their mutable hits, including the nested highlight ranges.
    return result.then((hits) => structuredClone(hits))
  }
  backlinks(path: string): Promise<Backlink[]> {
    return this.request<Backlink[]>({ type: 'backlinks', path })
  }
  tags(): Promise<TagCount[]> {
    return this.request<TagCount[]>({ type: 'tags' })
  }
  graph(mode: GraphMode = 'sampled'): Promise<GraphData> {
    return this.request<GraphData>({ type: 'graph', mode })
  }
  tasks(): Promise<TaskItem[]> {
    return this.request<TaskItem[]>({ type: 'tasks' })
  }
  pages(mode: 'full' | 'fields' = 'full'): Promise<DvPage[]> {
    // Opening a search hit unmounts the dashboard. Keep its narrow snapshot
    // alive across brief navigation even when planner allocations trigger GC.
    const cache = this[mode]
    if (mode === 'fields') {
      const fields = this.recentFields ?? cache.snapshot?.deref()
      if (fields) {
        this.retainFields(fields)
        return Promise.resolve(fields)
      }
    }
    const full = this.full.snapshot?.deref()
    if (full) return Promise.resolve(full)
    if (cache.pending) return cache.pending
    const request = this.request<PageSnapshot>({ type: mode === 'full' ? 'pages' : 'field-pages' })
      .then(({ pages, reusable }) => {
        if (reusable && cache.pending === request) {
          cache.snapshot = new WeakRef(pages)
          if (mode === 'fields') this.retainFields(pages)
        }
        return pages
      })
      .finally(() => {
        if (cache.pending === request) cache.pending = undefined
      })
    cache.pending = request
    return request
  }
  /** Vault-wide word completions ranked by an n-gram model; see ./ngram. */
  complete(context: string[], prefix: string, limit = 30): Promise<string[]> {
    return this.request<string[]>({ type: 'complete', context, prefix, limit })
  }
  /** Builds the word model now, so the first completion doesn't wait for it. */
  warmWordModel(): Promise<void> {
    return this.request<void>({ type: 'warm-words' })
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
  onTerminalError(cb: (error: MetadataClientError) => void): () => void {
    if (this.terminalError) {
      cb(this.terminalError)
      return () => undefined
    }
    this.terminalErrorCbs.add(cb)
    return () => this.terminalErrorCbs.delete(cb)
  }
  dispose(): void {
    this.failTerminal(new MetadataDisposedError())
  }

  private retainFields(pages: DvPage[]): void {
    this.recentFields = pages
    clearTimeout(this.releaseFields)
    this.releaseFields = setTimeout(() => {
      this.recentFields = undefined
    }, 10_000)
  }

  private invalidateReads(): void {
    this.searches.clear()
    clearTimeout(this.releaseFields)
    this.recentFields = undefined
    this.full.snapshot = this.fields.snapshot = undefined
    this.full.pending = this.fields.pending = undefined
  }

  private request<T>(msg: RequestMessage): Promise<T> {
    if (this.terminalError) return Promise.reject(this.terminalError)
    switch (msg.type) {
      case 'init':
      case 'pause':
      case 'resume':
      case 'purge-local-indexes':
      case 'update':
      case 'remove':
      case 'rename':
        this.invalidateReads()
    }

    const id = ++this.seq
    return new Promise<T>((resolve, reject) => {
      // The worker returns the result type declared by each public method.
      this.pending.set(id, { type: msg.type, resolve: (value) => resolve(value as T), reject })
      try {
        // Handle objects are cloneable but NOT transferable — post without a list.
        this.worker.postMessage({ ...msg, id })
      } catch (cause) {
        this.pending.delete(id)
        reject(
          new MetadataClientError(
            'post-message-failed',
            cause instanceof Error ? cause.message : String(cause),
            { cause },
          ),
        )
      }
    })
  }

  private onMessage(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null || !('type' in msg)) return

    if (msg.type === 'response' && 'id' in msg && typeof msg.id === 'number') {
      this.handleResponse(msg.id, msg)
      if ('shared' in msg && Array.isArray(msg.shared)) {
        for (const id of msg.shared) if (typeof id === 'number') this.handleResponse(id, msg)
      }
      return
    }

    if (msg.type === 'task-chunk') {
      this.handleTaskChunk(msg as TaskChunk)
      return
    }

    if (msg.type === 'progress' && 'progress' in msg) {
      this.handleProgress(msg)
      return
    }

    if (msg.type === 'changed') {
      this.invalidateReads()
      for (const cb of this.changeCbs) cb()
    }
  }

  private handleTaskChunk({ id, tasks, offset, done }: TaskChunk): void {
    const entry = this.pending.get(id)
    if (!entry) return
    if (
      entry.type !== 'tasks' ||
      !Array.isArray(tasks) ||
      offset !== (entry.tasks?.length ?? 0) ||
      typeof done !== 'boolean'
    ) {
      this.pending.delete(id)
      entry.reject(new MetadataClientError('protocol-error', 'Malformed metadata task chunk.'))
      return
    }
    // The first chunk is already a private clone; later ones extend it in place.
    if (entry.tasks) for (const task of tasks) entry.tasks.push(task)
    else entry.tasks = tasks
    if (!done) return
    this.pending.delete(id)
    entry.resolve(entry.tasks)
  }

  private handleResponse(id: number, msg: object): void {
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)

    if ('ok' in msg && msg.ok === true && 'result' in msg) {
      // A plain response supersedes chunks of a snapshot that was abandoned.
      // Queries sent while storage was reopening may have seen the
      // paused database's empty fallback, not an actual search result.
      if (entry.type === 'resume') this.searches.clear()
      entry.resolve(msg.result)
      return
    }

    if ('ok' in msg && msg.ok === false && 'error' in msg && isWorkerResponseError(msg.error)) {
      entry.reject(new MetadataClientError(msg.error.code, msg.error.message))
      return
    }

    entry.reject(new MetadataClientError('protocol-error', 'Malformed metadata worker response.'))
  }

  private handleProgress(msg: { progress: unknown }): void {
    // Trusted worker payload shaped as IndexProgress.
    const p = msg.progress as IndexProgress
    for (const cb of this.progressCbs) cb(p)
  }

  private failTerminal(error: MetadataClientError): void {
    if (this.terminalError) return
    this.terminalError = error
    this.invalidateReads()
    for (const cb of this.terminalErrorCbs) {
      try {
        cb(error)
      } catch {
        // A health observer cannot prevent terminal cleanup or pending rejection.
      }
    }
    this.terminalErrorCbs.clear()
    this.worker.onmessage = null
    this.worker.onerror = null
    this.worker.onmessageerror = null
    for (const entry of this.pending.values()) entry.reject(error)
    this.pending.clear()
    this.progressCbs.clear()
    this.changeCbs.clear()
    try {
      this.worker.terminate()
    } catch {
      // The client is terminal even if a nonstandard Worker implementation throws.
    }
  }
}

function isWorkerResponseError(value: unknown): value is WorkerResponseError {
  if (typeof value !== 'object' || value === null) return false
  if (!('code' in value) || !('message' in value)) return false
  return (
    (value.code === 'cancelled' || value.code === 'request-failed') &&
    typeof value.message === 'string'
  )
}

export * from './types'
