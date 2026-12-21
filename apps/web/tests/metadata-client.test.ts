import { describe, expect, it } from 'vitest'
import { MetadataClient, type MetadataClientError, MetadataDisposedError } from '../src/metadata'
import { cancelledInitError } from '../src/metadata/protocol'
import { DEMO_VAULT_ID } from '../src/vault/demo'

class FakeWorker {
  readonly posts: unknown[] = []
  terminateCount = 0
  postFailure: unknown = null
  onmessage: Worker['onmessage'] = null
  onerror: Worker['onerror'] = null
  onmessageerror: Worker['onmessageerror'] = null

  postMessage(message: unknown): void {
    if (this.postFailure !== null) throw this.postFailure
    this.posts.push(message)
  }

  terminate(): void {
    this.terminateCount++
  }

  emit(message: unknown): void {
    this.onmessage?.call(this as unknown as Worker, { data: message } as MessageEvent)
  }

  crash(message: string): void {
    this.onerror?.call(
      this as unknown as Worker,
      {
        message,
        error: new Error(message),
      } as ErrorEvent,
    )
  }

  emitMessageError(): void {
    this.onmessageerror?.call(this as unknown as Worker, {} as MessageEvent)
  }
}

function setup(): { client: MetadataClient; worker: FakeWorker } {
  const worker = new FakeWorker()
  return { client: new MetadataClient(worker as unknown as Worker), worker }
}

function requestId(worker: FakeWorker, index = worker.posts.length - 1): number {
  const request = worker.posts[index] as { id: number }
  return request.id
}

