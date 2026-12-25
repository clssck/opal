import { makeElement } from '@opal/dom'
import { taskParts } from '../dataview/task-markdown'
import type { DvTaskPart } from '../dataview/types'
import { transformInlineCode } from '../markdownLines'
import { isTaskDay, type TaskItem, type TaskPatch } from '../tasks'
import { openTaskEditor } from './dashboard'
import {
  localDay,
  statusFor,
  taskIsOpen,
  type PlannerHost,
  type PlannerMount,
  type PlannerState,
} from './model'
import { queryTasks, urgency, type TaskQueryResult } from './query'

function element<K extends keyof HTMLElementTagNameMap>(
  parent: HTMLElement,
  tag: K,
  cls: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = makeElement(parent.ownerDocument, tag)
  if (cls) node.className = cls
  if (text) node.textContent = text
  parent.append(node)
  return node
}

function action(parent: HTMLElement, text: string, label: string, run: () => void | Promise<void>) {
  const button = element(parent, 'button', 'opq-action', text)
  button.type = 'button'
  button.title = label
  button.setAttribute('aria-label', label)
  button.onclick = (event) => {
    event.stopPropagation()
    void run()
  }
  return button
}

function appendParts(root: HTMLElement, parts: DvTaskPart[], path: string, host?: PlannerHost) {
  for (const part of parts) {
    if (typeof part === 'string') root.append(part)
    else if ('tag' in part) appendParts(element(root, part.tag, ''), part.children, path, host)
    else if (part.kind === 'external') {
      const a = element(root, 'a', '', part.label)
      a.href = part.url
      a.rel = 'noopener noreferrer'
      a.target = '_blank'
    } else if (host?.link) {
      const link = action(root, part.label, `Open ${part.target}`, () =>
        host.link?.(part.target, path),
      )
      link.classList.add('opq-link')
    } else root.append(part.label)
  }
}

function description(node: HTMLElement, text: string, path: string, host?: PlannerHost) {
  const parts = taskParts(text, (link) => ({
    kind: 'link',
    target: link.obsidianLink(),
    path: link.path,
    label: link.display || link.obsidianLink(),
  }))
  if (parts) appendParts(node, parts, path, host)
  else node.textContent = text
}

const dateFields = ['created', 'start', 'scheduled', 'due', 'done', 'cancelled'] as const
const icons: Record<(typeof dateFields)[number], string> = {
  created: '➕',
  start: '🛫',
  scheduled: '⏳',
  due: '📅',
  done: '✅',
  cancelled: '❌',
}
const priorityIcons: Record<TaskItem['priority'], string> = {
  highest: '🔺',
  high: '⏫',
  medium: '🔼',
  none: '',
  low: '🔽',
  lowest: '⏬',
}

function nextDay(date: string): string {
  const day = new Date(`${date}T12:00`)
  day.setDate(day.getDate() + 1)
  return localDay(day)
}

function taskMetadata(
  row: HTMLElement,
  task: TaskItem,
  result: TaskQueryResult,
  today: string,
  change?: (patch: TaskPatch) => Promise<void>,
) {
  const { hidden, short } = result
  const add = (name: string, icon: string, value?: string) => {
    if (!value || hidden.has(name)) return
    const label = `${name}: ${value}`
    const node = element(row, 'span', 'opq-meta', short && icon ? icon : `${icon} ${value}`.trim())
    node.title = label
    node.setAttribute('aria-label', label)
    return node
  }
  if (task.priority !== 'none') add('priority', priorityIcons[task.priority], task.priority)
  add('id', '🆔', task.id)
  add('depends on', '⛔', task.dependsOn?.join(', '))
  add('recurrence rule', '🔁', task.recurring)
  add('on completion', '🏁', task.onCompletion)
  add('reminder', '⏰', task.reminder?.replace('T', ' '))
  for (const field of dateFields) {
    const date = task[field]
    const badge = add(`${field} date`, icons[field], date)
    if (!badge || !date || !taskIsOpen(task) || !isTaskDay(date)) continue
    if (field === 'due' && date < today) badge.classList.add('is-overdue')
    if (
      change &&
      !hidden.has('postpone button') &&
      (field === 'due' || field === 'start' || field === 'scheduled')
    ) {
      const target = nextDay(date < today ? today : date)
      action(badge, '+1', `Postpone ${field} date to ${target}`, () => change({ [field]: target }))
    }
  }
  if (!hidden.has('urgency')) add('urgency', 'Urgency', urgency(task, today).toFixed(2))
}

