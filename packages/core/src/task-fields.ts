import { transformInlineCode } from './markdownLines'
import { wrappedFields } from './task-inline-fields'

export type TaskPriority = 'highest' | 'high' | 'medium' | 'low' | 'lowest' | 'none'
type FieldKey =
  | 'due'
  | 'start'
  | 'scheduled'
  | 'created'
  | 'done'
  | 'cancelled'
  | 'recurring'
  | 'reminder'
  | 'priority'
  | 'id'
  | 'dependsOn'
  | 'onCompletion'

export interface TaskField {
  key: FieldKey
  from: number
  to: number
  value: string
}

interface FieldToken extends TaskField {
  valueFrom: number
  valueTo: number
  style: 'emoji' | 'dataview' | 'reminder'
  invalid?: boolean
}

export const BLOCK_ID = /(?:^|[ \t]+)(\^[a-z0-9-]+)[ \t]*$/i
const TAG = /(?:^|[\s(>])#([\p{L}\p{N}\p{M}_/-]+)/gu
const DAY = '\\d{4}-\\d{2}-\\d{2}'
const TIME = '(?:[01]\\d|2[0-3]):[0-5]\\d'
const TIMESTAMP = `${DAY}(?:T|[ \\t]+)${TIME}`
const dateValue = new RegExp(`^${DAY}$`)
const reminderValue = new RegExp(`^${TIMESTAMP}$`)
const idValue = /^[a-z0-9_-]+$/i
const dependsValue = /^[a-z0-9_-]+(?:[ \t]*,[ \t]*[a-z0-9_-]+)*$/i
const aliases: Readonly<Record<string, FieldKey>> = {
  due: 'due',
  dueday: 'due',
  duetime: 'due',
  'due date': 'due',
  start: 'start',
  'start date': 'start',
  scheduled: 'scheduled',
  'scheduled date': 'scheduled',
  created: 'created',
  cday: 'created',
  ctime: 'created',
  'created date': 'created',
  completion: 'done',
  done: 'done',
  completed: 'done',
  compday: 'done',
  comptime: 'done',
  'done date': 'done',
  cancelled: 'cancelled',
  canceled: 'cancelled',
  'cancelled date': 'cancelled',
  'canceled date': 'cancelled',
  repeat: 'recurring',
  recurring: 'recurring',
  recurrence: 'recurring',
  reminder: 'reminder',
  priority: 'priority',
  id: 'id',
  dependson: 'dependsOn',
  'depends on': 'dependsOn',
  oncompletion: 'onCompletion',
  'on completion': 'onCompletion',
}
const dvNames: Partial<Record<FieldKey, string>> = { done: 'completion', recurring: 'repeat' }
const emoji: Partial<Record<FieldKey, string>> = {
  due: '📅',
  start: '🛫',
  scheduled: '⏳',
  created: '➕',
  done: '✅',
  cancelled: '❌',
  recurring: '🔁',
  reminder: '⏰',
  id: '🆔',
  dependsOn: '⛔',
  onCompletion: '🏁',
}
const emojiKeys = new Map(Object.entries(emoji).map(([key, symbol]) => [symbol, key as FieldKey]))
emojiKeys.set('📆', 'due').set('🗓', 'due').set('⌛', 'scheduled')
const prioritySymbols = new Map<string, TaskPriority>([
  ['🔺', 'highest'],
  ['⏫', 'high'],
  ['🔼', 'medium'],
  ['🔽', 'low'],
  ['⏬', 'lowest'],
])
const priorities = new Set<TaskPriority>([...prioritySymbols.values(), 'none'])
const signs = new RegExp(
  `([${[...emojiKeys.keys(), ...prioritySymbols.keys()].join('')}])\\ufe0f?|\\(@[ \\t]*|[\\u0000\\r\\n]+|(?<=^|[ \\t])(?=#[\\p{L}\\p{N}\\p{M}_/-])`,
  'gu',
)
const dates = new RegExp(`^[ \\t]*(${DAY})(?![\\dT-])`)
const clock = new RegExp(`^[ \\t]*(${TIMESTAMP})(?![\\d:])`)
const parenClock = new RegExp(`^(${TIMESTAMP})[ \\t]*\\)`)
const ids = /^[ \t]*([a-z0-9_-]+)(?![\w-])/i
const dependencies = /^[ \t]*([a-z0-9_-]+(?:[ \t]*,[ \t]*[a-z0-9_-]+)*)(?![\w-])/i
const completion = /^[ \t]*(keep|delete)\b/i

function normalized(key: FieldKey, value: string): string | undefined {
  switch (key) {
    case 'due':
    case 'scheduled':
    case 'start':
    case 'created':
    case 'done':
    case 'cancelled':
      return dateValue.test(value) ? value : undefined
    case 'reminder':
      return reminderValue.test(value) ? value.replace(/[ \t]+/, 'T') : undefined
    case 'id':
      return idValue.test(value) ? value : undefined
    case 'dependsOn':
      return dependsValue.test(value) ? value.replace(/[ \t]+/g, '') : undefined
    case 'onCompletion': {
      const lower = value.toLowerCase()
      return lower === 'keep' || lower === 'delete' ? lower : undefined
    }
    case 'priority': {
      const lower = value.toLowerCase()
      return lower === 'normal' ? 'none' : priorities.has(lower as TaskPriority) ? lower : undefined
    }
    case 'recurring':
      return value || undefined
  }
}

function escaped(raw: string, from: number): boolean {
  let count = 0
  while (raw[--from] === '\\') count++
  return count % 2 !== 0
}

// A non-whitespace mask prevents a field match crossing code or comments.
// Markdown links are description, even when their labels contain signifiers.
function taskMask(raw: string): string {
  const hide = (text: string) => '\0'.repeat(text.length)
  return transformInlineCode(
    raw,
    (text) =>
      text.replace(
        /<!--.*?(?:-->|$)|%%.*?(?:%%|$)|!?\[\[(?:\\.|[^\]\\])+\]\]|!?\[(?:\\.|[^\]\\])*\]\([^)]*\)/gu,
        hide,
      ),
    hide,
  )
}

