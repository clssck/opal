import type { DvTaskResult } from '@opal/core/dataview'
import { openFileAtLine, toggleDataviewTask } from '../store'

const bound = new WeakSet<HTMLInputElement>()

export function isDataviewTaskControl(box: HTMLInputElement): boolean {
  return bound.has(box)
}

// The renderer starts every checkbox disabled. Only this render's randomly
// marked results get a handler; note HTML cannot name a source file or line.
export class DataviewTaskControls {
  private tasks?: Map<string, DvTaskResult['task']>

  constructor(private readonly readOnly: boolean) {}

  readonly mark = (task: DvTaskResult['task']): string => {
    const marker = crypto.randomUUID()
    const tasks = (this.tasks ??= new Map())
    tasks.set(marker, task)
    return marker
  }

  mount(root: HTMLElement, isCurrent: () => boolean, groupId: string): void {
    if (!this.tasks) return
    for (const box of root.querySelectorAll<HTMLInputElement>('input[data-dv-task]')) {
      const marker = box.dataset.dvTask
      const task = marker === undefined ? undefined : this.tasks.get(marker)
      if (!task) continue
      delete box.dataset.dvTask
      // Only a checkbox edits. Task text and the source link jump to the
      // original line, including in read-only views. Keep inline links intact.
      const row = box.parentElement!
      row.addEventListener('click', (event) => {
        const target = event.target
        if (!(target instanceof Element) || target.closest('.dv-task') !== row) return
        if (
          !target.closest('.dv-task-source') &&
          (!target.closest('.task-text') || target.closest('a'))
        )
          return
        event.preventDefault()
        event.stopPropagation()
        void openFileAtLine(task.path, task.line, groupId)
      })
      if (this.readOnly) continue
      const writable = () => box.isConnected && root.contains(box) && isCurrent()
      let snapshot = task
      box.disabled = !isCurrent()
      bound.add(box)
      const change = async () => {
        if (box.disabled || !writable()) {
          box.checked = snapshot.checked
          return
        }
        const next = box.checked
        box.checked = snapshot.checked
        box.disabled = true
        // A configured Tasks edit can advance dates, insert a recurrence or remove
        // the row, so only a marker-only write may be shown before the index publishes.
        if ((await toggleDataviewTask(snapshot, next, writable)) === 'marker') {
          // A second click can arrive before the next metadata publication.
          const status = next ? 'done' : 'todo'
          snapshot = { ...snapshot, checked: next, marker: next ? 'x' : ' ', status }
          box.dataset.taskStatus = status
          if (box.parentElement) box.parentElement.dataset.taskStatus = status
        }
        box.checked = snapshot.checked
        box.disabled = !writable()
      }
      box.addEventListener('change', () => void change())
    }
  }
}
