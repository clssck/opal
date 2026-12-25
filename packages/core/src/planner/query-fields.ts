import { isSafeRegex } from '../regexSafety'
import { transformInlineCode } from '../markdownLines'
import { recurrenceText } from '../recurrence'
import type { TaskItem, TaskPriority } from '../tasks'
import { statusFor, type TaskMarker } from './model'
import {
  compareDate,
  dateFields,
  dateFilter,
  dateHeading,
  dateValue,
  hasDate,
  isDay,
  urgency,
  type DateField,
} from './query-dates'
import { fileParts, type FileParts, type Filter, type Predicate } from './query-syntax'

export type Compare = (a: TaskItem, b: TaskItem) => number
export interface Group {
  name: string
  keys: (task: TaskItem) => readonly string[]
  compare: (a: string, b: string) => number
}

type Text = (task: TaskItem) => string
type Key = Text | ((task: TaskItem) => number)
const statusTypes = {
  doing: 'IN_PROGRESS',
  todo: 'TODO',
  'on-hold': 'ON_HOLD',
  done: 'DONE',
  cancelled: 'CANCELLED',
  'non-task': 'NON_TASK',
} as const
const statusOrder: readonly string[] = Object.values(statusTypes)
const priorityOrder: readonly TaskPriority[] = [
  'highest',
  'high',
  'medium',
  'none',
  'low',
  'lowest',
]
const priorityLabels = [
  'Highest priority',
  'High priority',
  'Medium priority',
  'Normal priority',
  'Low priority',
  'Lowest priority',
]
const collator = new Intl.Collator(undefined, { numeric: true })
const sortText = collator.compare.bind(collator)
const executable = /^(?:(?:filter|sort|group)\s+by|view\s+columns\s+by)\s+function\b/i
const tagFields: Readonly<Record<string, true>> = { tag: true, tags: true, 'depends on': true }

function tagsFor(task: TaskItem): readonly string[] {
  return task.queryTags ?? task.tags
}

function dateField(name: string): DateField | undefined {
  const field = (name === 'starts' ? 'start' : name.replace(/ date$/, '')) as DateField
  return dateFields.includes(field) ? field : undefined
}

function checkedRegex(literal: string): RegExp {
  // The final slash separates flags; upstream accepts unescaped interior slashes.
  const match = /^\/(.+)\/([a-z]*)$/i.exec(literal)
  if (!match) throw new Error('Expected a regular expression of the form /pattern/flags')
  const [, pattern, flags] = match
  if (pattern.length > 500)
    throw new Error('Regular expression is too long (maximum 500 characters)')
  let regex: RegExp
  try {
    regex = new RegExp(pattern, flags)
  } catch (error) {
    throw new Error(
      `Invalid regular expression: ${error instanceof Error ? error.message : literal}`,
    )
  }
  if (!isSafeRegex(pattern)) throw new Error('Unsafe or unsupported regular expression')
  return regex
}