function childrenByParent(tasks: readonly TaskItem[]) {
  const children = new Map<string, TaskItem[]>()
  for (const task of tasks) {
    if (task.parent === undefined) continue
    const key = `${task.path}:${task.parent}`
    const list = children.get(key)
    if (list) list.push(task)
    else children.set(key, [task])
  }
  return children
}

export function mountTaskQuery(
  root: HTMLElement,
  source: string,
  path: string,
  host: PlannerHost,
  isStatic: boolean,
  properties?: Record<string, unknown>,
): PlannerMount {
  root.classList.add('opal-task-query')
  const body = element(root, 'div', 'opq-body')
  let search = ''
  const pending = new Set<string>()
  const update = (state: PlannerState) => {
    const active = root.ownerDocument.activeElement
    const focus = active && body.contains(active) ? active : null
    const key = focus?.closest<HTMLElement>('[data-opq]')?.dataset.opq
    const label = focus?.getAttribute('aria-label')
    const cursor =
      focus?.tagName === 'INPUT' ? (focus as HTMLInputElement).selectionStart : undefined
    body.replaceChildren()
    if (state.error || !state.tasks) {
      element(body, 'p', 'opq-message', state.error || 'Indexing tasks…')
      return
    }
    let result: TaskQueryResult
    try {
      const presets = Object.fromEntries(
        state.settings.filters.map((filter) => [filter.name, filter.query]),
      )
      result = queryTasks(
        source,
        state.tasks,
        state.today,
        state.settings.statuses,
        path,
        properties ?? host.properties?.(path),
        { presets, globalQuery: state.settings.globalQuery },
      )
    } catch (error) {
      element(
        body,
        'p',
        'opq-error',
        `Tasks: ${error instanceof Error ? error.message.replace(/^Tasks query: /, '') : String(error)}`,
      ).setAttribute('role', 'alert')
      return
    }
    const { hidden } = result
    const children = hidden.has('tree') ? undefined : childrenByParent(state.tasks)
    if (result.explain) element(body, 'pre', 'opq-explain', result.explain)
    const markdown: string[] = []
    const toolbar =
      !isStatic && !hidden.has('toolbar') ? element(body, 'div', 'opq-tools') : undefined
    const output = element(body, 'div', result.columns ? 'opq-columns' : 'opq-groups')
    const draw = () => {
      output.replaceChildren()
      markdown.length = 0
      const needle = search.toLowerCase().trim()
      const matches = (task: TaskItem) =>
        !needle ||
        task.raw.toLowerCase().includes(needle) ||
        task.path.toLowerCase().includes(needle)
      const groups = result.groups.length
        ? result.groups
        : [{ heading: '', headings: [], tasks: result.tasks }]
      const columns = new Map<string, HTMLElement>()
      for (const group of groups) {
        const tasks = needle ? group.tasks.filter(matches) : group.tasks
        if (!tasks.length) continue
        let section: HTMLElement = output
        if (result.columns) {
          const title = group.headings[0] ?? group.heading
          let column = columns.get(title)
          if (!column) {
            column = element(output, 'section', 'opq-column')
            element(column, 'strong', 'opq-heading', title)
            columns.set(title, column)
          }
          section = column
        }
        const title = result.columns ? group.headings.slice(1).join(' / ') : group.heading
        if (title)
          element(
            section,
            'strong',
            'opq-heading',
            title + (hidden.has('group count') ? '' : ` (${tasks.length})`),
          )
        if (group.heading) markdown.push(`## ${group.heading}`)
        const list = element(section, 'ul', 'opq-list')
        const seen = new Set<string>()
        const selected = children && new Set(tasks.map((task) => `${task.path}:${task.line}`))
        const render = (task: TaskItem, depth: number) => {
          const id = `${task.path}:${task.line}`
          if (seen.has(id)) return
          seen.add(id)
          const status = statusFor(task, state.settings.statuses)
          const item = element(list, 'li', 'opq-item')
          item.dataset.opq = id
          item.style.paddingInlineStart = `${Math.min(8, depth) * 1.25}em`
          const text = hidden.has('tags')
            ? transformInlineCode(
                task.text,
                (plain) =>
                  plain.replace(/(^|\s)#[\p{L}\p{M}\p{N}_/-]+/gu, (tag: string) =>
                    /^\s*#\d+$/.test(tag) ? tag : '',
                  ),
                (code) => code,
              )
            : task.text
          const change = async (patch: TaskPatch) => {
            if (!root.contains(item) || pending.has(id)) return
            pending.add(id)
            item.setAttribute('aria-busy', 'true')
            try {
              await host.edit(task, patch)
            } catch (error) {
              host.notify(error instanceof Error ? error.message : String(error))
            } finally {
              pending.delete(id)
              item.removeAttribute('aria-busy')
            }
          }
          const marker = task.marker ?? status.marker
          markdown.push(task.source ?? `- [${marker}] ${task.raw}`)
          if (isStatic) element(item, 'span', 'opq-marker', `[${marker}]`)
          else {
            const box = element(item, 'input', 'opq-checkbox')
            box.type = 'checkbox'
            box.checked = task.checked
            box.title = `${status.name} [${marker}]`
            box.setAttribute('aria-label', task.text || task.path)
            box.onclick = (event) => {
              event.stopPropagation()
              box.checked = task.checked
              void change({ marker: status.next })
            }
          }
          const content = element(item, 'div', 'opq-content')
          if (marker !== ' ' && marker.toLowerCase() !== 'x')
            element(content, 'span', 'opq-meta', `${status.name} [${marker}]`)
          const desc = element(content, taskIsOpen(task) ? 'span' : 's', 'opq-text')
          description(desc, text, task.path, isStatic ? undefined : host)
          taskMetadata(content, task, result, state.today, isStatic ? undefined : change)
          if (!hidden.has('backlink') && (!depth || !hidden.has('nested backlink'))) {
            const name = task.path.replace(/\.md$/i, '')
            if (isStatic) element(content, 'span', 'opq-meta', name)
            else
              action(content, name, `Open ${task.path} at line ${task.line + 1}`, () =>
                host.open(task),
              ).classList.add('opq-link')
          }
          if (!isStatic && !hidden.has('edit button'))
            action(item, 'Edit', `Edit ${task.text}`, () => openTaskEditor(root, task, state, host))
          if (children) {
            const subtasks = children.get(id) ?? []
            const bullets = task.bullets ?? []
            let index = 0
            const before = (line: number) => {
              while (index < bullets.length && bullets[index].line < line) {
                const bullet = bullets[index++]
                const node = element(list, 'li', 'opq-bullet')
                node.style.marginInlineStart = `${Math.min(8, depth + bullet.depth) * 1.25 + 1}em`
                description(node, bullet.text, task.path, isStatic ? undefined : host)
                markdown.push(`${'  '.repeat(depth + bullet.depth)}- ${bullet.text}`)
              }
            }
            for (const child of subtasks) {
              before(child.line)
              render(child, depth + 1)
            }
            before(Infinity)
          }
        }
        for (const task of tasks) {
          if (task.parent === undefined || !selected?.has(`${task.path}:${task.parent}`))
            render(task, 0)
        }
      }
      const count = needle ? result.tasks.filter(matches).length : result.tasks.length
      if (!count) element(output, 'p', 'opq-message', 'No matching tasks.')
      if (!hidden.has('task count') && count)
        element(
          output,
          'div',
          'opq-count',
          `${count}${count < result.total ? ` of ${result.total}` : ''} ${result.total === 1 ? 'task' : 'tasks'}`,
        )
    }
    if (toolbar) {
      const filter = element(toolbar, 'input', 'opq-search')
      filter.type = 'search'
      filter.placeholder = 'Filter results'
      filter.setAttribute('aria-label', 'Filter task results')
      filter.value = search
      filter.oninput = () => {
        search = filter.value
        draw()
      }
      action(toolbar, 'Copy', 'Copy tasks as Markdown', async () => {
        try {
          await root.ownerDocument.defaultView!.navigator.clipboard.writeText(markdown.join('\n'))
          host.notify('Tasks copied.')
        } catch {
          host.notify('Could not copy tasks. Check clipboard access.')
        }
      })
    }
    draw()
    if (label) {
      const next = [...body.querySelectorAll<HTMLElement>('[aria-label]')].find(
        (node) =>
          node.getAttribute('aria-label') === label &&
          node.closest<HTMLElement>('[data-opq]')?.dataset.opq === key,
      )
      next?.focus({ preventScroll: true })
      if (cursor != null && next?.tagName === 'INPUT')
        (next as HTMLInputElement).setSelectionRange(cursor, cursor)
    }
  }
  return {
    update,
    destroy() {
      if (!isStatic) {
        root.replaceChildren()
        root.classList.remove('opal-task-query')
      }
    },
  }
}