function trimHorizontal(raw: string, from: number, to: number): number {
  while (to > from && (raw[to - 1] === ' ' || raw[to - 1] === '\t')) to--
  return to
}

interface TaskSyntax {
  fields: FieldToken[]
  block?: { from: number; to: number; value: string }
  masked: string
}

export function taskSyntax(raw: string): TaskSyntax {
  const masked = taskMask(raw)
  const match = BLOCK_ID.exec(masked)
  const block =
    match && !escaped(raw, match.index)
      ? {
          from: match.index,
          to: match.index + match[0].length - (/[ \t]*$/.exec(match[0])?.[0].length ?? 0),
          value: match[1],
        }
      : undefined
  const end = block?.from ?? raw.length
  const fields: FieldToken[] = []
  const wrapped = masked.includes('::') ? wrappedFields(raw, masked) : []
  const boundaries = [...masked.matchAll(signs)]
  let wrapper = 0
  for (let i = 0; i < boundaries.length; i++) {
    const sign = boundaries[i]
    const from = sign.index
    if (from >= end) break
    while (wrapped[wrapper]?.to <= from) wrapper++
    if (wrapped[wrapper]?.from <= from || escaped(raw, from)) continue
    const start = from + sign[0].length
    if (sign[0].startsWith('(@')) {
      const time = parenClock.exec(masked.slice(start, end))
      if (time)
        fields.push({
          key: 'reminder',
          value: time[1].replace(/[ \t]+/, 'T'),
          from,
          to: start + time[0].length,
          valueFrom: start,
          valueTo: start + time[1].length,
          style: 'reminder',
        })
      continue
    }
    const priority = prioritySymbols.get(sign[1])
    if (priority) {
      fields.push({
        key: 'priority',
        value: priority,
        from,
        to: start,
        valueFrom: from,
        valueTo: start,
        style: 'emoji',
      })
      continue
    }
    const key = emojiKeys.get(sign[1])
    if (!key) continue
    const limit = Math.min(end, boundaries[i + 1]?.index ?? end, wrapped[wrapper]?.from ?? end)
    let input = masked.slice(start, limit)
    if (key === 'recurring') input = input.replace(/^[ \t]+|[ \t]+$/g, '')
    const parsed =
      key === 'recurring'
        ? input && [input, input]
        : (key === 'reminder'
            ? clock
            : key === 'id'
              ? ids
              : key === 'dependsOn'
                ? dependencies
                : key === 'onCompletion'
                  ? completion
                  : dates
          ).exec(input)
    if (!parsed) continue
    const valueFrom =
      key === 'recurring'
        ? start + masked.slice(start, limit).indexOf(input)
        : start + parsed[0].length - parsed[1].length
    const valueTo = valueFrom + parsed[1].length
    const value = normalized(key, parsed[1])
    if (value !== undefined)
      fields.push({ key, value, from, to: valueTo, valueFrom, valueTo, style: 'emoji' })
  }
  for (const field of wrapped) {
    const name = field.key.toLowerCase()
    if (!Object.hasOwn(aliases, name)) continue
    const key = aliases[name]
    const value = normalized(key, field.value)
    fields.push({
      ...field,
      key,
      value: value ?? field.value,
      style: 'dataview',
      invalid: value === undefined,
    })
  }
  fields.sort((a, b) => a.from - b.from)
  return { fields, block, masked }
}

