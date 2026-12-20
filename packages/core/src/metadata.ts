import { load as parseYaml } from 'js-yaml'
import Papa from 'papaparse'
import type { DvListItem, DvPage } from './dataview'
import { splitFrontmatter } from './frontmatter'
import { forEachMarkdownLine, maskInlineCode } from './markdownLines'
import { parseTaskLine, type TaskItem } from './tasks'

export interface Frontmatter {
  data: Record<string, unknown> | null
  body: string
  /** Lines consumed by the frontmatter block, so body line numbers stay absolute. */
  lineOffset: number
}

// YAML aliases can turn a small header into a cyclic or exponentially large
// tree when SQLite serializes it. Bound the expanded size, not just alias count.
function normalizeMapping(value: unknown, sourceLength: number): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  let remaining = Math.max(65536, sourceLength * 16)
  function visit(node: Record<string, unknown>, depth: number): boolean {
    if (depth > 100) return false
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue
      const child = node[key]
      remaining -= 1 + key.length + (typeof child === 'string' ? child.length : 0)
      if (remaining < 0) return false
      if (
        child &&
        typeof child === 'object' &&
        !visit(child as Record<string, unknown>, depth + 1)
      ) {
        return false
      }
      // Match the index's JSON serialization on both hosts.
      if (typeof child === 'number') {
        if (!Number.isFinite(child)) node[key] = null
        else if (Object.is(child, -0)) node[key] = 0
      }
    }
    return true
  }
  return visit(value as Record<string, unknown>, 0)
}

export function parseFrontmatter(content: string): Frontmatter {
  const { yaml, body, lineOffset } = splitFrontmatter(content)
  let data: Record<string, unknown> | null = null
  if (yaml !== null) {
    try {
      const parsed = parseYaml(yaml)
      if (normalizeMapping(parsed, yaml.length)) data = parsed
    } catch {
      // Malformed metadata must not prevent indexing the body.
    }
  }
  return { data, body, lineOffset }
}

