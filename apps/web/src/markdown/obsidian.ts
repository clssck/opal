import type { Env, MarkdownIt, ParserCore, ParserInline, RendererRule, Token } from 'markdown-it'
import { resolveMarkdownNote } from '../metadata/markdownLink'
import { type ResolveIndex, resolveLink } from '../metadata/resolve'
import { escapeHtml, isImagePath } from './util'

type RuleInline = Parameters<ParserInline['ruler']['at']>[1]
type RuleCore = Parameters<ParserCore['ruler']['at']>[1]

// markdown-it rules that bring Obsidian-flavored syntax to the reading view:
// wikilinks, embeds, #tags, callouts, and per-block source-line stamps (for
// outline scroll-sync). Everything renders to plain strings that the reading
// view sanitizes with DOMPurify.

/** Render-time context handed to the renderer through markdown-it's `env`. */
export interface RenderContext extends Env {
  /** Index over every vault file path, for wikilink/embed resolution. */
  resolve: ResolveIndex
  /** Source note path, so relative links resolve Obsidian-style. */
  fromPath: string
  /** Embed target (no `#`/size suffix) -> blob: URL for already-loaded images. */
  images: Map<string, string>
  /** Lines consumed by frontmatter, so data-line stays absolute to the file. */
  lineOffset: number
}

interface WikilinkMeta extends Record<string, unknown> {
  target: string
  alias: string
  embed: boolean
}

interface CalloutMeta extends Record<string, unknown> {
  type: string
  title: string
  collapsible: boolean
}
function isRenderContext(env: Env | undefined): env is RenderContext {
  return (
    env !== undefined &&
    typeof env.resolve === 'object' &&
    env.resolve !== null &&
    typeof env.fromPath === 'string' &&
    env.images instanceof Map &&
    typeof env.lineOffset === 'number'
  )
}

function isWikilinkMeta(meta: Record<string, unknown> | null): meta is WikilinkMeta {
  return (
    meta !== null &&
    typeof meta.target === 'string' &&
    typeof meta.alias === 'string' &&
    typeof meta.embed === 'boolean'
  )
}

function isCalloutMeta(meta: Record<string, unknown> | null): meta is CalloutMeta {
  return (
    meta !== null &&
    typeof meta.type === 'string' &&
    typeof meta.title === 'string' &&
    typeof meta.collapsible === 'boolean'
  )
}

const OPEN_BRACKET = 0x5b // [
const BANG = 0x21 // !
const HASH = 0x23 // #

// --- wikilinks & embeds -------------------------------------------------

const wikilinkRule: RuleInline = (state, silent) => {
  const src = state.src
  let pos = state.pos
  let embed = false
  if (src.charCodeAt(pos) === BANG) {
    if (src.charCodeAt(pos + 1) !== OPEN_BRACKET || src.charCodeAt(pos + 2) !== OPEN_BRACKET)
      return false
    embed = true
    pos += 1
  } else if (src.charCodeAt(pos) !== OPEN_BRACKET || src.charCodeAt(pos + 1) !== OPEN_BRACKET) {
    return false
  }
  const close = src.indexOf(']]', pos + 2)
  if (close < 0) return false
  const inner = src.slice(pos + 2, close)
  if (inner.length === 0 || /[[\]\n]/.test(inner)) return false
  if (!silent) {
    const pipe = inner.indexOf('|')
    const meta: WikilinkMeta = {
      target: (pipe < 0 ? inner : inner.slice(0, pipe)).trim(),
      alias: pipe < 0 ? '' : inner.slice(pipe + 1).trim(),
      embed,
    }
    state.push('wikilink', '', 0).meta = meta
  }
  state.pos = close + 2
  return true
}

const renderWikilink: RendererRule = (tokens, idx, _options, env) => {
  const meta = tokens[idx].meta
  if (!isWikilinkMeta(meta) || !isRenderContext(env)) return ''
  return meta.embed ? renderEmbed(meta, env) : renderInternalLink(meta, env)
}

function renderInternalLink(meta: WikilinkMeta, ctx: RenderContext): string {
  const resolved = resolveLink(meta.target, ctx.resolve, ctx.fromPath)
  const cls = resolved ? 'internal-link' : 'internal-link is-unresolved'
  const display = meta.alias || displayTarget(meta.target)
  return `<a class="${cls}" data-path="${escapeHtml(resolved ?? '')}" data-target="${escapeHtml(meta.target)}">${escapeHtml(display)}</a>`
}

