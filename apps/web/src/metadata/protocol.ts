import type { DvPage } from '@opal/core/dataview'
import type { TaskItem } from '@opal/core/tasks'
import type { FileStat } from '../types'
import type { GraphMode } from './types'

export interface PageSnapshot {
  pages: DvPage[]
  reusable: boolean
}

// Message contract between the metadata client (main thread) and worker.
export type WorkerRequest =
  | { type: 'init'; id: number; root: FileSystemDirectoryHandle | 'demo'; vaultId: string }
  | { type: 'pause'; id: number }
  | { type: 'resume'; id: number }
  | { type: 'update'; id: number; path: string; content: string; stat?: FileStat }
  | { type: 'remove'; id: number; path: string }
  | { type: 'rename'; id: number; from: string; to: string }
  | { type: 'search'; id: number; query: string; limit: number }
  | { type: 'backlinks'; id: number; path: string }
  | { type: 'tags'; id: number }
  | { type: 'graph'; id: number; mode: GraphMode }
  | { type: 'tasks'; id: number }
  | { type: 'pages'; id: number }
  | { type: 'field-pages'; id: number }
  | { type: 'complete'; id: number; context: string[]; prefix: string; limit: number }
  | { type: 'warm-words'; id: number }
  | { type: 'purge-local-indexes'; id: number }

// Omit must distribute across the union, or per-variant fields collapse away.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type RequestMessage = DistributiveOmit<WorkerRequest, 'id'>

export type WorkerResponseErrorCode = 'cancelled' | 'request-failed'

export interface WorkerResponseError {
  code: WorkerResponseErrorCode
  message: string
}

// Large planner snapshots finish on the last chunk. A regular response
// supersedes any chunks already in flight (e.g. the vault closed).
export interface TaskChunk {
  type: 'task-chunk'
  id: number
  offset: number
  tasks: TaskItem[]
  done: boolean
}

export type WorkerResponse =
  | TaskChunk
  // `shared` lists further requests answered by the same result, sent once.
  | { type: 'response'; id: number; ok: true; result: unknown; shared?: number[] }
  | { type: 'response'; id: number; ok: false; error: WorkerResponseError }

export function cancelledInitError(
  token: number,
  currentToken: number,
): WorkerResponseError | null {
  if (token === currentToken) return null
  return {
    code: 'cancelled',
    message: 'Metadata initialization was cancelled before completion.',
  }
}