function descriptionWithoutTags(task: TaskItem): string {
  return transformInlineCode(
    task.text,
    (plain) => plain.replace(/(?:^|\s)#[\p{L}\p{N}\p{M}_/-]+/gu, ''),
    (code) => code,
  ).trim()
}

function visibleText(text: string): string {
  return text
    .replace(
      /!?\[\[([^\]|]+)(?:\|([^\]]*))?\]\]/g,
      (_whole, target: string, alias?: string) => alias ?? target,
    )
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==|`|\*|_)(\S(?:.*?\S)?)\1/g, '$2')
}

export class QueryFields {
  private readonly paths = new Map<string, FileParts>()
  private readonly markers = new Map<string, TaskMarker>()
  private readonly recurrences = new Map<string, string>()
  private readonly urgencyScores = new Map<TaskItem, number>()
  private dependencies?: { ids: Set<string>; needed: Set<string> }

  constructor(
    private readonly tasks: readonly TaskItem[],
    private readonly today: string,
    private readonly statuses: readonly TaskMarker[],
  ) {}

  private file(path: string) {
    const cached = this.paths.get(path)
    if (cached) return cached
    const parts = fileParts(path)
    this.paths.set(path, parts)
    return parts
  }

  private status(task: TaskItem): TaskMarker {
    const key = task.marker ?? task.status
    const cached = this.markers.get(key)
    if (cached) return cached
    const status = statusFor(task, this.statuses)
    this.markers.set(key, status)
    return status
  }

  private readonly done = (task: TaskItem) => {
    const status = this.status(task).status
    return status === 'done' || status === 'cancelled' || status === 'non-task'
  }

  private readonly recurring = (task: TaskItem): string => {
    if (!task.recurring) return ''
    const cached = this.recurrences.get(task.recurring)
    if (cached !== undefined) return cached
    const title = recurrenceText(task.recurring) ?? ''
    this.recurrences.set(task.recurring, title)
    return title
  }

  private readonly score = (task: TaskItem): number => {
    const cached = this.urgencyScores.get(task)
    if (cached !== undefined) return cached
    const score = urgency(task, this.today)
    this.urgencyScores.set(task, score)
    return score
  }

  private readonly random = (task: TaskItem): number => {
    const text = `${this.today}:${task.text}`
    let hash = 2166136261
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 16777619)
    return hash >>> 0
  }

  private dependencyCheck(blocking: boolean): Predicate {
    if (!this.dependencies) {
      const ids = new Set<string>()
      const needed = new Set<string>()
      for (const task of this.tasks) {
        if (this.done(task)) continue
        if (task.id) ids.add(task.id)
        for (const id of task.dependsOn ?? []) needed.add(id)
      }
      this.dependencies = { ids, needed }
    }
    const { ids, needed } = this.dependencies
    return blocking
      ? (task) => !this.done(task) && !!task.id && needed.has(task.id)
      : (task) => !this.done(task) && (task.dependsOn?.some((id) => ids.has(id)) ?? false)
  }

  private text(name: string): Text | undefined {
    switch (name) {
      case 'description':
        return (task) => task.text
      case 'description without tags':
        return descriptionWithoutTags
      case 'path':
        return (task) => task.path
      case 'root':
        return (task) => this.file(task.path).root
      case 'folder':
        return (task) => this.file(task.path).folder
      case 'filename':
        return (task) => this.file(task.path).filename
      case 'heading':
        return (task) => task.heading ?? ''
      case 'backlink':
        return (task) =>
          `${this.file(task.path).filenameWithoutExtension}${task.heading ? ` > ${task.heading}` : ''}`
      case 'status.name':
        return (task) => this.status(task).name
      case 'status.symbol':
        return (task) => task.marker ?? this.status(task).marker
      case 'status.nextsymbol':
        return (task) => this.status(task).next
      case 'recurrence':
        return this.recurring
      case 'id':
        return (task) => task.id ?? ''
      case 'block link':
        return (task) => task.blockLink ?? ''
      case 'on completion':
        return (task) => task.onCompletion ?? ''
      case 'original markdown':
        return (task) => task.source ?? `- [${this.status(task).marker}] ${task.raw}`
      default:
        return undefined
    }
  }

  predicate(line: string): Filter {
    if (executable.test(line)) throw new Error('JavaScript query instructions are disabled')
    const lower = line.toLowerCase().replace(/\s+/g, ' ')
    const result = (matches: Predicate): Filter => ({ matches, description: line })
    if (lower === 'done') return result(this.done)
    if (lower === 'not done') return result((task) => !this.done(task))
    if (lower === 'is recurring' || lower === 'is not recurring') {
      return result((task) => Boolean(this.recurring(task)) === (lower === 'is recurring'))
    }
    if (lower === 'exclude sub-items')
      return result((task) => !task.isSubItem && task.parent === undefined)

    const dependency = /^is (not )?(blocked|blocking)$/.exec(lower)
    if (dependency) {
      const check = this.dependencyCheck(dependency[2] === 'blocking')
      return result(dependency[1] ? (task) => !check(task) : check)
    }
    const exists = /^(has|no) (.+)$/.exec(lower)
    if (exists) {
      const [, has, field] = exists
      const date = field.endsWith(' date') ? dateField(field) : undefined
      const read =
        field === 'id' || field === 'heading' || field === 'block link' || field === 'on completion'
          ? this.text(field)
          : undefined
      const test: Predicate | undefined = date
        ? (task) => hasDate(task, date)
        : field === 'tags'
          ? (task) => tagsFor(task).length > 0
          : field === 'depends on'
            ? (task) => !!task.dependsOn?.length
            : read
              ? (task) => Boolean(read(task))
              : undefined
      if (!test) throw new Error(`Unknown field: ${field}`)
      return result(has === 'has' ? test : (task) => !test(task))
    }

    const invalid = /^(.+ date) is invalid$/.exec(lower)
    if (invalid) {
      const field = dateField(invalid[1])
      if (!field || field === 'happens') throw new Error(`Unknown date field: ${invalid[1]}`)
      return result((task) => hasDate(task, field) && !isDay(dateValue(task, field)))
    }
    const date = /^(\w+)(?: date)?\s+(.+)$/i.exec(line)
    const field = date && dateField(date[1].toLowerCase())
    if (date && field) return dateFilter(field, date[2].replace(/\s+/g, ' '), this.today)

    const status = /^status\.type is (not )?(\S+)$/.exec(lower)
    if (status) {
      const type = status[2].toUpperCase()
      if (!statusOrder.includes(type)) throw new Error(`Unknown status type: ${status[2]}`)
      return result((task) => (statusTypes[this.status(task).status] === type) === !status[1])
    }
    if (/^priority\b/.test(lower)) {
      const priority =
        /^priority (?:is )?(?:(above|below|not) )?(highest|high|medium|none|low|lowest)$/.exec(
          lower,
        )
      if (!priority)
        throw new Error(
          'Expected priority is [above|below|not] highest, high, medium, none, low or lowest',
        )
      const [, op, name] = priority
      const value = priorityOrder.indexOf(name as TaskPriority)
      return result((task) => {
        const rank = priorityOrder.indexOf(task.priority)
        return op === 'above'
          ? rank < value
          : op === 'below'
            ? rank > value
            : op === 'not'
              ? rank !== value
              : rank === value
      })
    }

    // A project path is a literal prefix, not a regex or a substring of another folder.
    const prefix = /^path starts with (.+)$/i.exec(line)
    if (prefix) {
      const path = prefix[1] === '/' ? '' : prefix[1]
      return result((task) => task.path.startsWith(path))
    }

    const text =
      /^(.+?)\s+(regex does not match|regex matches|does not include|do not include|includes?|is not|is)(?:\s+(.+))?$/i.exec(
        line,
      )
    if (!text) throw new Error('Cannot understand this instruction')
    const name = text[1].toLowerCase()
    const operator = text[2].toLowerCase()
    // The marker's blank space can be given as `[ ]` or `space`.
    let search = text[3]
    if (!search) throw new Error(`Missing search text for ${name}`)
    if (
      (name === 'status.symbol' || name === 'status.nextsymbol') &&
      !operator.startsWith('regex')
    ) {
      if (/^\[.\]$/u.test(search)) search = search.slice(1, -1)
      else if (search.toLowerCase() === 'space') search = ' '
    }
    const negative = operator.includes('not')
    let test: (value: string) => boolean
    if (operator.startsWith('regex')) {
      const regex = checkedRegex(search)
      test = (value) => {
        regex.lastIndex = 0
        return regex.test(value)
      }
    } else if (
      operator.startsWith('is') &&
      (name === 'folder' || name === 'status.symbol' || name === 'status.nextsymbol')
    ) {
      test = (value) => value === search
    } else {
      const needle = search.toLowerCase()
      test = (value) =>
        operator.startsWith('is')
          ? value.toLowerCase() === needle
          : value.toLowerCase().includes(needle)
    }
    if (Object.hasOwn(tagFields, name)) {
      return result(
        (task) =>
          (name === 'depends on'
            ? (task.dependsOn?.some(test) ?? false)
            : tagsFor(task).some((tag) => test(tag.startsWith('#') ? tag : `#${tag}`))) !==
          negative,
      )
    }
    const read = this.text(name)
    if (!read) throw new Error(`Unknown text field: ${name}`)
    return result((task) => test(read(task)) !== negative)
  }

  sort(source: string): Compare {
    if (executable.test(`sort by ${source}`))
      throw new Error('JavaScript query instructions are disabled')
    const reverse = /\s+reverse$/.test(source)
    const name = source.replace(/\s+reverse$/, '')
    const date = dateField(name)
    let compare: Compare
    if (date) {
      compare = (a, b) => compareDate(dateValue(a, date), dateValue(b, date))
    } else {
      const tag = /^tags?(?: (\d+))?$/.exec(name)
      const readText = this.text(name)
      let key: Key | undefined
      if (tag) {
        const n = Number(tag[1] ?? 1)
        if (!Number.isSafeInteger(n) || n < 1) throw new Error('Tag indexes start at 1')
        key = (task) => tagsFor(task)[n - 1] ?? ''
      } else if (name === 'status') key = (task) => Number(this.done(task))
      else if (name === 'status.type')
        key = (task) => statusOrder.indexOf(statusTypes[this.status(task).status])
      else if (name === 'priority') key = (task) => priorityOrder.indexOf(task.priority)
      else if (name === 'urgency') key = (task) => -this.score(task)
      else if (name === 'recurring') key = (task) => (this.recurring(task) ? 0 : 1)
      else if (name === 'line number') key = (task) => task.line
      else if (name === 'random') key = this.random
      else if (readText)
        key = name.startsWith('description') ? (task) => visibleText(readText(task)) : readText
      if (!key) throw new Error(`Unknown sort field: ${name}`)
      const get = key
      const keys = new Map<TaskItem, string | number>()
      const value = (task: TaskItem) => {
        const cached = keys.get(task)
        if (cached !== undefined) return cached
        const computed = get(task)
        keys.set(task, computed)
        return computed
      }
      compare = (a, b) => {
        const left = value(a)
        const right = value(b)
        return typeof left === 'number' && typeof right === 'number'
          ? left - right
          : sortText(String(left), String(right))
      }
    }
    return reverse ? (a, b) => compare(b, a) : compare
  }

  group(source: string): Group {
    if (executable.test(`group by ${source}`))
      throw new Error('JavaScript query instructions are disabled')
    const reverse = /\s+reverse$/.test(source)
    const name = source.replace(/\s+reverse$/, '')
    let compare = sortText
    let keys: Group['keys']
    let key: Text | undefined
    const date = dateField(name)
    if (date) {
      key = (task) => dateHeading(dateValue(task, date), date)
      const value = (label: string) => (label.startsWith('No ') ? undefined : label.slice(0, 10))
      compare = (a, b) => compareDate(value(a), value(b))
    } else if (name === 'priority') {
      key = (task) => priorityLabels[priorityOrder.indexOf(task.priority)]
      compare = (a, b) => priorityLabels.indexOf(a) - priorityLabels.indexOf(b)
    } else if (name === 'status.type') {
      key = (task) => statusTypes[this.status(task).status]
      compare = (a, b) => statusOrder.indexOf(a) - statusOrder.indexOf(b)
    } else if (name === 'status') key = (task) => (this.done(task) ? 'Done' : 'Todo')
    else if (name === 'urgency') {
      key = (task) => this.score(task).toFixed(2)
      compare = (a, b) => Number(b) - Number(a)
    } else if (name === 'recurring')
      key = (task) => (this.recurring(task) ? 'Recurring' : 'Not Recurring')
    else if (name === 'recurrence') key = (task) => this.recurring(task) || 'None'
    else if (name === 'heading') key = (task) => task.heading || '(No heading)'
    else if (name === 'path') key = (task) => this.file(task.path).pathWithoutExtension
    else if (name === 'filename') key = (task) => this.file(task.path).filenameWithoutExtension
    else if (name === 'line number') key = (task) => String(task.line + 1)
    else key = this.text(name)
    if (Object.hasOwn(tagFields, name)) {
      keys =
        name === 'depends on'
          ? (task) => (task.dependsOn?.length ? task.dependsOn : ['(No dependencies)'])
          : (task) => {
              const tags = tagsFor(task)
              return tags.length
                ? tags.map((tag) => (tag.startsWith('#') ? tag : `#${tag}`))
                : ['(No tags)']
            }
    } else if (key) {
      const read = key
      keys = (task) => [read(task)]
    } else throw new Error(`Unknown group field: ${name}`)
    const order = compare
    return { name, keys, compare: reverse ? (a, b) => order(b, a) : order }
  }
}
