import type { TaskPlanner } from '@opal/core/planner'
import {
  focusGroups,
  relativeDue,
  taskBreadcrumb,
  type FocusGroups,
  type TaskItem,
} from '@opal/core/tasks'

const filters = [
  ['today', 'Today'],
  ['upcoming', 'Upcoming'],
  ['overdue', 'Overdue'],
  ['unplanned', 'Unplanned'],
] as const

interface FocusActions {
  dashboard: () => void
  source(task: TaskItem): void
  complete(task: TaskItem): void
}

export function mountFocus(root: HTMLElement, planner: TaskPlanner, actions: FocusActions) {
  const panel = root.createDiv('opal-focus')
  const date = panel.createEl('time')
  const picker = panel.createDiv({
    cls: 'opal-focus-filters',
    attr: { role: 'group', 'aria-label': 'Filter tasks' },
  })
  let selected: keyof FocusGroups = 'today'
  let groups: FocusGroups
  const controls = filters.map(([key, label]) => {
    const button = picker.createEl('button', { type: 'button', text: label })
    const count = button.createEl('strong')
    button.onclick = () => {
      if (key === selected) return
      selected = key
      render()
    }
    return { key, button, count }
  })
  const status = panel.createEl('p', { attr: { role: 'status' } })
  const list = panel.createDiv('opal-focus-list')
  const open = panel.createEl('button', { type: 'button', text: 'Open Tasks & Calendar' })
  open.onclick = actions.dashboard

  function render() {
    const { error, tasks, today } = planner.state
    const rows = groups[selected]
    for (const { key, button, count } of controls) {
      button.setAttribute('aria-pressed', String(key === selected))
      count.setText(tasks && !error ? String(groups[key].length) : '–')
    }
    status.setText(
      error ?? (!tasks ? 'Loading tasks…' : rows.length ? '' : 'No tasks in this group.'),
    )
    status.hidden = !status.textContent
    const active = root.ownerDocument.activeElement
    const position =
      active && list.contains(active)
        ? Array.from(list.children).indexOf(active.parentElement!)
        : -1
    list.empty()
    if (!error)
      for (const task of rows) {
        const row = list.createDiv('opal-focus-task')
        const title = task.text || 'Untitled task'
        const checkbox = row.createEl('input', {
          type: 'checkbox',
          attr: { 'aria-label': `Complete: ${title}` },
        })
        checkbox.onclick = (event) => {
          event.preventDefault()
          actions.complete(task)
        }
        const source = row.createEl('button', {
          type: 'button',
          attr: { title: `Open ${task.path}` },
        })
        source.onclick = () => actions.source(task)
        source.createSpan({ text: title })
        const meta = [taskBreadcrumb(task.path)]
        if (task.priority !== 'none') meta.push(`${task.priority} priority`)
        source.createEl('small', { text: meta.join(' · ') })
        for (const [label, day] of [
          ['Due', task.due],
          ['Scheduled', task.scheduled],
          ['Start', task.start],
        ] as const) {
          if (day)
            source.createEl('small', {
              text: `${label} ${relativeDue(day, today)}`,
              attr: { title: `${label} ${day}` },
            })
        }
      }
    // Completing a task removes its row. Keep keyboard navigation in the list.
    if (position >= 0) {
      const next = list.children[Math.min(position, list.childElementCount - 1)]
      const target =
        next?.querySelector<HTMLElement>(active?.tagName === 'INPUT' ? 'input' : 'button') ??
        picker.querySelector<HTMLElement>('[aria-pressed="true"]')
      target?.focus({ preventScroll: true })
    }
  }

  const unsubscribe = planner.subscribe(({ today, tasks }) => {
    if (date.dateTime !== today) {
      date.dateTime = today
      date.setText(
        new Date(`${today}T12:00:00`).toLocaleDateString(undefined, { dateStyle: 'full' }),
      )
    }
    groups = focusGroups(tasks ?? [], today)
    render()
  })
  return () => {
    unsubscribe()
    panel.remove()
  }
}
