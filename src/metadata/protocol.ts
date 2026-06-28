// Message contract between the metadata client (main thread) and worker.

export type WorkerRequest =
  | { type: 'init'; id: number; root: FileSystemDirectoryHandle; vaultId: string }
  | { type: 'pause'; id: number }
  | { type: 'resume'; id: number }
  | { type: 'update'; id: number; path: string; content: string }
  | { type: 'remove'; id: number; path: string }
  | { type: 'rename'; id: number; from: string; to: string }
  | { type: 'search'; id: number; query: string; limit: number }
  | { type: 'backlinks'; id: number; path: string }
  | { type: 'tags'; id: number }
  | { type: 'graph'; id: number }
  | { type: 'tasks'; id: number }
  | { type: 'pages'; id: number }
  | { type: 'purge-local-indexes'; id: number }

// Omit must distribute across the union, or per-variant fields collapse away.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
export type RequestMessage = DistributiveOmit<WorkerRequest, 'id'>
