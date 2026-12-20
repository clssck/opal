import type { TaskPlanner } from '@opal/core/planner'
import { type TaskMarker, withTaskStatuses } from '@opal/core/planner/model'
import { parseTasks, taskFields, type TaskItem } from '@opal/core/tasks'
import type { MarkdownIt } from 'markdown-it'
import { isTaskChipKey } from './taskChips'

export const TASKS_INFO_RE = /^(?:opal-)?tasks$/i

export interface NoteTaskOptions {
  planner: TaskPlanner | null
  statuses: readonly TaskMarker[]
}

// Only the Markdown parser can mint these per-render capabilities. Raw note HTML
// may contain arbitrary classes, data-line values, and even checkbox lookalikes.
export class NoteTasks {
  private readonly stamp = crypto.randomUUID()
  private readonly queries = new Map<string, string>()
  readonly items = new Map<number, TaskItem>()

  constructor(
    readonly path: string,
    content: string,
    readonly options: NoteTaskOptions | false | undefined,
    private readonly properties: Record<string, unknown>,
  ) {
    if (!content.includes('[')) return
    const tasks = parseTasks(path, content)
    for (const task of options ? withTaskStatuses(tasks, options.statuses) : tasks) {
      if (options === false && task.marker && !/^[ xX/-]$/.test(task.marker)) continue
      this.items.set(task.line, task)
    }
  }

  markBox(line: number): string {
    return `${this.stamp}:${line}`
  }

  markQuery(source: string): string {
    const token = `${this.stamp}:query:${this.queries.size}`
    this.queries.set(token, source)
    return token
  }

  mountQueries(root: HTMLElement, isStatic: boolean, canAct?: () => boolean): () => void {
    const planner = this.options && this.options.planner
    const disposers: (() => void)[] = []
    if (planner && this.queries.size) {
      for (const target of root.querySelectorAll<HTMLElement>('[data-opal-query]')) {
        const source = this.queries.get(target.dataset.opalQuery!)
        if (source === undefined) continue
        target.removeAttribute('data-opal-query')
        disposers.push(
          mountTaskQuery(target, planner, source, this.path, this.properties, isStatic, canAct),
        )
      }
    }
    return () => {
      for (const dispose of disposers) dispose()
    }
  }
}

// The previous render can remain on screen while the next file is loading.
// Suppress actions from stale controls before the planner receives the event.
export function mountTaskQuery(
  root: HTMLElement,
  planner: TaskPlanner,
  source: string,
  path: string,
  properties: Record<string, unknown> | undefined,
  isStatic: boolean,
  canAct?: () => boolean,
): () => void {
  const dispose = planner.query(root, source, path, isStatic, properties)
  if (!canAct) return dispose
  const guard = (event: Event) => {
    if (canAct()) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }
  root.addEventListener('click', guard, true)
  root.addEventListener('keydown', guard, true)
  return () => {
    root.removeEventListener('click', guard, true)
    root.removeEventListener('keydown', guard, true)
    dispose()
  }
}

// Strip just the metadata fields represented by chips. Do this before Markdown
// expands inline fields, links and code, and only on the task's first line.
function withoutChips(text: string): string {
  const newline = text.indexOf('\n')
  const first = newline < 0 ? text : text.slice(0, newline)
  let out = ''
  let end = 0
  for (const field of taskFields(first)) {
    if (!isTaskChipKey(field.key) || field.from < end) continue
    out += first.slice(end, field.from)
    end = field.to
  }
  return end ? out + text.slice(end) : text
}

// markdown-it-task-lists accepts only [ ]/[x]. Normalize actual list item
// tokens, not source lines: examples in code and raw HTML must remain literal.
export function noteTasksPlugin(md: MarkdownIt): void {
  md.core.ruler.before('inline', 'opal_task_markers', (state) => {
    const bindings = state.env.noteTasks as NoteTasks | undefined
    for (let i = 2; i < state.tokens.length; i++) {
      const inline = state.tokens[i]
      if (inline.type !== 'inline' || state.tokens[i - 1].type !== 'paragraph_open') continue
      const li = state.tokens[i - 2]
      if (li.type !== 'list_item_open') continue
      const match = /^\[([^\]\r\n])\](?:[ \t]|(?=\n|$))/u.exec(inline.content)
      if (!match) continue
      const line = Number(li.attrGet('data-line'))
      const task = bindings?.items.get(line)
      if (bindings ? !task : !/^[ xX/-]$/.test(match[1])) continue
      if (bindings) li.attrSet('data-opal-box', bindings.markBox(line))
      const text = inline.content.slice(match[0].length)
      inline.content = `${/^[xX]$/.test(match[1]) ? '[x]' : '[ ]'} ${task ? withoutChips(text) : text}`
    }
  })
}
