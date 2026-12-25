import { makeElement } from '@opal/dom'
import type { TaskItem } from '../tasks'
import { mountDashboard, openTaskEditor } from './dashboard'
import {
  localDay,
  readPlannerSettings,
  taskIsOpen,
  validateStatuses,
  withTaskStatuses,
  type PlannerHost,
  type PlannerMount,
  type PlannerSettings,
  type PlannerState,
} from './model'
import { mountTaskQuery } from './results'

export * from './model'

/** One per vault, even when several leaves show the same results. */
export class TaskPlanner {
  private enabled = false
  private destroyed = false
  private raw?: readonly TaskItem[]
  private queryRows?: readonly TaskItem[]
  private snapshot: PlannerState
  private readonly listeners = new Set<(state: PlannerState) => void>()
  private readonly mounts = new Set<() => void>()
  private readonly host: PlannerHost
  private readonly persist: PlannerHost['save']
  // Vault-wide alarms must outlive the popout that enabled them.
  private readonly clock = typeof window === 'undefined' ? self : window
  private readonly doc = this.clock.document
  private timer?: number
  private overlay?: HTMLElement
  private alarms: { time: number; key: string; task: TaskItem }[] = []
  private readonly delivered = new Set<string>()

  constructor(host: PlannerHost, settings?: unknown) {
    this.snapshot = { tasks: undefined, today: localDay(), settings: readPlannerSettings(settings) }
    this.persist = (value) => host.save(value)
    this.host = {
      ...host,
      edit: (task, patch) =>
        this.enabled
          ? host.edit(task, patch)
          : Promise.reject(new Error('Tasks & Calendar is off.')),
      save: (value) => {
        if (!this.enabled) return
        validateStatuses(value.statuses)
        const settings = readPlannerSettings(value)
        host.save(settings)
        this.snapshot = { ...this.snapshot, settings }
        this.setTasks(this.raw, this.snapshot.error)
      },
    }
  }

  get settings(): PlannerSettings {
    return this.snapshot.settings
  }

  /** Replace statuses and saved filters from a trusted action, keeping local global query. */
  replaceSettings({ statuses, filters }: Pick<PlannerSettings, 'statuses' | 'filters'>): void {
    if (this.destroyed) throw new Error('Tasks & Calendar is closed.')
    validateStatuses(statuses)
    const settings = readPlannerSettings({
      statuses,
      filters,
      globalQuery: this.settings.globalQuery,
    })
    this.persist(settings)
    this.snapshot = { ...this.snapshot, settings }
    if (this.enabled) this.setTasks(this.raw, this.snapshot.error)
    else this.publish()
  }
  get state(): PlannerState {
    return this.snapshot
  }

  setEnabled(enabled: boolean): void {
    if (this.destroyed || this.enabled === enabled) return
    this.enabled = enabled
    if (enabled) {
      this.doc?.addEventListener('visibilitychange', this.tick)
      this.setTasks(this.raw)
    } else {
      this.doc?.removeEventListener('visibilitychange', this.tick)
      this.clock.clearTimeout(this.timer)
      this.alarms = []
      this.overlay?.remove()
      this.overlay = undefined
      this.raw = undefined
      this.queryRows = undefined
      this.snapshot = { ...this.snapshot, tasks: undefined, error: 'Tasks & Calendar is off.' }
      this.publish()
    }
  }

  setTasks(tasks: readonly TaskItem[] | undefined, error?: string): void {
    if (this.destroyed) return
    this.raw = tasks
    if (!this.enabled) return
    const statuses = this.settings.statuses
    const classified = tasks && withTaskStatuses(tasks, statuses)
    this.queryRows =
      tasks && tasks.length !== classified?.length
        ? withTaskStatuses(tasks, statuses, true)
        : classified
    this.snapshot = { ...this.snapshot, today: localDay(), tasks: classified, error }
    this.alarms = []
    if (classified) {
      // Do not include line numbers: completing another task can insert a row above this one.
      const occurrences = new Map<string, number>()
      for (const task of classified) {
        if (!task.reminder || !taskIsOpen(task)) continue
        // Date normalizes nonexistent days such as February 29 in a common year.
        const alarm = new Date(task.reminder)
        const time = alarm.getTime()
        if (!Number.isFinite(time) || localDay(alarm) !== task.reminder.slice(0, 10)) continue
        const id = JSON.stringify([task.path, task.id ?? task.text, task.reminder])
        const occurrence = (occurrences.get(id) ?? 0) + 1
        occurrences.set(id, occurrence)
        const key = `${id}:${occurrence}`
        if (!this.delivered.has(key)) this.alarms.push({ time, key, task })
      }
      this.alarms.sort((a, b) => b.time - a.time)
    }
    this.tick()
    this.publish()
  }

  private readonly tick = (): void => {
    if (!this.enabled) return
    this.clock.clearTimeout(this.timer)
    const now = new Date()
    const today = localDay(now)
    if (today !== this.snapshot.today) {
      this.snapshot = { ...this.snapshot, today }
      this.publish()
    }
    const due: string[] = []
    while (this.alarms.length && this.alarms[this.alarms.length - 1].time <= now.getTime()) {
      const { task, key } = this.alarms.pop()!
      this.delivered.add(key)
      due.push(`${task.text} · ${task.path}`)
    }
    if (due.length) this.host.notify(`Reminder: ${due.join('\n')}`)
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    // Re-check the wall clock after sleep or clock changes, without re-scanning the vault.
    const next = Math.min(
      midnight.getTime(),
      this.alarms.at(-1)?.time ?? Infinity,
      now.getTime() + 60_000,
    )
    this.timer = Number(this.clock.setTimeout(this.tick, Math.max(1, next - now.getTime())))
  }

  private publish(): void {
    for (const listener of this.listeners) listener(this.snapshot)
  }

  subscribe(listener: (state: PlannerState) => void): () => void {
    if (this.destroyed) return () => {}
    this.listeners.add(listener)
    listener(this.snapshot)
    return () => this.listeners.delete(listener)
  }

  private attach(view: PlannerMount): () => void {
    const unsubscribe = this.subscribe((state) => view.update(state))
    const dispose = () => {
      if (!this.mounts.delete(dispose)) return
      unsubscribe()
      view.destroy()
    }
    this.mounts.add(dispose)
    return dispose
  }

  edit(root: HTMLElement, task: TaskItem): void {
    if (!this.enabled) return
    this.overlay?.remove()
    const overlay = makeElement(root.ownerDocument, 'div')
    overlay.className = 'opal-planner opal-task-overlay'
    this.overlay = overlay
    root.append(overlay)
    overlay.addEventListener(
      'close',
      () => {
        overlay.remove()
        if (this.overlay === overlay) this.overlay = undefined
      },
      { capture: true, once: true },
    )
    openTaskEditor(overlay, task, this.state, this.host)
  }

  mount(root: HTMLElement): () => void {
    return this.attach(mountDashboard(root, this.host))
  }

  query(
    root: HTMLElement,
    source: string,
    path: string,
    isStatic = false,
    properties?: Record<string, unknown>,
  ): () => void {
    const query = mountTaskQuery(root, source, path, this.host, isStatic, properties)
    const update = (state: PlannerState) =>
      query.update(this.queryRows === state.tasks ? state : { ...state, tasks: this.queryRows })
    if (isStatic) {
      update(this.snapshot)
      return () => query.destroy()
    }
    return this.attach({ update, destroy: () => query.destroy() })
  }

  destroy(): void {
    for (const dispose of this.mounts) dispose()
    this.listeners.clear()
    this.setEnabled(false)
    this.delivered.clear()
    this.destroyed = true
  }
}
