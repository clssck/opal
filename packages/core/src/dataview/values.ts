import { DateTime, type Duration, Settings } from 'luxon'
import { linkSeparator } from '../markdownLines'
import { parseTaskMeta, statusFromChar, statusToChar } from '../tasks'
import type { DvListItem, DvPage, DvTaskResult } from './types'
import { type DataObject, Link, type Literal, Values } from './vendor/data-model/value'
import { EXPRESSION } from './vendor/expression/parse'
import { canonicalizeVarName } from './vendor/util/normalize'

export interface IndexedTask {
  task: DvTaskResult['task']
  data: DataObject
  parent?: IndexedTask
  byLine: ReadonlyMap<number, IndexedTask>
}

export interface FileData {
  file: DataObject
  tasks: Map<number, IndexedTask>
}

type Resolve = (link: Link) => Link

export function inferOutlink(target: string, display?: string): Link {
  if (!target.includes('\\#')) return Link.infer(target, false, display)
  const fragment = linkSeparator(target, '#')
  if (fragment < 0) return Link.file(target.replaceAll('\\#', '#'), false, display)
  return Link.infer(target.slice(fragment), false, display).withPath(
    target.slice(0, fragment).replaceAll('\\#', '#'),
  )
}

// Quoted YAML strings stay strings unless they encode a date, duration or
// wikilink. Inline annotations also support raw numbers and comma lists.
function parseYamlText(value: string): DateTime | Duration | Link | null {
  if (/^\d{4}-\d{2}/.test(value)) {
    const date = EXPRESSION.date.parse(value)
    if (date.status) return date.value
  }
  if (/^-?\d/.test(value) && /[a-z]/i.test(value)) {
    const duration = EXPRESSION.duration.parse(value)
    if (duration.status) return duration.value
  }
  if (/^!?\[\[/.test(value)) {
    const link = EXPRESSION.embedLink.parse(value)
    if (link.status) return link.value
  }
  return null
}

// Each vault edit builds a new snapshot, but the same frontmatter dates and links
// recur. Luxon values are immutable; dates depend on the default zone at parse time.
const parsedText = new Map<string, DateTime | Duration | Link | null>()
const PARSED_TEXT_LIMIT = 4096
let parsedZone = Settings.defaultZone
let parsedZoneName = parsedZone.name
let parsedLocale = Settings.defaultLocale
let revision = 0

// Luxon's system zone keeps its identity when the OS changes time zones.
// Read its effective name once per query, not for each field or page.
export function dateRevision(): number {
  const zone = Settings.defaultZone
  const name = zone.name
  if (zone !== parsedZone || name !== parsedZoneName || Settings.defaultLocale !== parsedLocale) {
    parsedText.clear()
    parsedZone = zone
    parsedZoneName = name
    parsedLocale = Settings.defaultLocale
    revision++
  }
  return revision
}

function cachedYamlText(value: string): DateTime | Duration | Link | null {
  // A scalar may contain an entire multiline document. Don't retain large values.
  if (value.length > 512) return parseYamlText(value)
  let parsed = parsedText.get(value)
  if (parsed === undefined) {
    parsed = parseYamlText(value)
    if (parsedText.size >= PARSED_TEXT_LIMIT) parsedText.clear()
    parsedText.set(value, parsed)
  }
  return parsed
}

function fromYaml(value: unknown, resolve: Resolve): Literal {
  if (value == null || typeof value === 'boolean' || typeof value === 'number') return value ?? null
  if (typeof value === 'string') {
    if (!/^(?:-?\d|!?\[\[)/.test(value)) return value
    const parsed = cachedYamlText(value)
    // A resolved link may be returned as-is, so never hand out the shared parse result.
    if (parsed instanceof Link) return resolve(parsed.withPath(parsed.path))
    return parsed ?? value
  }
  if (value instanceof Date) return DateTime.fromJSDate(value)
  if (Array.isArray(value)) return value.map((item) => fromYaml(item, resolve))
  const data = Object.create(null) as DataObject
  if (typeof value === 'object')
    for (const [key, child] of Object.entries(value)) data[key] = fromYaml(child, resolve)
  return data
}

export function fromInline(value: string, resolve: Resolve): Literal {
  const text = value.trim()
  if (!text || text === 'null') return null
  // Only a complete DQL number can bypass the date, duration and list parsers.
  if (/^-?[0-9]+(?:\.[0-9]+)?$/.test(text)) return Number.parseFloat(text)
  const parsed = EXPRESSION.inlineField.parse(text)
  if (!parsed.status) return text
  const literal = parsed.value
  if (Values.isLink(literal)) return resolve(literal)
  if (Array.isArray(literal))
    return literal.map((item) => (Values.isLink(item) ? resolve(item) : item))
  return literal
}

function fields(
  raw: Record<string, unknown>,
  inline: DvPage['inline'],
  resolve: Resolve,
  frontmatter?: DvPage['frontmatter'],
): DataObject {
  const result = Object.create(null) as DataObject
  // The legacy fields map contains the last raw inline value, not the
  // original YAML value. A YAML list counts as one value in a repeated field.
  for (const [key, value] of Object.entries(frontmatter ?? raw))
    result[key] = fromYaml(value, resolve)
  if (inline)
    for (const [key, values] of Object.entries(inline)) {
      const repeated = frontmatter && Object.hasOwn(frontmatter, key)
      const typed =
        repeated || values.length !== 1
          ? values.map((value) => fromInline(value, resolve))
          : fromInline(values[0], resolve)
      if (repeated && Array.isArray(typed)) typed.unshift(result[key])
      result[key] = typed
      const folded = key.toLowerCase()
      if (!frontmatter || !Object.hasOwn(frontmatter, folded)) result[folded] = typed
    }
  for (const key of Object.keys(result)) {
    const canonical = canonicalizeVarName(key)
    if (canonical && !Object.hasOwn(result, canonical)) result[canonical] = result[key]
  }
  return result
}

// The CSV snapshot keeps literal cell text (including leading zeros). Apply
// Papa's dynamic typing at the DQL boundary, then the normal date/link rules.
export function csvFields(row: Record<string, string>, resolve: Resolve): DataObject {
  const values = Object.create(null) as Record<string, unknown>
  for (const [key, raw] of Object.entries(row)) {
    if (raw === '') values[key] = null
    else if (raw === 'true' || raw === 'TRUE') values[key] = true
    else if (raw === 'false' || raw === 'FALSE') values[key] = false
    else if (
      /^\s*-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?\s*$/.test(raw) &&
      Math.abs(Number(raw)) < 2 ** 53
    )
      values[key] = Number(raw)
    else values[key] = raw
  }
  return fields(values, undefined, resolve)
}

function extractDate(text: string): DateTime | undefined {
  const match = /\d{4}-\d{2}-\d{2}|\d{8}/.exec(text)
  if (!match) return undefined
  const date = DateTime.fromISO(match[0])
  return date.isValid ? date : undefined
}

function dayOf(name: string, data: DataObject): DateTime | null {
  for (const key of ['date', 'day']) {
    const value = Array.isArray(data[key]) ? data[key][0] : data[key]
    if (Values.isDate(value)) return value
    if (Values.isLink(value)) {
      const date =
        extractDate(value.path) ??
        extractDate(value.subpath ?? '') ??
        extractDate(value.display ?? '')
      if (date?.isValid) return date
    }
  }
  const date = extractDate(name)
  return date?.isValid ? date : null
}

function tagged(tag: string): string {
  return tag.startsWith('#') ? tag : `#${tag}`
}

function listData(
  page: DvPage,
  resolve: Resolve,
): { lists: DataObject[]; tasks: Map<number, IndexedTask> } {
  const tasks = new Map<number, IndexedTask>()
  const lists: DataObject[] = []
  const byLine = new Map<number, DataObject>()
  const originals = new Map(page.tasks.map((task) => [task.line, task]))
  const items: DvListItem[] =
    page.lists ??
    page.tasks.map((task) => ({
      symbol: '-',
      text: task.raw,
      line: task.line,
      lineCount: 1,
      tags: task.tags,
      status: task.marker ?? statusToChar(task.status),
      section: task.heading,
      parent: task.parent,
      blockId: task.blockLink?.slice(1),
    }))
  let first = 0
  let previous = -2
  for (const item of items) {
    if (item.line > previous + 1 && item.parent === undefined) first = item.line
    previous = item.line + item.lineCount - 1
    const section = item.section ? Link.header(page.path, item.section) : Link.file(page.path)
    const children: DataObject[] = []
    const original = originals.get(item.line)
    const isTask = item.status !== undefined
    const attributes = fields({}, item.inline, resolve)
    const data: DataObject = {
      ...attributes,
      symbol: item.symbol,
      link: item.blockId ? Link.block(page.path, item.blockId) : section,
      section,
      header: section,
      path: page.path,
      line: item.line,
      lineCount: item.lineCount,
      list: first,
      text: item.text,
      tags: item.tags.map(tagged),
      task: isTask,
      real: isTask,
      annotated: !!item.inline,
      outlinks:
        item.outlinks?.map(({ target, display }) => resolve(inferOutlink(target, display))) ?? [],
      children,
      subtasks: children,
    }
    if (item.blockId) data.blockId = item.blockId
    if (item.position)
      data.position = { start: { ...item.position.start }, end: { ...item.position.end } }
    if (item.parent !== undefined) {
      data.parent = item.parent
      const parent = byLine.get(item.parent)
      if (parent && Array.isArray(parent.children)) parent.children.push(data)
    }
    byLine.set(item.line, data)
    lists.push(data)
    if (item.status === undefined) continue
    const marker = item.status
    const raw = item.raw ?? original?.raw ?? item.text.split('\n', 1)[0]
    const task = original ?? {
      path: page.path,
      line: item.line,
      raw,
      status: statusFromChar(marker),
      checked: /^x$/i.test(marker),
      ...parseTaskMeta(raw),
    }
    // Dataview checks every nonblank status; only x/X means completed.
    const snapshot: DvTaskResult['task'] = {
      ...task,
      marker,
      checked: marker !== ' ' && marker !== '',
    }
    if (item.lineCount > 1) snapshot.text = parseTaskMeta(item.text).text
    data.status = marker
    data.checked = snapshot.checked
    data.completed = marker.toLowerCase() === 'x'
    data.fullyCompleted = data.completed
    data.priority ??= task.priority
    data.raw = raw
    data.recurring ??= task.recurring ?? null
    for (const key of [
      'created',
      'due',
      'done',
      'start',
      'scheduled',
      'cancelled',
      'reminder',
    ] as const) {
      const date = task[key]
      if (date) data[key] ??= fromYaml(date, resolve)
    }
    data.id ??= task.id ?? null
    data.dependsOn ??= task.dependsOn ?? null
    data.onCompletion ??= task.onCompletion ?? null
    data.completion ??= attributes.completed ?? data.done ?? data.comptime ?? data.compday ?? null
    data.created ??= data.ctime ?? data.cday ?? null
    data.due ??= data.duetime ?? data.dueday ?? null
    let parentLine = item.parent
    while (parentLine !== undefined && !tasks.has(parentLine)) {
      const up = byLine.get(parentLine)?.parent
      parentLine = typeof up === 'number' && up < parentLine ? up : undefined
    }
    const parent = parentLine === undefined ? undefined : tasks.get(parentLine)
    const record: IndexedTask = { task: snapshot, data, byLine: tasks, parent }
    tasks.set(item.line, record)
  }
  for (let i = lists.length - 1; i >= 0; i--) {
    const entry = lists[i]
    if (entry.task && !entry.fullyCompleted) {
      const parent = tasks.get(entry.line as number)?.parent
      if (parent) parent.data.fullyCompleted = false
    }
  }
  return { lists, tasks }
}

export function pageFields(page: DvPage, resolve: Resolve): DataObject {
  return fields(page.fields, page.inline, resolve, page.frontmatter)
}

export function serializeFile(
  page: DvPage,
  data: DataObject,
  outlinks: Link[],
  inlinks: Link[],
  resolve: Resolve,
): FileData {
  const etags = page.tags.map(tagged)
  const tags = new Set<string>()
  for (const tag of etags) {
    for (let i = tag.indexOf('/'); i >= 0; i = tag.indexOf('/', i + 1))
      if (i > 1) tags.add(tag.slice(0, i))
    tags.add(tag)
  }
  const aliases = data.aliases ?? data.alias
  const ctime = page.ctime === undefined ? null : DateTime.fromMillis(page.ctime)
  const mtime = page.mtime === undefined ? null : DateTime.fromMillis(page.mtime)
  const { lists, tasks } = listData(page, resolve)
  const file: DataObject = {
    path: page.path,
    name: page.name,
    folder: page.folder,
    ext: page.path.slice(page.path.lastIndexOf('.') + 1),
    link: Link.file(page.path),
    inlinks,
    outlinks,
    tags: [...tags],
    etags,
    aliases: Array.isArray(aliases)
      ? aliases
      : typeof aliases === 'string'
        ? aliases.split(',').map((s) => s.trim())
        : [],
    day: dayOf(page.name, data),
    ctime,
    mtime,
    cday: ctime?.startOf('day') ?? null,
    mday: mtime?.startOf('day') ?? null,
    size: page.size ?? null,
    starred: page.starred ?? false,
    frontmatter: fromYaml(page.frontmatter ?? {}, resolve),
    fields: data,
    lists,
    tasks: Array.from(tasks.values(), (t) => t.data),
  }
  return { file, tasks }
}
