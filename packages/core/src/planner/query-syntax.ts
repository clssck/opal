import type { TaskItem } from '../tasks'

export type Predicate = (task: TaskItem) => boolean
export interface Filter {
  matches: Predicate
  description: string
}

export interface QueryOptions {
  presets?: Readonly<Record<string, string>>
  globalQuery?: string
  candidate?: Predicate
}

export const layoutElements: Readonly<Record<string, true>> = {
  id: true,
  'depends on': true,
  priority: true,
  'cancelled date': true,
  'created date': true,
  'start date': true,
  'scheduled date': true,
  'due date': true,
  'done date': true,
  'reminder date': true,
  'recurrence rule': true,
  'on completion': true,
  tags: true,
  toolbar: true,
  tree: true,
  'edit button': true,
  'postpone button': true,
  backlink: true,
  'nested backlink': true,
  urgency: true,
  'task count': true,
  'group count': true,
}

const presets: Readonly<Record<string, string>> = {
  this_file: 'path includes {{query.file.path}}',
  this_folder: 'folder includes {{query.file.folder}}',
  this_folder_only: 'folder is {{query.file.folder}}',
  this_root: 'root includes {{query.file.root}}',
  hide_date_fields:
    'hide due date\nhide scheduled date\nhide start date\nhide created date\nhide done date\nhide cancelled date',
  hide_non_date_fields:
    'hide id\nhide depends on\nhide recurrence rule\nhide on completion\nhide priority',
  hide_query_elements:
    'hide toolbar\nhide postpone button\nhide edit button\nhide backlink\nhide task count',
  hide_everything:
    'preset hide_date_fields\npreset hide_non_date_fields\npreset hide_query_elements',
}

export interface FileParts {
  path: string
  pathWithoutExtension: string
  root: string
  folder: string
  filename: string
  filenameWithoutExtension: string
}

export function fileParts(path: string): FileParts {
  const first = path.indexOf('/')
  const last = path.lastIndexOf('/')
  const filename = path.slice(last + 1)
  return {
    path,
    pathWithoutExtension: path.replace(/\.md$/i, ''),
    root: first < 0 ? '/' : path.slice(0, first + 1),
    folder: last < 0 ? '/' : path.slice(0, last + 1),
    filename,
    filenameWithoutExtension: filename.replace(/\.md$/i, ''),
  }
}

interface Instruction {
  line: string
  origin: string
}
const maxExpandedLength = 256_000

function* logicalLines(source: string): Generator<string> {
  let pending = ''
  const physical = source.split(/\r\n?|\n/)
  for (let i = 0; i < physical.length; i++) {
    const raw = physical[i]
    if (pending && !raw && i === physical.length - 1) break
    const line = raw.trim()
    if (!pending && (!line || line.startsWith('#'))) continue
    if (raw.endsWith('\\\\')) {
      yield pending + line.slice(0, -1)
    } else if (raw.endsWith('\\')) {
      pending += `${line.slice(0, -1).trimEnd()} `
      continue
    } else {
      yield (pending + line).trim()
    }
    pending = ''
  }
  if (pending) throw new Error(`Tasks query: Missing line after continuation\n${pending.trim()}`)
}

