import { load as parseYaml } from 'js-yaml'
import Papa from 'papaparse'
import type { DvListItem, DvPage } from './dataview'
import { splitFrontmatter } from './frontmatter'
import { linkSeparator, maskInlineCode } from './markdownLines'
import { BLOCK_ID } from './task-fields'
import { FULL_FIELD, wrappedFields, type InlineFieldRange } from './task-inline-fields'
import { forEachListLine } from './task-lines'
import { collectTaskLines, type TaskItem } from './tasks'

export type { InlineFieldRange } from './task-inline-fields'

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

const TAG_RE = /(?:^|[\s(>])#([\p{L}\p{N}\p{M}_/-]+)/gu
export function inlineFieldRanges(line: string): InlineFieldRange[] {
  return line.includes('::')
    ? wrappedFields(line, maskInlineCode(line)).map(({ from, to, key, value, hidden }) => ({
        from,
        to,
        key,
        value,
        hidden,
      }))
    : []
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
  /!?\[\[((?:\\.|[^\]\\\n])+)\]\]|!?\[((?:\\.|[^\]\\\n])*)\]\(\s*(<[^>\n]*>|(?:\\.|[^()\s\\]|\([^()\n]*\))+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^)\n]*\)))?\s*\)/gu
// Classify the decoded destination, not just the spelling in Markdown.
export function isLocalLinkTarget(target: string): boolean {
  return !/^\s*(?:[a-z][\w+.-]*:|[/\\]{2})|\p{Cc}/iu.test(target)
}

// Outlinks are stored as link text. A literal hash in a Markdown destination
// must stay distinct from a heading separator until Dataview builds the link.
export function markdownTarget(url: string): string {
  const hash = url.indexOf('#')
  try {
    const path = hash < 0 ? url : url.slice(0, hash)
    const fragment = hash < 0 ? '' : decodeURIComponent(url.slice(hash))
    return decodeURIComponent(path).replaceAll('#', '\\#') + fragment
  } catch {
    return url
  }
}

