export interface OpenRequestGate {
  begin(path?: string): number
  invalidate(): void
  invalidatePath(path: string): void
  isCurrent(request: number): boolean
  pendingPath(): string | null
}

export function createOpenRequestGate(): OpenRequestGate {
  let seq = 0
  let path: string | null = null

  return {
    begin(nextPath?: string): number {
      seq += 1
      path = nextPath ?? null
      return seq
    },
    invalidate(): void {
      seq += 1
      path = null
    },
    invalidatePath(target: string): void {
      if (path !== target) return
      seq += 1
      path = null
    },
    isCurrent(request: number): boolean {
      return request === seq
    },
    pendingPath(): string | null {
      return path
    },
  }
}
