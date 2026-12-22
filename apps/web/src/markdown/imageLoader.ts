import type { VaultAdapter } from '../vault/adapter'
import { extensionOf, IMAGE_MIME_TYPES } from './util'

export const MAX_EMBEDDED_IMAGE_TARGETS = 64
export const MAX_EMBEDDED_IMAGE_BYTES = 16 * 1024 * 1024
export const MAX_EMBEDDED_IMAGE_TOTAL_BYTES = 32 * 1024 * 1024
export const MAX_CONCURRENT_EMBEDDED_IMAGE_READS = 2

interface PendingImage {
  path: string
  resolve: (blob: Blob | null) => void
}

// One loader is owned by one render. It deduplicates canonical paths and keeps
// both retained image bytes and in-flight capacity inside the aggregate budget.
export class EmbeddedImageLoader {
  private readonly loads = new Map<string, Promise<Blob | null>>()
  private readonly queue: PendingImage[] = []
  private active = 0
  private budgetedBytes = 0

  constructor(
    private readonly adapter: Pick<VaultAdapter, 'readBinary' | 'stat'>,
    private readonly signal?: AbortSignal,
  ) {}

  load(path: string): Promise<Blob | null> {
    const existing = this.loads.get(path)
    if (existing) return existing
    if (this.signal?.aborted || this.loads.size >= MAX_EMBEDDED_IMAGE_TARGETS) {
      return Promise.resolve(null)
    }
    const pending = Promise.withResolvers<Blob | null>()
    this.loads.set(path, pending.promise)
    this.queue.push({ path, resolve: pending.resolve })
    this.pump()
    return pending.promise
  }

  private pump(): void {
    while (this.active < MAX_CONCURRENT_EMBEDDED_IMAGE_READS) {
      const pending = this.queue.shift()
      if (!pending) return
      this.active += 1
      void this.read(pending.path)
        .then(pending.resolve, () => pending.resolve(null))
        .finally(() => {
          this.active -= 1
          this.pump()
        })
    }
  }

  private async read(path: string): Promise<Blob | null> {
    if (this.signal?.aborted) return null
    const stat = await this.adapter.stat(path)
    if (
      this.signal?.aborted ||
      !stat ||
      !Number.isSafeInteger(stat.size) ||
      stat.size < 0 ||
      stat.size > MAX_EMBEDDED_IMAGE_BYTES
    ) {
      return null
    }

    // Reserve the complete allowance, rather than the earlier stat size, so a
    // changed file cannot make concurrent reads exceed the aggregate budget.
    const allowance = Math.min(
      MAX_EMBEDDED_IMAGE_BYTES,
      MAX_EMBEDDED_IMAGE_TOTAL_BYTES - this.budgetedBytes,
    )
    if (stat.size > allowance) return null
    this.budgetedBytes += allowance
    let reservation = allowance
    try {
      const { data, stat: readStat } = await this.adapter.readBinary(path, {
        maxBytes: allowance,
        signal: this.signal,
      })
      if (
        this.signal?.aborted ||
        readStat.size !== data.byteLength ||
        data.byteLength > allowance
      ) {
        return null
      }
      const blob = new Blob([data], { type: IMAGE_MIME_TYPES[extensionOf(path)] ?? '' })
      this.budgetedBytes -= allowance - data.byteLength
      reservation = 0
      return blob
    } finally {
      if (reservation > 0) this.budgetedBytes -= reservation
    }
  }
}