// Obsidian accepts `tags:` or `tag:`, a comma/space-separated string or a
// YAML list, and an optional leading '#'.
function collectFrontmatterTags(fm: Record<string, unknown> | null, tags: Set<string>): void {
  if (!fm) return
  const raw =
    (Object.hasOwn(fm, 'tags') ? fm.tags : null) ?? (Object.hasOwn(fm, 'tag') ? fm.tag : null)
  const values = typeof raw === 'string' ? raw.split(/[,\s]+/) : Array.isArray(raw) ? raw : null
  if (!values) return
  for (const value of values) {
    if (typeof value !== 'string') continue
    const tag = value.replace(/^#/, '').trim()
    if (tag) tags.add(tag)
  }
}

export function frontmatterTags(fm: Record<string, unknown> | null): string[] {
  const tags = new Set<string>()
  collectFrontmatterTags(fm, tags)
  return [...tags]
}

const TAG_RE = /(?<=^|[\s(>])#([\p{L}\p{N}\p{M}_/-]+)/gu
const FIELD_KEY = String.raw`[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w](?:[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w /-]*[\p{L}\p{M}\p{N}\p{Extended_Pictographic}\w/-])?`
const WRAPPED_FIELD = new RegExp(String.raw`([\[(])[ \t]*(${FIELD_KEY})[ \t]*::`, 'gu')
const FULL_FIELD = new RegExp(String.raw`^[ \t]*([*~]{1,3})?(${FIELD_KEY})\1[ \t]*::`, 'u')
const ESCAPES_OR_BRACKETS = /\\.|[[\]()]/gu

export interface InlineFieldRange {
  from: number
  to: number
  key: string
  value: string
  hidden: boolean
}

export function inlineFieldRanges(line: string): InlineFieldRange[] {
  return line.includes('::') ? wrappedFields(line, maskInlineCode(line)) : []
}

// Offsets are measured in masked Markdown, but field values come from the
// source so that code spans and nested wikilinks in a value survive verbatim.
function wrappedFields(raw: string, masked: string): InlineFieldRange[] {
  const result: InlineFieldRange[] = []
  let pairs: Map<number, number> | undefined
  WRAPPED_FIELD.lastIndex = 0
  for (let match = WRAPPED_FIELD.exec(masked); match; match = WRAPPED_FIELD.exec(masked)) {
    if (!pairs) {
      pairs = new Map()
      const brackets: number[] = []
      const parens: number[] = []
      for (const token of masked.matchAll(ESCAPES_OR_BRACKETS)) {
        const char = token[0]
        if (char === '[') brackets.push(token.index)
        else if (char === '(') parens.push(token.index)
        else if (char === ']' || char === ')') {
          const start = (char === ']' ? brackets : parens).pop()
          if (start !== undefined) pairs.set(start, token.index)
        }
      }
    }
    const end = pairs.get(match.index)
    if (end === undefined || end < WRAPPED_FIELD.lastIndex) continue
    result.push({
      key: match[2],
      value: raw.slice(WRAPPED_FIELD.lastIndex, end).trim(),
      from: match.index,
      to: end + 1,
      hidden: match[1] === '(',
    })
    WRAPPED_FIELD.lastIndex = end + 1
  }
  return result
}

type InlineFields = NonNullable<DvPage['inline']>

function addInline(
  fields: InlineFields,
  keys: Map<string, string>,
  key: string,
  value: string,
): void {
  const folded = key.toLowerCase()
  const original = keys.get(folded)
  if (original !== undefined) fields[original].push(value)
  else {
    keys.set(folded, key)
    fields[key] = [value]
  }
}

function collectTags(masked: string, tags: Set<string>, ordered?: string[]): void {
  if (!masked.includes('#')) return
  for (const m of masked.matchAll(TAG_RE)) {
    if (/[\p{L}_/-]/u.test(m[1]) && !tags.has(m[1])) {
      tags.add(m[1])
      ordered?.push(m[1])
    }
  }
}

const LINK_RE =
  /!?\[\[((?:\\.|[^\]\\\n])+)\]\]|!?\[[^\]\n]*\]\(\s*(<[^>\n]*>|(?:\\.|[^()\s\\]|\([^()\n]*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/gu
const LINK_SCHEME = /^(?:[a-z][\w+.-]*:|[/\\]{2})/i

function collectOutlinks(masked: string, out: Set<string>, item?: DvListItem): void {
  if (!masked.includes('[')) return
  for (const m of masked.matchAll(LINK_RE)) {
    let target: string
    let display: string | undefined
    if (m[1] !== undefined) {
      const [path, alias] = m[1].split(/(?<!\\)\|/, 2)
      target = path.trim()
      display = alias
    } else {
      if (item) display = m[0].slice(m[0].indexOf('[') + 1, m[0].indexOf(']'))
      target = m[2].replace(/^<|>$/g, '')
      try {
        target = decodeURIComponent(target)
      } catch {
        // Keep malformed escapes as written.
      }
    }
    if (!target || LINK_SCHEME.test(target)) continue
    out.add(target)
    if (item) (item.outlinks ??= []).push({ target, display })
  }
}

function collectFrontmatterLinks(node: unknown, out: Set<string>): void {
  if (typeof node === 'string') collectOutlinks(node, out)
  else if (node && typeof node === 'object') {
    for (const key in node) {
      if (Object.hasOwn(node, key))
        collectFrontmatterLinks((node as Record<string, unknown>)[key], out)
    }
  }
}

const QUOTE_PREFIX = /^[ \t]*(?:>[ \t]*(?=>))*>[ \t]?/
const LIST_MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)])(?:([ \t]+)|$)/
const CHECKBOX = /^\[([^\]\r\n])\](?:[ \t]|$)/u
const HEADING = /^[ \t]{0,3}#{1,6}(?:[ \t]+|$)(.*)$/
const BLOCK_ID = /(?:^|[ \t]+)\^([a-z0-9-]+)[ \t]*$/i
const SEPARATOR = /^(?: {0,3})(?:\*(?:[ \t]*\*){2,}|-(?:[ \t]*-){2,}|_(?:[ \t]*_){2,})[ \t]*$/
const INLINE_TASK_DATE = /([➕🛫⏳⌛📅📆🗓✅])\ufe0f?\s*(\d{4}-\d{2}-\d{2})/gu
const TASK_DATES: Readonly<Record<string, string>> = {
  '➕': 'created',
  '🛫': 'start',
  '⏳': 'scheduled',
  '⌛': 'scheduled',
  '📅': 'due',
  '📆': 'due',
  '🗓': 'due',
  '✅': 'completion',
}