describe('MetadataClient lifecycle', () => {
  it('initializes the demo without cloning its handle but keeps the selected local root', async () => {
    const { client, worker } = setup()
    const root = { getDirectoryHandle() {} } as unknown as FileSystemDirectoryHandle
    const demo = client.init(root, DEMO_VAULT_ID)
    expect(structuredClone(worker.posts[0])).toMatchObject({ root: 'demo' })
    worker.emit({ type: 'response', id: requestId(worker), ok: true, result: { count: 2 } })
    await expect(demo).resolves.toEqual({ count: 2 })
    const local = client.init(root, 'fsa:demo')
    expect(worker.posts[1]).toMatchObject({ root })
    worker.emit({ type: 'response', id: requestId(worker), ok: true, result: { count: 3 } })
    await expect(local).resolves.toEqual({ count: 3 })
    client.dispose()
  })

  it('shares searches only within a revision and keeps caller-owned hit ranges isolated', async () => {
    const { client, worker } = setup()
    const first = client.search('project', 1)
    const concurrent = client.search('project', 1)
    const larger = client.search('project', 2)
    expect(worker.posts).toHaveLength(2)
    const hit = { path: 'old.md', ranges: [[0, 7]] }
    worker.emit({ type: 'response', id: 1, ok: true, result: [hit] })
    worker.emit({ type: 'response', id: 2, ok: true, result: [hit, { path: 'second.md' }] })
    ;(await first)[0].ranges[0][0] = 4
    expect((await concurrent)[0].ranges).toEqual([[0, 7]])
    expect(await client.search('project', 1)).toEqual([hit])
    expect(await larger).toHaveLength(2)
    expect(worker.posts).toHaveLength(2)
    const write = client.remove('old.md')
    const after = client.search('project', 1)
    worker.emit({ type: 'response', id: 3, ok: true, result: null })
    worker.emit({ type: 'response', id: 4, ok: true, result: [] })
    await write
    expect(await after).toEqual([])
    worker.emit({ type: 'changed' })
    const updated = client.search('project', 1)
    worker.emit({ type: 'response', id: 5, ok: true, result: [{ path: 'new.md' }] })
    expect(await updated).toEqual([{ path: 'new.md' }])
    client.dispose()
    await expect(client.search('project', 1)).rejects.toBeInstanceOf(MetadataDisposedError)
  })

  it('retries failed searches without overwriting newer results after invalidation', async () => {
    const { client, worker } = setup()
    const stale = client.search('a')
    worker.emit({ type: 'changed' })
    const active = client.search('a')
    const fail = (id: number) =>
      worker.emit({
        type: 'response',
        id,
        ok: false,
        error: { code: 'request-failed', message: 'failed' },
      })
    fail(1)
    await expect(stale).rejects.toThrow('failed')
    const shared = client.search('a')
    expect(worker.posts).toHaveLength(2)
    fail(2)
    await expect(active).rejects.toThrow('failed')
    await expect(shared).rejects.toThrow('failed')
    const retry = client.search('a')
    worker.emit({ type: 'response', id: 3, ok: true, result: [{ path: 'A.md' }] })
    expect(await retry).toEqual([{ path: 'A.md' }])
    client.dispose()
  })

  it('does not cache an empty search from a paused vault across resume completion', async () => {
    const { client, worker } = setup()
    const paused = client.pause()
    worker.emit({ type: 'response', id: 1, ok: true, result: null })
    await paused
    const ready = client.resume()
    const early = client.search('project')
    worker.emit({ type: 'response', id: 3, ok: true, result: [] })
    expect(await early).toEqual([])
    worker.emit({ type: 'response', id: 2, ok: true, result: null })
    await ready
    const fresh = client.search('project')
    worker.emit({ type: 'response', id: 4, ok: true, result: [{ path: 'Project.md' }] })
    expect(await fresh).toEqual([{ path: 'Project.md' }])
    client.dispose()
  })

  it('resolves successful responses through the existing query API', async () => {
    const { client, worker } = setup()
    const result = client.search('opal', 12)

    expect(worker.posts).toEqual([{ type: 'search', query: 'opal', limit: 12, id: 1 }])
    worker.emit({
      type: 'response',
      id: requestId(worker),
      ok: true,
      result: [{ path: 'opal.md', title: 'Opal' }],
    })

    await expect(result).resolves.toEqual([{ path: 'opal.md', title: 'Opal' }])
  })

  it('rechecks CSV sources and never serves a cached revision across a write or disposal', async () => {
    const { client, worker } = setup()
    const first = client.pages()
    worker.emit({ type: 'response', id: 1, ok: true, result: { pages: [], reusable: false } })
    await first
    const second = client.pages()
    worker.emit({
      type: 'response',
      id: 2,
      ok: true,
      result: { pages: [{ path: 'old.md' }], reusable: true },
    })
    expect(await second).toEqual([{ path: 'old.md' }])
    const moved = client.rename('old.md', 'new.md')
    const next = client.pages()
    worker.emit({ type: 'response', id: 3, ok: true, result: null })
    await moved
    worker.emit({
      type: 'response',
      id: 4,
      ok: true,
      result: { pages: [{ path: 'new.md' }], reusable: true },
    })
    expect(await next).toEqual([{ path: 'new.md' }])
    client.dispose()
    await expect(client.pages()).rejects.toBeInstanceOf(MetadataDisposedError)
  })

  it('shares field-only reads without letting projections poison full snapshots', async () => {
    const { client, worker } = setup()
    const projection = client.pages('fields')
    expect(client.pages('fields')).toBe(projection)
    const full = client.pages()
    expect(full).not.toBe(projection)
    worker.emit({
      type: 'response',
      id: 1,
      ok: true,
      result: { pages: [{ tasks: [] }], reusable: true },
    })
    expect(await client.pages('fields')).toBe(await projection)
    expect(client.pages()).toBe(full)
    worker.emit({ type: 'changed' })
    const fresh = client.pages('fields')
    worker.emit({
      type: 'response',
      id: 2,
      ok: true,
      result: { pages: [{ tasks: [{}] }], reusable: true },
    })
    expect(client.pages('fields')).toBe(fresh)
    worker.emit({ type: 'response', id: 3, ok: true, result: { pages: [], reusable: true } })
    expect(await fresh).toEqual([])
    expect(await full).toEqual([{ tasks: [{}] }])
    client.dispose()
    await expect(client.pages('fields')).rejects.toBeInstanceOf(MetadataDisposedError)
  })

  it('resolves every request a single response is shared with', async () => {
    const { client, worker } = setup()
    const first = client.pages()
    worker.emit({ type: 'changed' })
    const second = client.pages()
    worker.emit({
      type: 'response',
      id: 1,
      ok: true,
      result: { pages: [{ path: 'a.md' }], reusable: true },
      shared: [2],
    })
    await expect(first).resolves.toEqual([{ path: 'a.md' }])
    await expect(second).resolves.toEqual([{ path: 'a.md' }])
  })

  it('shares in-flight Dataview pages without letting an old snapshot replace a new one', async () => {
    const { client, worker } = setup()
    const old = client.pages()
    expect(client.pages()).toBe(old)

    const updates: Promise<unknown>[] = []
    const unsubscribe = client.onChange(() => updates.push(client.pages()))
    worker.emit({ type: 'changed' })
    const fresh = client.pages()
    expect(updates).toEqual([fresh])
    expect(worker.posts).toEqual([
      { type: 'pages', id: 1 },
      { type: 'pages', id: 2 },
    ])

    worker.emit({ type: 'response', id: 1, ok: true, result: { pages: [], reusable: true } })
    await old
    expect(client.pages()).toBe(fresh)

    const rejection = expect(fresh).rejects.toMatchObject({ code: 'request-failed' })
    worker.emit({
      type: 'response',
      id: 2,
      ok: false,
      error: { code: 'request-failed', message: 'index unavailable' },
    })
    await rejection
    const retry = client.pages()
    expect(worker.posts[2]).toEqual({ type: 'pages', id: 3 })
    worker.emit({ type: 'response', id: 3, ok: true, result: { pages: [], reusable: true } })
    await expect(retry).resolves.toEqual([])
    expect(await client.pages()).toBe(await retry)
    unsubscribe()
    client.dispose()
  })

  it('transports sampled and full graph modes explicitly', async () => {
    const { client, worker } = setup()
    const sampled = client.graph()
    const full = client.graph('full')

    expect(worker.posts).toEqual([
      { type: 'graph', mode: 'sampled', id: 1 },
      { type: 'graph', mode: 'full', id: 2 },
    ])

    worker.emit({ type: 'response', id: requestId(worker, 0), ok: true, result: 'sampled' })
    worker.emit({ type: 'response', id: requestId(worker, 1), ok: true, result: 'full' })
    await expect(sampled).resolves.toBe('sampled')
    await expect(full).resolves.toBe('full')
  })

  it('rejects a structured remote failure with its typed code and message', async () => {
    const { client, worker } = setup()
    const result = client.tags()

    worker.emit({
      type: 'response',
      id: requestId(worker),
      ok: false,
      error: { code: 'request-failed', message: 'database unavailable' },
    })

    await expect(result).rejects.toMatchObject({
      name: 'MetadataClientError',
      code: 'request-failed',
      message: 'database unavailable',
    } satisfies Partial<MetadataClientError>)
  })

  it('disposal rejects every pending request and all future calls without posting', async () => {
    const { client, worker } = setup()
    const first = client.tags()
    const second = client.backlinks('note.md')
    const firstRejection = expect(first).rejects.toBeInstanceOf(MetadataDisposedError)
    const secondRejection = expect(second).rejects.toMatchObject({ code: 'disposed' })

    client.dispose()

    await firstRejection
    await secondRejection
    await expect(client.tasks()).rejects.toBeInstanceOf(MetadataDisposedError)
    expect(worker.posts).toHaveLength(2)
    expect(worker.terminateCount).toBe(1)

    client.dispose()
    expect(worker.terminateCount).toBe(1)
  })

  it('notifies terminal observers exactly once without letting them block cleanup', async () => {
    const { client, worker } = setup()
    const observed: string[] = []
    client.onTerminalError((error) => observed.push(error.code))
    client.onTerminalError(() => {
      throw new Error('observer failure')
    })
    const pending = client.graph('full')
    const rejection = expect(pending).rejects.toMatchObject({ code: 'worker-crashed' })

    worker.crash('terminal')
    worker.crash('late duplicate')

    await rejection
    expect(observed).toEqual(['worker-crashed'])
    expect(worker.terminateCount).toBe(1)

    const late: string[] = []
    client.onTerminalError((error) => late.push(error.code))
    expect(late).toEqual(['worker-crashed'])
  })

  it('a worker crash rejects all pending and makes the client terminal', async () => {
    const { client, worker } = setup()
    const first = client.graph()
    const second = client.pages()
    const firstRejection = expect(first).rejects.toMatchObject({
      code: 'worker-crashed',
      message: 'worker exploded',
    })
    const secondRejection = expect(second).rejects.toMatchObject({ code: 'worker-crashed' })

    worker.crash('worker exploded')

    await firstRejection
    await secondRejection
    await expect(client.pause()).rejects.toMatchObject({ code: 'worker-crashed' })
    expect(worker.posts).toHaveLength(2)
    expect(worker.terminateCount).toBe(1)
  })

  it('a worker message error rejects all pending and makes the client terminal', async () => {
    const { client, worker } = setup()
    const first = client.tags()
    const second = client.tasks()
    const firstRejection = expect(first).rejects.toMatchObject({ code: 'worker-message-error' })
    const secondRejection = expect(second).rejects.toMatchObject({ code: 'worker-message-error' })

    worker.emitMessageError()

    await firstRejection
    await secondRejection
    await expect(client.resume()).rejects.toMatchObject({ code: 'worker-message-error' })
    expect(worker.posts).toHaveLength(2)
    expect(worker.terminateCount).toBe(1)
  })

  it('rejects a synchronous postMessage failure without leaking or terminalizing the client', async () => {
    const { client, worker } = setup()
    worker.postFailure = new DOMException('could not clone root', 'DataCloneError')

    await expect(client.pause()).rejects.toMatchObject({
      code: 'post-message-failed',
      message: 'could not clone root',
    })
    expect(worker.posts).toHaveLength(0)

    worker.postFailure = null
    const next = client.resume()
    worker.emit({ type: 'response', id: requestId(worker), ok: true, result: null })
    await expect(next).resolves.toBeNull()
    expect(worker.terminateCount).toBe(0)
  })

  it('rejects a malformed matching response and safely ignores malformed and late messages', async () => {
    const { client, worker } = setup()
    const malformed = client.tags()
    const malformedId = requestId(worker)

    worker.emit({ type: 'response', id: malformedId, ok: false, error: 'legacy string error' })
    await expect(malformed).rejects.toMatchObject({ code: 'protocol-error' })

    worker.emit({ type: 'response', id: malformedId, ok: true, result: ['late'] })
    worker.emit({ type: 'response', id: 'not-a-number', ok: true, result: ['malformed'] })
    worker.emit(null)

    const next = client.tags()
    const nextId = requestId(worker)
    worker.emit({ type: 'response', id: nextId, ok: true, result: [{ tag: '#safe', count: 1 }] })
    await expect(next).resolves.toEqual([{ tag: '#safe', count: 1 }])
  })
})

