import { DateTime } from 'luxon'

export interface TemplateSettings {
  folder: string
  rules: { folder: string; template: string }[]
}

// Treat paths from persisted settings as untrusted. Never normalize a traversal
// into a different note, or allow rules to read hidden vault configuration.
function vaultPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    !/^[a-z][a-z\d+.-]*:|[\\\p{Cc}]/iu.test(path) &&
    path.split('/').every((part) => part.trim() && !part.startsWith('.') && part !== 'node_modules')
  )
}

function markdown(path: unknown): path is string {
  return typeof path === 'string' && /\.md$/i.test(path) && vaultPath(path)
}

function inside(path: string, folder: string): boolean {
  return folder === '' || path.startsWith(`${folder}/`)
}

export function readTemplateSettings(value: unknown): TemplateSettings {
  const settings: TemplateSettings = { folder: 'Templates', rules: [] }
  if (!value || typeof value !== 'object') return settings
  if ('folder' in value && vaultPath(value.folder)) settings.folder = value.folder
  if (!('rules' in value) || !Array.isArray(value.rules)) return settings

  const entries: unknown[] = value.rules
  const seen = new Set<string>()
  for (const rule of entries) {
    if (!rule || typeof rule !== 'object' || !('folder' in rule) || !('template' in rule)) continue
    const { folder, template } = rule
    if (
      folder !== '' &&
      (!vaultPath(folder) || inside(folder, settings.folder) || folder === settings.folder)
    )
      continue
    if (!markdown(template) || !inside(template, settings.folder) || seen.has(folder)) continue
    seen.add(folder)
    settings.rules.push({ folder, template })
  }
  return settings
}

export function templateFor(path: string, settings: TemplateSettings): string | undefined {
  if (!markdown(path) || !vaultPath(settings.folder) || inside(path, settings.folder)) return
  let match: TemplateSettings['rules'][number] | undefined
  for (const rule of settings.rules) {
    if (match && rule.folder.length <= match.folder.length) continue
    if (
      inside(path, rule.folder) &&
      inside(rule.template, settings.folder) &&
      markdown(rule.template)
    ) {
      match = rule
    }
  }
  return match?.template
}

export function templateFiles(paths: readonly string[], settings: TemplateSettings): string[] {
  if (!vaultPath(settings.folder)) return []
  return paths
    .filter((path) => inside(path, settings.folder) && markdown(path))
    .sort((a, b) => a.localeCompare(b))
}

export function movedTemplates(
  settings: TemplateSettings,
  from: string,
  to: string,
): TemplateSettings {
  if (from === to || !vaultPath(from) || !vaultPath(to)) return settings
  const affected = (path: string) => path === from || inside(path, from)
  if (
    !affected(settings.folder) &&
    !settings.rules.some((rule) => affected(rule.folder) || affected(rule.template))
  ) {
    return settings
  }

  const move = (path: string) => (affected(path) ? to + path.slice(from.length) : path)
  // Revalidate after a move: a template can leave the library or lose its .md extension.
  return readTemplateSettings({
    folder: move(settings.folder),
    rules: settings.rules.map(({ folder, template }) => ({
      folder: move(folder),
      template: move(template),
    })),
  })
}

export interface TemplateContext {
  path: string
  selection?: string
  now?: Date
}

export type TemplatePrompt = (label: string, initial: string) => Promise<string | null>

// Map only known Moment tokens. In particular Moment's D means day of month,
// whereas Luxon's D is a localized date. Brackets and backslashes quote literals.
const dateFormats: Record<string, string> = {
  YYYY: 'yyyy',
  YY: 'yy',
  Q: 'q',
  MMMM: 'MMMM',
  MMM: 'MMM',
  MM: 'MM',
  M: 'M',
  DDDD: 'ooo',
  DDD: 'o',
  DD: 'dd',
  D: 'd',
  dddd: 'cccc',
  ddd: 'ccc',
  E: 'c',
  GGGG: 'kkkk',
  WW: 'WW',
  W: 'W',
  HH: 'HH',
  H: 'H',
  hh: 'hh',
  h: 'h',
  mm: 'mm',
  m: 'm',
  ss: 'ss',
  s: 's',
  SSS: 'SSS',
  A: 'a',
  ZZ: 'ZZZ',
  Z: 'ZZ',
  X: 'X',
  x: 'x',
}
const dateTokens = new RegExp(
  String.raw`\[[^[\]]*\]|\\.|` +
    [...Object.keys(dateFormats), 'Do', 'dd', 'd', 'a']
      .sort((a, b) => b.length - a.length)
      .join('|'),
  'g',
)