function displayTarget(target: string): string {
  const hash = target.indexOf('#')
  if (hash < 0) return target
  const base = target.slice(0, hash)
  const sub = target.slice(hash + 1)
  return base ? `${base} › ${sub}` : sub
}

function renderEmbed(meta: WikilinkMeta, ctx: RenderContext): string {
  const target = meta.target.split('#')[0].trim()
  if (isImagePath(target)) {
    const url = ctx.images.get(target)
    if (!url) {
      return `<span class="internal-embed is-unresolved" data-target="${escapeHtml(meta.target)}">${escapeHtml(meta.target)}</span>`
    }
    const dims = parseDimensions(meta.alias)
    const alt = escapeHtml(dims.alt || target)
    return `<img class="internal-embed image-embed" src="${url}" alt="${alt}"${dims.attr} loading="lazy" />`
  }
  // Note/other embeds: link to the target (full transclusion is out of scope).
  const resolved = resolveLink(meta.target, ctx.resolve, ctx.fromPath)
  const cls = resolved
    ? 'internal-link internal-embed-link'
    : 'internal-link internal-embed-link is-unresolved'
  return `<a class="${cls}" data-path="${escapeHtml(resolved ?? '')}" data-target="${escapeHtml(meta.target)}">${escapeHtml(meta.alias || meta.target)}</a>`
}

function parseDimensions(alias: string): { attr: string; alt: string } {
  if (/^\d+$/.test(alias)) return { attr: ` width="${alias}"`, alt: '' }
  const wh = /^(\d+)x(\d+)$/.exec(alias)
  if (wh) return { attr: ` width="${wh[1]}" height="${wh[2]}"`, alt: '' }
  return { attr: '', alt: alias }
}

// --- tags ---------------------------------------------------------------

// Sticky so it can be anchored at the current position without slicing.
const TAG_RE = /#([\w/-]+)/y

const tagRule: RuleInline = (state, silent) => {
  const pos = state.pos
  if (state.src.charCodeAt(pos) !== HASH) return false
  if (pos > 0) {
    const prev = state.src.charCodeAt(pos - 1)
    // Tags begin a token: only after start, whitespace, '(' or '>'.
    const ok = prev === 0x20 || prev === 0x09 || prev === 0x0a || prev === 0x28 || prev === 0x3e
    if (!ok) return false
  }
  TAG_RE.lastIndex = pos
  const match = TAG_RE.exec(state.src)
  if (!match) return false
  // Reject purely numeric/slash tags (#1, #2024) — Obsidian needs a letter.
  if (!/[a-z_-]/i.test(match[1])) return false
  if (!silent) state.push('tag', '', 0).content = match[1]
  state.pos = pos + match[0].length
  return true
}

const renderTag: RendererRule = (tokens, idx) => {
  const name = tokens[idx].content
  return `<span class="tag" data-tag="${escapeHtml(name)}">#${escapeHtml(name)}</span>`
}

// --- callouts -----------------------------------------------------------

const CALLOUT_RE = /^[ \t]*\[!([\w-]+)\]([+-]?)[ \t]*(.*)$/

const CALLOUT_ALIAS: Record<string, string> = {
  hint: 'tip',
  important: 'tip',
  check: 'success',
  done: 'success',
  attention: 'warning',
  caution: 'warning',
  error: 'danger',
  fail: 'danger',
  failure: 'danger',
  missing: 'danger',
  bug: 'danger',
  help: 'question',
  faq: 'question',
  cite: 'quote',
  abstract: 'info',
  summary: 'info',
  tldr: 'info',
  todo: 'note',
}