describe('MetadataClient chunked task delivery', () => {
  const chunk = (id: number, offset: number, paths: string[], done: boolean) => ({
    type: 'task-chunk',
    id,
    offset,
    tasks: paths.map((path) => ({ path })),
    done,
  })

  it('publishes one ordered array only after the last chunk, beside unrelated replies', async () => {
    const { client, worker } = setup()
    const tasks = client.tasks()
    const tasksId = requestId(worker)
    let settled = false
    void tasks.then(() => {
      settled = true
    })

    worker.emit(chunk(tasksId, 0, ['a', 'b'], false))
    const search = client.search('x')
    worker.emit({ type: 'response', id: requestId(worker), ok: true, result: [] })
    await expect(search).resolves.toEqual([])
    worker.emit(chunk(tasksId, 2, ['c'], false))
    await Promise.resolve()
    expect(settled).toBe(false)

    worker.emit(chunk(tasksId, 3, ['d'], true))
    await expect(tasks).resolves.toEqual([
      { path: 'a' },
      { path: 'b' },
      { path: 'c' },
      { path: 'd' },
    ])
  })

  it('keeps small results on the plain response path', async () => {
    const { client, worker } = setup()
    const tasks = client.tasks()
    worker.emit({ type: 'response', id: requestId(worker), ok: true, result: [{ path: 'a' }] })
    await expect(tasks).resolves.toEqual([{ path: 'a' }])
  })

  it('never exposes chunks of a snapshot the worker abandoned or failed', async () => {
    const { client, worker } = setup()
    const abandoned = client.tasks()
    const abandonedId = requestId(worker)
    worker.emit(chunk(abandonedId, 0, ['old'], false))
    worker.emit({ type: 'response', id: abandonedId, ok: true, result: [] })
    await expect(abandoned).resolves.toEqual([])

    const failed = client.tasks()
    const failedId = requestId(worker)
    worker.emit(chunk(failedId, 0, ['old'], false))
    worker.emit({
      type: 'response',
      id: failedId,
      ok: false,
      error: { code: 'request-failed', message: 'boom' },
    })
    await expect(failed).rejects.toMatchObject({ code: 'request-failed' })

    // Late chunks of settled requests are ignored; the next request is independent.
    worker.emit(chunk(failedId, 1, ['late'], true))
    const next = client.tasks()
    worker.emit(chunk(requestId(worker), 0, ['new'], true))
    await expect(next).resolves.toEqual([{ path: 'new' }])
  })

  it('rejects out-of-order or misdirected chunks instead of joining a gap', async () => {
    const { client, worker } = setup()
    const gap = client.tasks()
    worker.emit(chunk(requestId(worker), 1, ['x'], true))
    await expect(gap).rejects.toMatchObject({ code: 'protocol-error' })

    const wrong = client.tags()
    worker.emit(chunk(requestId(worker), 0, ['x'], true))
    await expect(wrong).rejects.toMatchObject({ code: 'protocol-error' })
  })

  it('drops a partial snapshot when the client terminates mid-delivery', async () => {
    const { client, worker } = setup()
    const tasks = client.tasks()
    const rejection = expect(tasks).rejects.toBeInstanceOf(MetadataDisposedError)
    worker.emit(chunk(requestId(worker), 0, ['a'], false))
    client.dispose()
    await rejection
  })
})

describe('cancelledInitError', () => {
  it('returns a structured cancellation only for a superseded init token', () => {
    expect(cancelledInitError(7, 7)).toBeNull()
    expect(cancelledInitError(7, 8)).toEqual({
      code: 'cancelled',
      message: 'Metadata initialization was cancelled before completion.',
    })
  })
})