function collectOutlinks(masked: string, out: Set<string>, item?: DvListItem): void {
  if (!masked.includes('[')) return
  for (const m of masked.matchAll(LINK_RE)) {
    let target: string
    let display: string | undefined
    if (m[1] !== undefined) {
      const link = m[1]
      const pipe = linkSeparator(link, '|')
      target = (pipe < 0 ? link : link.slice(0, pipe)).trim()
      if (item && pipe >= 0) {
        const end = linkSeparator(link, '|', pipe + 1)
        display = link.slice(pipe + 1, end < 0 ? undefined : end)
      }
    } else {
      if (item) display = m[2].replace(/\\([\\[\]])/g, '$1')
      target = markdownTarget(m[3].replace(/^<|>$/g, ''))
    }
    if (!target || !isLocalLinkTarget(target)) continue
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

const INLINE_TASK_DATE = /([➕🛫⏳⌛📅📆🗓✅❌])\ufe0f?[ \t]*(\d{4}-\d{2}-\d{2})(?![\dT-])/gu
const TASK_DATES: Readonly<Record<string, string>> = {
  '➕': 'created',
  '🛫': 'start',
  '⏳': 'scheduled',
  '⌛': 'scheduled',
  '📅': 'due',
  '📆': 'due',
  '🗓': 'due',
  '✅': 'completion',
  '❌': 'cancelled',
}

interface ListContext {
  item: DvListItem
  tags: Set<string>
  fieldKeys?: Map<string, string>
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

type VisitLine = (raw: string, masked: string, line: number) => void

// `defer` counts list items without building the tree. `only` rebuilds it
// without parsing YAML or collecting page-level fields.
type ListMode = 'build' | 'defer' | 'only'

// Web collects its outline and backlink records in the same pass.
export function parseMetadata(content: string, visitLine?: VisitLine, path?: string): NoteMetadata {
  return scanMetadata(content, 'build', visitLine, path).metadata
}

// Bound retained source text in proportion to the tree it replaces.
const DEFERRED_CHARS_PER_ITEM = 1024
const LIST_LINE = /^[ \t>]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/gm

function deferrable(content: string): boolean {
  const needed = content.length / DEFERRED_CHARS_PER_ITEM
  if (needed <= 1) return true
  LIST_LINE.lastIndex = 0
  let count = 0
  while (LIST_LINE.exec(content)) if (++count >= needed) return true
  return false
}

export interface IndexedMetadata extends Omit<NoteMetadata, 'lists'> {
  /** Built list tree, or undefined while `parseLists(listSource)` can still produce it. */
  lists?: DvListItem[]
  listSource?: string
}

/**
 * Keep the source instead of the list tree for list-dense notes. Tasks, tags,
 * links, fields and CSV sources are always available immediately.
 */
export function parseIndexedMetadata(content: string, path: string): IndexedMetadata {
  if (!deferrable(content)) return scanMetadata(content, 'build', undefined, path).metadata
  const { metadata, listCount } = scanMetadata(content, 'defer', undefined, path)
  // The cheap prefilter also counts YAML and fenced examples. Only real
  // Markdown items justify retaining the source.
  if (!listCount) return metadata
  if (content.length > listCount * DEFERRED_CHARS_PER_ITEM) {
    metadata.lists = parseLists(content)
    return metadata
  }
  const { lists: _unbuilt, ...page } = metadata
  return { ...page, listSource: content }
}

/** The list tree of `content`, exactly as `parseMetadata(content).lists`. */
export function parseLists(content: string): DvListItem[] {
  return scanMetadata(content, 'only').metadata.lists
}

function scanMetadata(
  content: string,
  mode: ListMode,
  visitLine?: VisitLine,
  path?: string,
): { metadata: NoteMetadata; listCount: number } {
  // List items depend on the body alone; skip YAML when nothing else is wanted.
  const {
    data: frontmatter,
    body,
    lineOffset,
  } = mode === 'only' ? { data: null, ...splitFrontmatter(content) } : parseFrontmatter(content)
  const tags = new Set<string>()
  const outlinks = new Set<string>()
  const csvSources = new Set<string>()
  collectFrontmatterTags(frontmatter, tags)
  collectFrontmatterLinks(frontmatter, outlinks)
  const legacy = Object.create(null) as Record<string, unknown>
  const inline = Object.create(null) as InlineFields
  const fieldKeys = new Map<string, string>()
  const lists: DvListItem[] = []
  let listCount = 0
  const tasks: TaskItem[] = []
  const collectTasks = path === undefined ? undefined : collectTaskLines(path, tasks)
  const bodyOffset = content.length - body.length

  forEachListLine<ListContext>(
    body,
    lineOffset,
    (raw, masked, line, offset, textStart, node) => {
      if (mode === 'only') {
        if (!node) return
      } else {
        visitLine?.(raw, masked, line)
        collectTags(masked, tags)
        collectTasks?.(raw, masked, line, textStart, node)
      }
      if (!masked.trim()) return

      if (node?.line === line) listCount++
      if (mode !== 'defer' && node?.line === line) {
        const markerStart = node.markerStart
        const item: DvListItem = {
          line,
          lineCount: 1,
          symbol: node.symbol,
          text: '',
          tags: [],
          position: {
            start: { line, col: markerStart, offset: bodyOffset + offset + markerStart },
            end: { line, col: raw.length, offset: bodyOffset + offset + raw.length },
          },
        }
        if (node.parent !== undefined) item.parent = node.parent
        if (node.section) item.section = node.section
        if (node.marker !== undefined) {
          item.status = node.marker
          item.raw = raw.slice(textStart)
        }
        node.data = { item, tags: new Set() }
        lists.push(item)
      }
      let text = raw.slice(textStart)
      let fieldText = masked.slice(textStart)
      const context = node?.data
      const item = context?.item
      collectOutlinks(masked, outlinks, item)
      // A task's fields stay on its item. Only a plain list item or paragraph
      // contributes page fields, and without any fields there is nothing left.
      if (mode === 'defer' && (node?.marker !== undefined || !masked.includes('::'))) return
      const block = node && BLOCK_ID.exec(fieldText)
      if (block) {
        if (item) item.blockId = block[1].slice(1)
        text = text.slice(0, block.index)
        fieldText = fieldText.slice(0, block.index)
      }
      if (context && item) {
        const trimmed = text.trim()
        if (item.line === line) item.text = trimmed
        else if (trimmed) item.text += `\n${trimmed}`
        item.lineCount = line - item.line + 1
        item.position!.end = { line, col: raw.length, offset: bodyOffset + offset + raw.length }
        collectTags(fieldText, context.tags, item.tags)
      }
      const status = node?.marker
      const hasFields = fieldText.includes('::')
      if (!hasFields && status === undefined) return
      const addField = (key: string, value: string) => {
        if (context && item) {
          addInline(
            (item.inline ??= Object.create(null) as InlineFields),
            (context.fieldKeys ??= new Map<string, string>()),
            key,
            value,
          )
        }
        if (mode !== 'only' && status === undefined) {
          addInline(inline, fieldKeys, key, value)
          if (value) legacy[key.toLowerCase()] = value
        }
      }
      const wrapped = hasFields ? wrappedFields(text, fieldText) : undefined
      if (status !== undefined) {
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
    (query) => {
      // Match unquoted csv("...") tokens in DQL fences only. Other fenced
      // languages, DataviewJS and quoted literals never request a vault read.
      for (const match of query.matchAll(
        /\/\/[^\n]*|\[\[[^\]]*\]\]|csv\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)')\)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g,
      )) {
        if (match.index && /[\w-]/.test(query[match.index - 1])) continue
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
    metadata: {
      frontmatter,
      tags: [...tags],
      fields,
      lists,
      inline,
      outlinks: [...outlinks],
      csvSources: [...csvSources],
      tasks,
    },
    listCount,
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
  { fields, tags, tasks, lists, inline, outlinks, frontmatter }: IndexedMetadata,
): DvPage {
  return {
    ...dataviewPage(path, fields, tags, tasks),
    ...(lists && { lists }),
    inline,
    outlinks,
    frontmatter: frontmatter ?? undefined,
  }
}

/** Candidate vault-relative paths, in lookup order. Never accepts a URL or escapes the vault. */
export function localCsvPaths(source: string, origin: string): string[] {
  if (!isLocalLinkTarget(source) || source.includes('\\') || !/\.csv$/i.test(source)) return []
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
    // Removing a vault-root slash or parent segments can expose a drive or URL scheme.
    const candidate = parts.join('/')
    return isLocalLinkTarget(candidate) ? candidate : undefined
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
      const row = Object.create(null) as Record<string, string>
      const values = data[i]
      for (let j = 0; j < Math.min(headers.length, values.length); j++) row[headers[j]] = values[j]
      csv.push(row)
    }
  }
  return { ...dataviewPath(path), tags: [], fields: {}, tasks: [], csv }
}