function icon(paths: string): string {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`
}

const CALLOUT_ICON: Record<string, string> = {
  note: icon('<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
  info: icon('<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>'),
  tip: icon(
    '<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.38-.5-2-1-3-1.07-2.14-.22-4.05 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.15.43-2.29 1-3a2.5 2.5 0 0 0 2.5 2.5Z"/>',
  ),
  success: icon('<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="m9 11 3 3L22 4"/>'),
  question: icon(
    '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
  ),
  warning: icon(
    '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  ),
  danger: icon(
    '<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14Z"/>',
  ),
  quote: icon(
    '<path d="M17 6H3"/><path d="M21 12H3"/><path d="M15 18H3"/><path d="m17 18 3-3-3-3"/>',
  ),
  example: icon(
    '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
  ),
}

const CHEVRON_ICON = icon('<path d="m6 9 6 6 6-6"/>')

interface CalloutMarker {
  type: string
  fold: string
  title: string
  newline: number
}

// Detect the `[!type]` marker on the first line of a blockquote's opening
// paragraph. Returns null (with the line untouched) when it isn't a callout.
function detectCalloutMarker(content: string): CalloutMarker | null {
  const newline = content.indexOf('\n')
  const firstLine = newline < 0 ? content : content.slice(0, newline)
  const m = CALLOUT_RE.exec(firstLine)
  if (!m) return null
  const raw = m[1].toLowerCase()
  const type = CALLOUT_ALIAS[raw] ?? raw
  const fold = m[2]
  const title = m[3].trim() || type.charAt(0).toUpperCase() + type.slice(1)
  return { type, fold, title, newline }
}

// Rewrite the blockquote_open token into a callout_open, stamping the class
// list (including the fold state), attributes, and the render meta.
function applyCalloutOpen(open: Token, marker: CalloutMarker): void {
  const { type, fold, title } = marker
  const collapsible = fold !== ''
  const classes = ['callout', `callout-${type}`]
  if (collapsible) classes.push('is-collapsible')
  if (fold === '-') classes.push('is-collapsed')
  open.type = 'callout_open'
  open.tag = 'div'
  open.attrSet('class', classes.join(' '))
  open.attrSet('data-callout', type)
  const meta: CalloutMeta = { type, title, collapsible }
  open.meta = meta
}

// Convert the matching blockquote_close (respecting nesting) to a callout close.
function convertMatchingClose(tokens: Token[], start: number): void {
  let depth = 0
  for (let j = start; j < tokens.length; j++) {
    const tk = tokens[j]
    if (tk.type === 'blockquote_open') depth++
    else if (tk.type === 'blockquote_close') {
      if (depth === 0) {
        tk.type = 'callout_close'
        tk.tag = 'div'
        return
      }
      depth--
    }
  }
}

// Drop the "[!type] title" line; the rest stays as the callout body. When the
// body is empty, hide the now-empty opening paragraph so it renders nothing.
function dropCalloutTitleLine(tokens: Token[], i: number, inline: Token, newline: number): void {
  const rest = newline < 0 ? '' : inline.content.slice(newline + 1)
  inline.content = rest
  if (rest.trim() === '') {
    const paraOpen = tokens[i + 1]
    paraOpen.hidden = true
    inline.hidden = true
    const paraClose = tokens[i + 3]
    if (paraClose && paraClose.type === 'paragraph_close') paraClose.hidden = true
  }
}

const calloutRule: RuleCore = (state) => {
  const tokens = state.tokens
  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i]
    if (open.type !== 'blockquote_open') continue
    const paraOpen = tokens[i + 1]
    const inline = tokens[i + 2]
    if (paraOpen?.type !== 'paragraph_open') continue
    if (inline?.type !== 'inline') continue
    const marker = detectCalloutMarker(inline.content)
    if (!marker) continue

    applyCalloutOpen(open, marker)
    convertMatchingClose(tokens, i + 1)
    dropCalloutTitleLine(tokens, i, inline, marker.newline)
  }
}

const renderCalloutOpen: RendererRule = (tokens, idx, _options, _env, self) => {
  const token = tokens[idx]
  const meta = token.meta
  if (!isCalloutMeta(meta)) return self.renderToken(tokens, idx, _options)
  const glyph = CALLOUT_ICON[meta.type] ?? CALLOUT_ICON.note
  const fold = meta.collapsible ? `<span class="callout-fold">${CHEVRON_ICON}</span>` : ''
  return (
    `<div${self.renderAttrs(token)}>` +
    '<div class="callout-title">' +
    `<span class="callout-icon">${glyph}</span>` +
    `<span class="callout-title-inner">${escapeHtml(meta.title)}</span>` +
    fold +
    '</div>' +
    '<div class="callout-content">'
  )
}

const renderCalloutClose: RendererRule = () => '</div></div>'

// --- per-block source line stamps --------------------------------------

const LINE_STAMPED: Record<string, true> = {
  heading_open: true,
  paragraph_open: true,
  blockquote_open: true,
  callout_open: true,
  bullet_list_open: true,
  ordered_list_open: true,
  list_item_open: true,
  table_open: true,
  fence: true,
  code_block: true,
  hr: true,
}

const stampLines: RuleCore = (state) => {
  const rawOffset = state.env?.lineOffset
  const offset = typeof rawOffset === 'number' ? rawOffset : 0
  for (const token of state.tokens) {
    if (token.map && LINE_STAMPED[token.type]) {
      token.attrSet('data-line', String(token.map[0] + offset))
    }
  }
}

// --- comments (%% … %%) -------------------------------------------------

const FENCE_RE = /^\s*(```|~~~)/
// A whole line that is only a self-closing comment — e.g. the Waypoint
// `%% Begin Waypoint %%` / `%% End Waypoint %%` markers. Matched BEFORE
// multi-line detection so such a line is dropped on its own and never opens a
// block scan that would swallow the generated link list between the markers.
const FULL_LINE_COMMENT = /^\s*%%.*%%\s*$/

