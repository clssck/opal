import { del as idbDel, get as idbGet, set as idbSet } from 'idb-keyval'
import {
  parseVaultSession,
  recoverSessionDrafts,
  type VaultSessionEnvelope,
  VaultSessionValidationError,
} from './types'

const VAULT_SESSION_KEY_PREFIX = 'opal:vault-session:'

export interface VaultSessionStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: unknown): Promise<void>
  del(key: string): Promise<void>
}

interface CommandWaiter<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

interface WriteCommand {
  kind: 'write'
  value: VaultSessionEnvelope
  waiters: CommandWaiter<void>[]
}

interface ClearCommand {
  kind: 'clear'
  waiters: CommandWaiter<void>[]
}

interface ReadCommand {
  kind: 'read'
  waiter: CommandWaiter<unknown>
}

type PersistenceCommand = WriteCommand | ClearCommand | ReadCommand

interface VaultLane {
  running: boolean
  commands: PersistenceCommand[]
}

const IDB_STORAGE: VaultSessionStorage = {
  get: (key) => idbGet(key),
  set: (key, value) => idbSet(key, value),
  del: (key) => idbDel(key),
}

export class VaultSessionPersistence {
  readonly #storage: VaultSessionStorage
  readonly #lanes = new Map<string, VaultLane>()

  constructor(storage: VaultSessionStorage = IDB_STORAGE) {
    this.#storage = storage
  }

  async load(vaultId: string): Promise<VaultSessionEnvelope | null> {
    const stored = await this.#enqueueRead(vaultId)
    if (stored === undefined || stored === null) return null
    try {
      return parseVaultSession(stored, vaultId)
    } catch (error) {
      if (!(error instanceof VaultSessionValidationError)) throw error
      const recovered = recoverSessionDrafts(stored, vaultId)
      if (!recovered) throw error
      return recovered
    }
  }

  save(vaultId: string, envelope: VaultSessionEnvelope): Promise<void> {
    const validated = parseVaultSession(envelope, vaultId)
    const waiter = Promise.withResolvers<void>()
    const lane = this.#lane(vaultId)
    const last = lane.commands.at(-1)
    if (last?.kind === 'write') {
      last.value = structuredClone(validated)
      last.waiters.push(waiter)
    } else {
      lane.commands.push({ kind: 'write', value: structuredClone(validated), waiters: [waiter] })
    }
    this.#schedule(vaultId, lane)
    return waiter.promise
  }

  clear(vaultId: string): Promise<void> {
    const waiter = Promise.withResolvers<void>()
    const lane = this.#lane(vaultId)
    const last = lane.commands.at(-1)
    if (last?.kind === 'clear') last.waiters.push(waiter)
    else lane.commands.push({ kind: 'clear', waiters: [waiter] })
    this.#schedule(vaultId, lane)
    return waiter.promise
  }

  #enqueueRead(vaultId: string): Promise<unknown> {
    const waiter = Promise.withResolvers<unknown>()
    const lane = this.#lane(vaultId)
    lane.commands.push({ kind: 'read', waiter })
    this.#schedule(vaultId, lane)
    return waiter.promise
  }

  #lane(vaultId: string): VaultLane {
    let lane = this.#lanes.get(vaultId)
    if (!lane) {
      lane = { running: false, commands: [] }
      this.#lanes.set(vaultId, lane)
    }
    return lane
  }

  #schedule(vaultId: string, lane: VaultLane): void {
    if (lane.running) return
    lane.running = true
    queueMicrotask(() => void this.#drain(vaultId, lane))
  }

  async #drain(vaultId: string, lane: VaultLane): Promise<void> {
    try {
      const key = vaultSessionKey(vaultId)
      while (lane.commands.length > 0) {
        const command = lane.commands.shift()
        if (!command) break
        if (command.kind === 'read') {
          try {
            command.waiter.resolve(await this.#storage.get(key))
          } catch (error) {
            command.waiter.reject(error)
          }
          continue
        }

        try {
          if (command.kind === 'write') await this.#storage.set(key, command.value)
          else await this.#storage.del(key)
          for (const waiter of command.waiters) waiter.resolve()
        } catch (error) {
          for (const waiter of command.waiters) waiter.reject(error)
        }
      }
    } finally {
      lane.running = false
      if (lane.commands.length > 0) this.#schedule(vaultId, lane)
      else this.#lanes.delete(vaultId)
    }
  }
}

export function vaultSessionKey(vaultId: string): string {
  return `${VAULT_SESSION_KEY_PREFIX}${JSON.stringify(vaultId)}`
}

const defaultPersistence = new VaultSessionPersistence()

export function loadVaultSession(vaultId: string): Promise<VaultSessionEnvelope | null> {
  return defaultPersistence.load(vaultId)
}

export function saveVaultSession(vaultId: string, envelope: VaultSessionEnvelope): Promise<void> {
  return defaultPersistence.save(vaultId, envelope)
}

export function clearVaultSession(vaultId: string): Promise<void> {
  return defaultPersistence.clear(vaultId)
}