export function instructions(
  source: string,
  today: string,
  path: string,
  properties?: Readonly<Record<string, unknown>>,
  options?: QueryOptions,
): Instruction[] {
  const file = fileParts(path)
  const ownProperty = (key: string) =>
    properties && Object.hasOwn(properties, key) ? properties[key] : undefined
  const fileDefaults: string[] = []
  if (ownProperty('TQ_explain') === true) fileDefaults.push('explain')
  const short = ownProperty('TQ_short_mode')
  if (typeof short === 'boolean') fileDefaults.push(short ? 'short mode' : 'full mode')
  for (const element of Object.keys(layoutElements)) {
    const value = ownProperty(`TQ_show_${element.replaceAll(' ', '_')}`)
    if (typeof value === 'boolean') fileDefaults.push(`${value ? 'show' : 'hide'} ${element}`)
  }
  const extra = ownProperty('TQ_extra_instructions')
  if (typeof extra === 'string') fileDefaults.push(extra)

  const active = new Set<string>()
  let expandedLength = 0
  function withPreset<T>(name: string, use: (text: string) => T): T {
    const custom = options?.presets
    const preset =
      custom && Object.hasOwn(custom, name)
        ? custom[name]
        : Object.hasOwn(presets, name)
          ? presets[name]
          : undefined
    if (preset === undefined) throw new Error(`Cannot find preset "${name}"`)
    if (active.has(name)) throw new Error(`Circular preset: ${[...active, name].join(' => ')}`)
    if (active.size >= 64) throw new Error('Too many nested presets')
    active.add(name)
    try {
      return use(preset)
    } finally {
      active.delete(name)
    }
  }

  function substitute(text: string): string {
    expandedLength += text.length
    if (expandedLength > maxExpandedLength) throw new Error('Expanded query is too long')
    return text.replace(
      /\{\{\{([^{}]*?)\}\}\}|\{\{(![^]*?|[^{}]*?)\}\}/g,
      (_match, raw: string | undefined, escaped: string | undefined) => {
        const name = (raw ?? escaped ?? '').trim()
        if (name.startsWith('!')) return ''
        if (name.startsWith('preset.')) return withPreset(name.slice(7), substitute)
        if (name === 'today' || name === 'now') return today
        const key = name.startsWith('query.file.') ? name.slice(11) : ''
        if (Object.hasOwn(file, key)) {
          if (!path) throw new Error(`No query file available for ${name}`)
          return file[key as keyof typeof file]
        }
        const access = /^(hasProperty|property)\(\s*(['"])(.*?)\2\s*\)$/.exec(key)
        if (access) {
          if (access[1] === 'hasProperty')
            return String(Boolean(properties && Object.hasOwn(properties, access[3])))
          const value = ownProperty(access[3])
          if (value == null) return ''
          if (typeof value === 'object')
            return Array.isArray(value) ? value.join(',') : JSON.stringify(value)
          return String(value)
        }
        throw new Error(`Unknown placeholder: ${name}`)
      },
    )
  }

  function expand(text: string, result: Instruction[], originOverride?: string, depth = 0) {
    if (depth > 64) throw new Error('Tasks query: Too many nested expansions')
    for (const raw of logicalLines(text)) {
      const origin = originOverride ?? raw
      try {
        const line = substitute(raw).trim()
        const preset = /^preset\s+(\S+)$/i.exec(line)
        if (preset) {
          withPreset(preset[1], (value) => expand(value, result, origin, depth + 1))
        } else if (line.includes('\n') || line.includes('\r')) {
          expand(line, result, origin, depth + 1)
        } else if (line && !line.startsWith('#')) {
          if (/\{\{[^}]*$/.test(line)) throw new Error('Unclosed placeholder')
          expandedLength += line.length
          if (expandedLength > maxExpandedLength) throw new Error('Expanded query is too long')
          result.push({ line, origin })
        }
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('Tasks query:')) throw error
        throw new Error(
          `Tasks query: ${error instanceof Error ? error.message : String(error)}\n${origin}`,
        )
      }
    }
  }

  const body: Instruction[] = []
  for (const setting of fileDefaults) expand(setting, body)
  expand(source, body)
  if (!options?.globalQuery || body.some(({ line }) => /^ignore\s+global\s+query$/i.test(line)))
    return body
  const global: Instruction[] = []
  expand(options.globalQuery, global)
  return global.concat(body)
}

const delims: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}', '"': '"' }
type Operator = 'AND' | 'OR' | 'XOR'
const tiers: readonly Operator[] = ['OR', 'AND', 'XOR']

/** Only pass leaves to the static filter compiler; there is no executable expression path. */
export function booleanFilter(line: string, atom: (source: string) => Filter): Filter {
  const first = line.replace(/^(?:NOT\b\s*)+/, '')[0]
  if (!first || !Object.hasOwn(delims, first)) return atom(line)
  const close = delims[first]
  let offset = 0
  const malformed = (reason: string): never => {
    throw new Error(`Malformed Boolean filter: ${reason} at column ${offset + 1}`)
  }
  function skip() {
    while (offset < line.length && /\s/.test(line[offset])) offset++
  }
  function word(value: string) {
    skip()
    if (!line.startsWith(value, offset) || /[\p{L}\p{N}_]/u.test(line[offset + value.length] ?? ''))
      return false
    offset += value.length
    return true
  }
  function primary(depth: number): Filter {
    if (depth > 256) malformed('too many nested groups')
    let negated = false
    while (word('NOT')) negated = !negated
    if (line[offset] !== first) malformed(`expected '${first}'`)
    offset++
    skip()
    let result: Filter
    if (first !== close && (line[offset] === first || /^NOT\b/.test(line.slice(offset)))) {
      result = chain(0, depth + 1)
    } else {
      const start = offset
      // A regex may legitimately contain the active delimiter, even unescaped
      // (for example `(description regex matches /a(b|c)/)` or `[... /[01]/]`).
      const regexStart = /^[\w. ]+?\s+regex (?:matches|does not match)\s+\//i.exec(
        line.slice(start),
      )
      if (regexStart) {
        offset = start + regexStart[0].length
        for (; offset < line.length; offset++) {
          if (line[offset] === '\\') offset++
          else if (line[offset] === '/') {
            let end = offset + 1
            while (/[a-z]/i.test(line[end] ?? '')) end++
            while (/\s/.test(line[end] ?? '')) end++
            if (line[end] === close) {
              offset = end
              break
            }
          }
        }
      } else {
        // A delimiter followed by ordinary text is part of the operand.
        // Fall back to the first one so malformed instructions report their tail.
        const firstClose = line.indexOf(close, start)
        offset = firstClose
        while (offset >= 0) {
          const rest = line.slice(offset + 1).trimStart()
          if (!rest || rest.startsWith(close) || /^(AND|OR|XOR)\b/i.test(rest)) break
          offset = line.indexOf(close, offset + 1)
        }
        if (offset < 0) offset = firstClose
      }
      if (offset < start || offset >= line.length) malformed(`missing '${close}'`)
      const filter = line.slice(start, offset).trim()
      if (!filter) malformed('empty operand')
      result = atom(filter)
    }
    skip()
    if (line[offset] !== close) malformed(`expected '${close}'`)
    offset++
    if (!negated) return result
    const { matches, description } = result
    return { matches: (task) => !matches(task), description: `NOT (${description})` }
  }
  function chain(tier: number, depth: number): Filter {
    if (tier === tiers.length) return primary(depth)
    const operator = tiers[tier]
    const lhs = chain(tier + 1, depth)
    if (!word(operator)) return lhs
    const terms = [lhs]
    do {
      terms.push(chain(tier + 1, depth))
    } while (word(operator))
    return {
      matches:
        operator === 'AND'
          ? (task) => terms.every((term) => term.matches(task))
          : operator === 'OR'
            ? (task) => terms.some((term) => term.matches(task))
            : (task) => terms.reduce((parity, term) => parity !== term.matches(task), false),
      description: terms.map((term) => `(${term.description})`).join(` ${operator} `),
    }
  }
  const result = chain(0, 0)
  skip()
  if (offset !== line.length)
    malformed('expected an uppercase AND, OR or XOR operator or end of line')
  return result
}