// Strip a single line's inline `%% … %%` spans (ignoring spans inside inline
// code), reporting whether a lone trailing `%%` opens a multi-line comment.
function stripLineComments(line: string): { text: string; opens: boolean } {
  const codes: string[] = []
  const masked = line.replace(/`+[^`]*`+/g, (m) => {
    codes.push(m)
    return `\uE000${codes.length - 1}\uE000`
  })
  const stripped = masked.replace(/%%.*?%%/g, '')
  const open = stripped.indexOf('%%')
  const kept = open === -1 ? stripped : stripped.slice(0, open)
  const text = kept.replace(/\uE000(\d+)\uE000/g, (_, i) => codes[Number(i)])
  return { text, opens: open !== -1 }
}

// Hide Obsidian comments from the reading view while preserving the line count,
// so per-block `data-line` stamps and task indices stay aligned to the source:
// self-closing lines/spans are blanked in place; a `%%` with no closing `%%` on
// the same line opens a block whose lines are blanked through the closing `%%`.
// Fenced code is passed through untouched.
export function stripComments(src: string): string {
  const lines = src.split('\n')
  let inBlock = false
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (inBlock) {
      const close = line.indexOf('%%')
      if (close === -1) {
        lines[i] = ''
        continue
      }
      const tail = stripLineComments(line.slice(close + 2))
      lines[i] = tail.text
      inBlock = tail.opens
      continue
    }
    const f = FENCE_RE.exec(line)
    if (f) {
      if (!fence) fence = f[1]
      else if (line.trimStart().startsWith(fence)) fence = ''
      continue
    }
    if (fence) continue
    if (FULL_LINE_COMMENT.test(line)) {
      lines[i] = ''
      continue
    }
    const r = stripLineComments(line)
    lines[i] = r.text
    inBlock = r.opens
  }
  return lines.join('\n')
}

const stripCommentsRule: RuleCore = (state) => {
  state.src = stripComments(state.src)
}

// --- plugin entry -------------------------------------------------------

export function obsidianPlugin(md: MarkdownIt): void {
  md.core.ruler.before('block', 'opal_comments', stripCommentsRule)
  md.inline.ruler.before('link', 'wikilink', wikilinkRule)
  md.inline.ruler.before('link', 'tag', tagRule)
  md.core.ruler.after('block', 'opal_callouts', calloutRule)
  md.core.ruler.before('inline', 'opal_line_map', stampLines)
  const linkOpen = md.renderer.rules.link_open
  md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
    const href = String(tokens[idx].attrGet('href') ?? '')
    const note =
      href && isRenderContext(env) && resolveMarkdownNote(href, env.resolve, env.fromPath)
    if (note) {
      return `<a class="internal-link" data-path="${escapeHtml(note.path)}" data-target="${escapeHtml(note.target)}">`
    }
    return linkOpen
      ? linkOpen(tokens, idx, options, env, self)
      : self.renderToken(tokens, idx, options)
  }
  md.renderer.rules.wikilink = renderWikilink
  md.renderer.rules.tag = renderTag
  md.renderer.rules.callout_open = renderCalloutOpen
  md.renderer.rules.callout_close = renderCalloutClose
}
