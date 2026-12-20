import { splitFrontmatter } from './frontmatter'

// Canonical task primitives. Deliberately light (only imports the frontmatter
// splitter) so the store and worker can use it without pulling in markdown-it.

export type TaskPriority = 'highest' | 'high' | 'medium' | 'low' | 'lowest' | 'none'

export type TaskStatus = 'todo' | 'doing' | 'done' | 'cancelled'

export interface TaskItem {
  path: string
  /** 0-based source line. */
  line: number
  checked: boolean
  status: TaskStatus
  /** Display text with emoji metadata stripped. */
  text: string
  /** Raw text after the checkbox (with emoji), for fidelity. */
  raw: string
  due?: string
  done?: string
  scheduled?: string
  start?: string
  created?: string
  recurring?: string
  priority: TaskPriority
  tags: string[]
}

// A task line as markdown-it-task-lists renders it: a list item (optionally
// nested / in a blockquote) whose content starts with "[ ] " / "[x] ".
const TASK_LINE = /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([ xX/-])(\] .*)$/
const FENCE = /^\s*(```|~~~)/

const DATE = '(\\d{4}-\\d{2}-\\d{2})'
const DUE_RE = new RegExp(`📅\\s*${DATE}`)
const DONE_RE = new RegExp(`✅\\s*${DATE}`)
const SCHEDULED_RE = new RegExp(`⏳\\s*${DATE}`)
const START_RE = new RegExp(`🛫\\s*${DATE}`)
const CREATED_RE = new RegExp(`➕\\s*${DATE}`)
const RECUR_RE = /🔁\s*([^📅✅⏳🛫➕🔺⏫🔼🔽⏬\n]+)/u
const TAG_RE = /(?:^|\s)#([\w/-]+)/g
const DONE_STRIP = /\s*✅\s*\d{4}-\d{2}-\d{2}/

const PRIORITIES: [string, TaskPriority][] = [
  ['🔺', 'highest'],
  ['⏫', 'high'],
  ['🔼', 'medium'],
  ['🔽', 'low'],
  ['⏬', 'lowest'],
]

// Checkbox statuses in click-cycle order: todo -> in progress -> done -> cancelled.
const STATUS_CYCLE: TaskStatus[] = ['todo', 'doing', 'done', 'cancelled']

export function statusFromChar(char: string): TaskStatus {
  const c = char.toLowerCase()
  return c === 'x' ? 'done' : c === '/' ? 'doing' : c === '-' ? 'cancelled' : 'todo'
}

export function statusToChar(status: TaskStatus): ' ' | '/' | 'x' | '-' {
  switch (status) {
    case 'doing':
      return '/'
    case 'done':
      return 'x'
    case 'cancelled':
      return '-'
    case 'todo':
      return ' '
  }
}

export interface TaskLine {
  /** 0-based absolute line index in the full file content. */
  line: number
  checked: boolean
  status: TaskStatus
}

// Task lines in document order, skipping frontmatter and fenced code so the
// index lines up 1:1 with the checkboxes markdown-it-task-lists renders.
export function scanTaskLines(content: string): TaskLine[] {
  const { body, lineOffset: base } = splitFrontmatter(content)

  const lines = body.split('\n')
  const out: TaskLine[] = []
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const f = FENCE.exec(line)
    if (f) {
      if (!fence) fence = f[1]
      else if (line.trimStart().startsWith(fence)) fence = ''
      continue
    }
    if (fence) continue
    const m = TASK_LINE.exec(line)
    if (m)
      out.push({
        line: base + i,
        checked: m[2].toLowerCase() === 'x',
        status: statusFromChar(m[2]),
      })
  }
  return out
}

// Flip a task's checkbox, returning new content (or null if it's no longer a task).
export function toggleTaskLine(content: string, line: number): string | null {
  const lines = content.split('\n')
  if (line < 0 || line >= lines.length) return null
  const m = TASK_LINE.exec(lines[line])
  if (!m) return null
  lines[line] = m[1] + (m[2].toLowerCase() === 'x' ? ' ' : 'x') + m[3]
  return lines.join('\n')
}

// Obsidian-Tasks completion: flip the box AND add/remove a "✅ <today>" stamp.
export function toggleTaskDone(content: string, line: number, today: string): string | null {
  const lines = content.split('\n')
  if (line < 0 || line >= lines.length) return null
  const m = TASK_LINE.exec(lines[line])
  if (!m) return null
  const willCheck = m[2].toLowerCase() !== 'x'
  const afterBracket = m[3].slice(2).replace(DONE_STRIP, '')
  const text = willCheck ? `${afterBracket.trimEnd()} ✅ ${today}` : afterBracket
  lines[line] = `${m[1]}${willCheck ? 'x' : ' '}] ${text}`
  return lines.join('\n')
}

// Set a task's lifecycle state exactly, writing the canonical source marker.
// Done adds a completion stamp when absent; non-done states remove it.
export function setTaskStatusLine(
  content: string,
  line: number,
  status: TaskStatus,
  today: string,
): string | null {
  const lines = content.split('\n')
  if (line < 0 || line >= lines.length) return null
  const m = TASK_LINE.exec(lines[line])
  if (!m) return null
  const afterBracket = m[3].slice(2)
  const text =
    status === 'done'
      ? DONE_RE.test(afterBracket)
        ? afterBracket
        : `${afterBracket.trimEnd()} ✅ ${today}`
      : afterBracket.replace(DONE_STRIP, '')
  lines[line] = `${m[1]}${statusToChar(status)}] ${text}`
  return lines.join('\n')
}

// Advance a task to the next lifecycle state (todo -> doing -> done -> cancelled
// -> todo). Stamps "✅ <today>" on reaching done, strips it otherwise.
export function cycleTaskLine(content: string, line: number, today: string): string | null {
  const lines = content.split('\n')
  if (line < 0 || line >= lines.length) return null
  const m = TASK_LINE.exec(lines[line])
  if (!m) return null
  const cur = statusFromChar(m[2])
  const next = STATUS_CYCLE[(STATUS_CYCLE.indexOf(cur) + 1) % STATUS_CYCLE.length]
  return setTaskStatusLine(content, line, next, today)
}

export interface TaskMeta {
  text: string
  due?: string
  done?: string
  scheduled?: string
  start?: string
  created?: string
  recurring?: string
  priority: TaskPriority
  tags: string[]
}

// Parse the Obsidian-Tasks emoji metadata out of a task's text-after-checkbox.
export function parseTaskMeta(raw: string): TaskMeta {
  let priority: TaskPriority = 'none'
  for (const [emoji, level] of PRIORITIES) {
    if (raw.includes(emoji)) {
      priority = level
      break
    }
  }
  const tags: string[] = []
  TAG_RE.lastIndex = 0
  for (let m = TAG_RE.exec(raw); m; m = TAG_RE.exec(raw)) {
    if (/[A-Za-z_/-]/.test(m[1])) tags.push(m[1])
  }
  const text = raw
    .replace(/[📅✅⏳🛫➕]\s*\d{4}-\d{2}-\d{2}/gu, '')
    .replace(/🔁\s*[^📅✅⏳🛫➕🔺⏫🔼🔽⏬\n]*/gu, '')
    .replace(/[🔺⏫🔼🔽⏬]/gu, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
  return {
    text,
    due: DUE_RE.exec(raw)?.[1],
    done: DONE_RE.exec(raw)?.[1],
    scheduled: SCHEDULED_RE.exec(raw)?.[1],
    start: START_RE.exec(raw)?.[1],
    created: CREATED_RE.exec(raw)?.[1],
    recurring: RECUR_RE.exec(raw)?.[1]?.trim(),
    priority,
    tags,
  }
}

// Every task in a file, with parsed metadata, aligned to scanTaskLines indices.
export function parseTasks(path: string, content: string): TaskItem[] {
  const lines = content.split('\n')
  const out: TaskItem[] = []
  for (const { line, checked, status } of scanTaskLines(content)) {
    const m = TASK_LINE.exec(lines[line])
    if (!m) continue
    const raw = m[3].slice(2)
    out.push({ path, line, checked, status, raw, ...parseTaskMeta(raw) })
  }
  return out
}

export interface FocusGroups {
  overdue: TaskItem[]
  today: TaskItem[]
  upcoming: TaskItem[]
  unplanned: TaskItem[]
}

// Group incomplete tasks for the focus panel. `today` is a local YYYY-MM-DD.
export function focusGroups(items: TaskItem[], today: string): FocusGroups {
  const groups: FocusGroups = { overdue: [], today: [], upcoming: [], unplanned: [] }
  for (const t of items) {
    if (t.checked || t.status === 'cancelled') continue
    const when = t.due ?? t.scheduled
    if (!when) groups.unplanned.push(t)
    else if (when < today) groups.overdue.push(t)
    else if (when === today) groups.today.push(t)
    else groups.upcoming.push(t)
  }
  const byDate = (a: TaskItem, b: TaskItem) =>
    (a.due ?? a.scheduled ?? '').localeCompare(b.due ?? b.scheduled ?? '')
  groups.overdue.sort(byDate)
  groups.today.sort(byDate)
  groups.upcoming.sort(byDate)
  return groups
}