function formatDate(date: DateTime, format: string): string {
  if (!date.isValid) throw new Error('Choose a valid date for the template.')
  return format.replace(dateTokens, (token) => {
    if (token.startsWith('[')) return token.slice(1, -1)
    if (token.startsWith('\\')) return token.slice(1)
    if (token === 'd') return String(date.weekday % 7)
    if (token === 'dd') return date.toFormat('ccc').slice(0, 2)
    if (token === 'a') return date.toFormat('a').toLowerCase()
    if (token === 'Do') {
      const day = date.day
      const suffix = day >= 11 && day <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][day % 10] || 'th'
      return `${day}${suffix}`
    }
    return date.toFormat(dateFormats[token])
  })
}

// Match a placeholder as a unit, including braces in prompt defaults and date
// literals. An incomplete placeholder does not consume subsequent lines.
function* placeholders(source: string): Generator<[start: number, close: number]> {
  const formatHeader = /\s*(?:date|time)\s*:/y
  const formatParts = /\[[^[\]\r\n]*\]|\\[^\r\n]|\{\{|\}\}|[\r\n]/g
  const parts = /\{\{|\}\}|[\r\n]/g
  let cursor = 0
  while (true) {
    const start = source.indexOf('{{', cursor)
    if (start < 0) return
    formatHeader.lastIndex = start + 2
    const scan = formatHeader.test(source) ? formatParts : parts
    scan.lastIndex = start + 2
    let depth = 1
    let match = scan.exec(source)
    while (match) {
      if (match[0] === '\r' || match[0] === '\n') break
      if (match[0] === '{{') depth++
      else if (match[0] === '}}' && --depth === 0) {
        yield [start, match.index]
        break
      }
      match = scan.exec(source)
    }
    if (!match) return
    cursor = scan.lastIndex
  }
}

export async function renderTemplate(
  source: string,
  { path, selection = '', now }: TemplateContext,
  prompt: TemplatePrompt,
): Promise<string | null> {
  if (!markdown(path)) throw new Error('Choose a Markdown note inside the vault to use a template.')
  const slash = path.lastIndexOf('/')
  let answers: Map<string, string> | undefined
  let date: DateTime | undefined
  let result = ''
  let cursor = 0
  // Scan the source only. Prompt answers, note names and selections are data,
  // never more template syntax or replacement patterns.
  for (const [open, close] of placeholders(source)) {
    const token = source.slice(open + 2, close).trim()
    const colon = token.indexOf(':')
    const name = colon < 0 ? token : token.slice(0, colon).trim()
    const takesArgument = name === 'date' || name === 'time' || name === 'prompt'
    if (
      !takesArgument &&
      token !== 'title' &&
      token !== 'folder' &&
      token !== 'path' &&
      token !== 'selection'
    ) {
      continue
    }

    let start = open
    while (start > cursor && source[start - 1] === '\\') start--
    const escapes = open - start
    result += source.slice(cursor, start) + '\\'.repeat(Math.floor(escapes / 2))
    cursor = close + 2
    if (escapes % 2) {
      result += source.slice(open, cursor)
      continue
    }

    if (token === 'title') result += path.slice(slash + 1, -3)
    else if (token === 'folder') result += slash < 0 ? '' : path.slice(0, slash)
    else if (token === 'path') result += path
    else if (token === 'selection') result += selection
    else {
      const argument = colon < 0 ? '' : token.slice(colon + 1).trim()
      if (name === 'date' || name === 'time') {
        date ??= now ? DateTime.fromJSDate(now) : DateTime.local()
        result += formatDate(date, argument || (name === 'date' ? 'YYYY-MM-DD' : 'HH:mm'))
      } else {
        const divider = argument.indexOf('|')
        const label = (divider < 0 ? argument : argument.slice(0, divider)).trim()
        if (!label) throw new Error('Add a prompt label, for example {{prompt:Owner|Me}}.')
        const initial = divider < 0 ? '' : argument.slice(divider + 1).trim()
        answers ??= new Map()
        let answer = answers.get(label)
        if (answer === undefined) {
          const value = await prompt(label, initial)
          if (value === null) return null
          answers.set(label, value)
          answer = value
        }
        result += answer
      }
    }
  }
  return result + source.slice(cursor)
}