interface ListContext {
  item: DvListItem
  indent: number
  contentIndent: number
  tags: Set<string>
  fieldKeys?: Map<string, string>
}

function indentWidth(text: string): number {
  let col = 0
  for (const char of text) col += char === '\t' ? 4 - (col % 4) : 1
  return col
}

export interface NoteMetadata {
  frontmatter: Frontmatter['data']
  fields: DvPage['fields']
  tags: string[]
  lists: DvListItem[]
  inline: InlineFields
  outlinks: string[]
  csvSources: string[]
  tasks: TaskItem[]
}

// Web collects its outline and backlink records in the same pass.
export function parseMetadata(
  content: string,
  visitLine?: (raw: string, masked: string, line: number) => void,
  path?: string,
): NoteMetadata {
  const { data: frontmatter, body, lineOffset } = parseFrontmatter(content)
  const tags = new Set<string>()
  const outlinks = new Set<string>()
  const csvSources = new Set<string>()
  collectFrontmatterTags(frontmatter, tags)
  collectFrontmatterLinks(frontmatter, outlinks)
  const legacy: Record<string, unknown> = Object.create(null)
  const inline: InlineFields = Object.create(null)
  const fieldKeys = new Map<string, string>()
  const lists: DvListItem[] = []
  const tasks: TaskItem[] = []
  const stack: ListContext[] = []
  const bodyOffset = content.length - body.length
  let section: string | undefined
  let headingCandidate: string | undefined
  let quote = ''
  let previousLine = -2
  let blank = true
  let commented = false

  forEachMarkdownLine(
    body,
    (raw, index, offset) => {
      const line = index + lineOffset
      let masked = maskInlineCode(raw)
      if (commented || masked.includes('<!--')) {
        let start = commented ? 0 : masked.indexOf('<!--')
        while (start >= 0) {
          const close = masked.indexOf('-->', start + (commented ? 0 : 4))
          const end = close < 0 ? masked.length : close + 3
          masked = masked.slice(0, start) + ' '.repeat(end - start) + masked.slice(end)
          commented = close < 0
          start = commented ? -1 : masked.indexOf('<!--', end)
        }
      }
      const quotePrefix = QUOTE_PREFIX.exec(raw)?.[0] ?? ''
      const quotes = quotePrefix.replace(/[ \t]/g, '')
      if (quotes !== quote) stack.length = 0
      quote = quotes
      const base = quotePrefix.length
      const bodyLine = masked.slice(base)
      const gap = previousLine !== line - 1
      previousLine = line
      const heading = HEADING.exec(bodyLine)
      const rule = SEPARATOR.test(bodyLine)
      const setext = !gap && headingCandidate && /^ {0,3}(?:=+|-+)[ \t]*$/.test(bodyLine)
      if (heading || setext) {
        section = heading
          ? raw
              .slice(base + heading.index + bodyLine.length - heading[1].length)
              .replace(/\s+#+\s*$/, '')
              .trim()
          : headingCandidate
        stack.length = 0
      }
      const marker = !heading && !setext && !rule ? LIST_MARKER.exec(bodyLine) : null
      // Inline code is masked with spaces; those spaces aren't indentation.
      const indentText = /^[ \t]*/.exec(raw.slice(base))?.[0] ?? ''
      const indent = indentWidth(indentText)
      let context = stack.at(-1)
      if (marker) {
        while (context && (indent <= context.indent || indent < context.contentIndent)) {
          stack.pop()
          context = stack.at(-1)
        }
      } else if (bodyLine.trim()) {
        if (
          rule ||
          heading ||
          setext ||
          ((blank || gap) && indent < (context?.contentIndent ?? 0))
        ) {
          while (context && indent < context.contentIndent) {
            stack.pop()
            context = stack.at(-1)
          }
        } else {
          while (
            stack.length > 1 &&
            context &&
            indent < context.contentIndent &&
            indent >= stack[stack.length - 2].contentIndent
          ) {
            stack.pop()
            context = stack.at(-1)
          }
        }
      }

      // Four spaces at the top level, or four beyond a list's content column
      // after a blank, start an indented code example, not another list item.
      const code = indent >= (context?.contentIndent ?? 0) + 4 && (!context || blank || gap)
      if (code) {
        headingCandidate = undefined
        blank = true
        return
      }
      visitLine?.(raw, masked, line)
      collectTags(masked, tags)
      if (!bodyLine.trim()) {
        blank = true
        headingCandidate = undefined
        return
      }

      let textStart = base
      if (marker) {
        textStart += marker[0].length
        const checkbox = CHECKBOX.exec(masked.slice(textStart))
        const markerStart = base + marker[1].length
        const position = {
          start: { line, col: markerStart, offset: bodyOffset + offset + markerStart },
          end: { line, col: raw.length, offset: bodyOffset + offset + raw.length },
        }
        const item: DvListItem = {
          line,
          lineCount: 1,
          symbol: marker[2],
          text: '',
          tags: [],
          position,
        }
        if (context) item.parent = context.item.line
        if (section) item.section = section
        if (checkbox) {
          textStart += checkbox[0].length
          item.status = checkbox[1]
          item.raw = raw.slice(textStart)
        }
        const spacing = marker[3]
          ? indentWidth(marker[1] + marker[2] + marker[3])
          : indent + marker[2].length + 1
        context = { item, indent, contentIndent: spacing, tags: new Set() }
        lists.push(item)
        stack.push(context)
      } else if (context && !heading && !setext && !rule) {
        if (indent < context.contentIndent && (blank || gap)) context = undefined
        else textStart += indentText.length
      } else {
        context = undefined
      }
      if (path !== undefined && marker && context?.item.status !== undefined) {
        const task = parseTaskLine(path, line, raw)
        if (task) tasks.push(task)
      }
      blank = false
      headingCandidate =
        !context && !heading && !rule && !setext ? raw.slice(base).trim() : undefined

      let text = raw.slice(textStart)
      let fieldText = masked.slice(textStart)
      const item = context?.item
      collectOutlinks(masked, outlinks, item)
      if (context && item) {
        const block = BLOCK_ID.exec(fieldText)
        if (block) {
          item.blockId = block[1]
          text = text.slice(0, block.index)
          fieldText = fieldText.slice(0, block.index)
        }
        const trimmed = text.trim()
        if (item.line === line) item.text = trimmed
        else if (trimmed) item.text += `\n${trimmed}`
        item.lineCount = line - item.line + 1
        item.position!.end = { line, col: raw.length, offset: bodyOffset + offset + raw.length }
        collectTags(fieldText, context.tags, item.tags)
      }
      const hasFields = fieldText.includes('::')
      if (!hasFields && item?.status === undefined) return
      const addField = (key: string, value: string) => {
        if (context && item) {
          addInline(
            (item.inline ??= Object.create(null)),
            (context.fieldKeys ??= new Map()),
            key,
            value,
          )
        }
        if (item?.status === undefined) {
          addInline(inline, fieldKeys, key, value)
          if (value) legacy[key.toLowerCase()] = value
        }
      }
      const wrapped = hasFields ? wrappedFields(text, fieldText) : undefined
      if (item?.status !== undefined) {
        let next = 0
        let inside = -1
        for (const date of fieldText.matchAll(INLINE_TASK_DATE)) {
          while (wrapped && next < wrapped.length && wrapped[next].from <= date.index) {
            const field = wrapped[next++]
            addField(field.key, field.value)
            inside = field.to
          }
          if (date.index >= inside) addField(TASK_DATES[date[1]], date[2])
        }
        while (wrapped && next < wrapped.length) {
          const field = wrapped[next++]
          addField(field.key, field.value)
        }
      } else if (wrapped?.length) {
        for (const { key, value } of wrapped) addField(key, value)
      } else if (hasFields) {
        const full = FULL_FIELD.exec(fieldText)
        if (full) addField(full[2], text.slice(full[0].length).trim())
      }
    },
    (query, fenceIndent) => {
      if (commented || fenceIndent >= (stack.at(-1)?.contentIndent ?? 0) + 4) return
      // Match unquoted csv("...") tokens in DQL fences only. Other fenced
      // languages, DataviewJS and quoted literals never request a vault read.
      for (const match of query.matchAll(
        /\/\/[^\n]*|\[\[[^\]]*\]\]|(?<![\w-])csv\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
      )) {
        if (match[1] !== undefined) csvSources.add(match[1].replace(/\\(["\\])/g, '$1'))
        else if (match[2] !== undefined) csvSources.add(match[2].replace(/\\(['\\])/g, '$1'))
      }
    },
  )

  // Inline keys are folded; don't leave an exact-case YAML key shadowing one.
  const fields = { ...frontmatter, ...legacy }
  if (frontmatter) {
    for (const key of Object.keys(frontmatter)) {
      const folded = key.toLowerCase()
      if (key !== folded && Object.hasOwn(legacy, folded)) delete fields[key]
    }
  }
  return {
    frontmatter,
    tags: [...tags],
    fields,
    lists,
    inline,
    outlinks: [...outlinks],
    csvSources: [...csvSources],
    tasks,
  }
}

export function dataviewPath(path: string): Pick<DvPage, 'path' | 'name' | 'folder' | 'link'> {
  const slash = path.lastIndexOf('/')
  const dot = path.lastIndexOf('.')
  const hasExtension = dot > slash + 1
  const name = path.slice(slash + 1, hasExtension ? dot : undefined)
  const link = hasExtension && path.slice(dot).toLowerCase() === '.md' ? path.slice(0, dot) : path
  return { path, name, folder: slash < 0 ? '' : path.slice(0, slash), link }
}

export function dataviewPage(
  path: string,
  fields: DvPage['fields'],
  tags: string[],
  tasks: DvPage['tasks'],
): DvPage {
  return { ...dataviewPath(path), fields, tags, tasks }
}

export function parseDataviewPage(path: string, content: string): DvPage {
  return dataviewNote(path, parseMetadata(content, undefined, path))
}

export function dataviewNote(
  path: string,
  { fields, tags, tasks, lists, inline, outlinks, frontmatter }: NoteMetadata,
): DvPage {
  return {
    ...dataviewPage(path, fields, tags, tasks),
    lists,
    inline,
    outlinks,
    frontmatter: frontmatter ?? undefined,
  }
}

/** Candidate vault-relative paths, in lookup order. Never accepts a URL or escapes the vault. */
export function localCsvPaths(source: string, origin: string): string[] {
  if (
    LINK_SCHEME.test(source) ||
    source.includes('\\') ||
    /\p{Cc}/u.test(source) ||
    !/\.csv$/i.test(source)
  )
    return []
  function normalize(path: string): string | undefined {
    const parts: string[] = []
    for (const segment of path.split('/')) {
      if (!segment || segment === '.') continue
      if (segment === '..') {
        if (!parts.length) return undefined
        parts.pop()
      } else {
        parts.push(segment)
      }
    }
    return parts.join('/')
  }
  if (source.startsWith('/')) {
    const path = normalize(source)
    return path ? [path] : []
  }
  const relative = normalize(origin.slice(0, origin.lastIndexOf('/') + 1) + source)
  if (source.startsWith('./') || source.startsWith('../')) return relative ? [relative] : []
  const root = normalize(source)
  if (relative && root && relative !== root) return [relative, root]
  const path = relative ?? root
  return path ? [path] : []
}

export function parseCsvPage(path: string, content: string): DvPage {
  const { data } = Papa.parse<string[]>(content, { comments: '#', skipEmptyLines: true })
  const csv: Record<string, string>[] = []
  const headers = data[0]
  if (headers) {
    const reserved = new Set(headers)
    const seen = new Set<string>()
    for (let i = 0; i < headers.length; i++) {
      const key = headers[i]
      if (seen.has(key)) {
        let suffix = 1
        while (reserved.has(`${key}_${suffix}`)) suffix++
        headers[i] = `${key}_${suffix}`
        reserved.add(headers[i])
      }
      seen.add(key)
    }
    for (let i = 1; i < data.length; i++) {
      const row: Record<string, string> = Object.create(null)
      const values = data[i]
      for (let j = 0; j < Math.min(headers.length, values.length); j++) row[headers[j]] = values[j]
      csv.push(row)
    }
  }
  return { ...dataviewPath(path), tags: [], fields: {}, tasks: [], csv }
}