export function taskFields(raw: string): TaskField[] {
  const fields: TaskField[] = []
  for (const { key, from, to, value, invalid } of taskSyntax(raw).fields) {
    if (!invalid) fields.push({ key, from, to, value })
  }
  return fields
}

export function taskTags(masked: string): string[] {
  const tags: string[] = []
  for (const match of masked.matchAll(TAG)) tags.push(match[1])
  return tags
}

function removalStart(raw: string, from: number, to: number): number {
  // Prefer absorbing the gap on the left. When the following character is
  // prose rather than whitespace, keep that gap as its word separator.
  return to === raw.length || /[ \t]/.test(raw[to]) ? trimHorizontal(raw, 0, from) : from
}

function fieldText(key: FieldKey, value: string, dataview: boolean): string {
  if (dataview) return `[${dvNames[key] ?? key}:: ${value}]`
  if (key === 'priority')
    return [...prioritySymbols].find(([, level]) => level === value)?.[0] ?? ''
  return `${emoji[key]} ${key === 'reminder' ? value.replace('T', ' ') : value}`
}

export type FieldPatch = Partial<Record<FieldKey, string>>

// Replace only the value of an existing field. Insert before a Markdown
// block ID and trailing whitespace; never reserialize the rest of the line.
export function patchTaskFields(raw: string, patch: FieldPatch, removeBlock = false): string {
  const changes = Object.entries(patch) as [FieldKey, string | undefined][]
  if (!removeBlock && changes.every(([, value]) => value === undefined)) return raw
  const { fields, block } = taskSyntax(raw)
  const dataview = fields.some((field) => field.style === 'dataview')
  const edits: { from: number; to: number; text: string }[] = []
  const existing = new Set<FieldKey>()
  for (const field of fields) {
    const { key, value, from, to, valueFrom, valueTo, style } = field
    existing.add(key)
    const next = patch[key]
    if (next === undefined) continue
    if (!next || (key === 'priority' && next === 'none')) {
      edits.push({ from: removalStart(raw, from, to), to, text: '' })
    } else if (field.invalid || next !== value) {
      let text = next
      if (key === 'priority' && style === 'emoji') {
        text = fieldText(key, next, false) + (raw[to - 1] === '\ufe0f' ? '\ufe0f' : '')
      } else if (key === 'reminder') {
        const separator = /[ \t]+/.exec(raw.slice(valueFrom, valueTo))?.[0]
        if (separator) text = next.replace('T', separator)
      }
      edits.push({ from: valueFrom, to: valueTo, text })
    }
  }
  if (removeBlock && block) edits.push({ from: block.from, to: block.to, text: '' })
  const added: string[] = []
  for (const [key, value] of changes) {
    if (value && !(key === 'priority' && value === 'none') && !existing.has(key)) {
      added.push(fieldText(key, value, dataview))
    }
  }
  if (!edits.length && !added.length) return raw
  // Ranges are already sorted by source order, including a removed block ID.
  let end = 0
  let result = ''
  const insertion = block?.from ?? trimHorizontal(raw, 0, raw.length)
  for (const edit of edits) {
    result += raw.slice(end, edit.from) + edit.text
    end = edit.to
  }
  if (!added.length) return result + raw.slice(end)
  result += raw.slice(end, insertion)
  return `${result}${result ? ' ' : ''}${added.join(' ')}${raw.slice(Math.max(end, insertion))}`
}

export function taskDescription(raw: string, { fields, block }: TaskSyntax): string {
  let start = 0
  let description = ''
  for (const field of fields) {
    if (field.invalid) continue
    description += raw.slice(start, removalStart(raw, field.from, field.to))
    start = field.to
  }
  return (description + raw.slice(start, block?.from)).trim()
}
