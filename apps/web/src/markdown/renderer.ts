import type { DvPage } from '@opal/core/dataview'
import type { renderDiagram } from '@opal/diagrams'
import DOMPurify, { type Config } from 'dompurify'
import katex from 'katex'
import MarkdownIt, { type Token } from 'markdown-it'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import texmath from 'markdown-it-texmath'
import 'katex/dist/katex.min.css'
import { DATAVIEW_INFO_RE, type DataviewPages, queryPageMode, renderQuery } from '../dataview'
import type { EmbedMarker, TaskMarker } from '../dataview/render'
import type { ResolveIndex } from '../metadata/resolve'
import { highlightCodeBlock } from './codeBlock'
import { applyInlineDataview, collectInlineDataview, dataviewInlinePlugin } from './dataviewInline'
import { type NoteTasks, noteTasksPlugin, TASKS_INFO_RE } from './noteTasks'
import { obsidianPlugin, type RenderContext } from './obsidian'
import { escapeHtml } from './util'

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
  highlight: highlightCodeBlock,
})

md.use(dataviewInlinePlugin)
md.use(footnote)
md.use(taskLists, { enabled: false, label: false })
md.use(texmath, {
  engine: katex,
  delimiters: 'dollars',
  katexOptions: { throwOnError: false, strict: false },
})
md.use(obsidianPlugin)
md.use(noteTasksPlugin)

// Force external links to open safely in a new tab so a note can't navigate the
// app away or leak a referrer. Internal links carry no href and are skipped.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.nodeName === 'A' && /^https?:/i.test(node.getAttribute('href') ?? '')) {
    node.setAttribute('target', '_blank')
    node.setAttribute('rel', 'noreferrer noopener')
  }
})

// Vault image embeds are inlined as blob: object URLs (see loadEmbeddedImages /
// renderEmbed). DOMPurify's default URI policy rejects the blob: scheme and would
// strip the src, blanking every reading-view image. Keep blob: srcs on <img>: the
// CSP already allows img-src blob:, and a note can't mint a blob URL (scripts are
// sanitized out), so the only blob: srcs present are the ones we generated.
DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
  if (data.attrName === 'src' && node.nodeName === 'IMG' && data.attrValue.startsWith('blob:')) {
    data.forceKeepAttr = true
  }
})

// Sanitize straight to nodes so callers never serialize and reparse the result.
// DOMPurify returns null when markup parses without a <body> (e.g. <frameset>).
export function sanitizeToFragment(html: string, config?: Config): DocumentFragment {
  return (
    DOMPurify.sanitize(html, { ...config, RETURN_DOM_FRAGMENT: true }) ??
    document.createDocumentFragment()
  )
}

export interface RenderDeps {
  markEmbed?: EmbedMarker
  resolve: ResolveIndex
  fromPath: string
  images: Map<string, string>
  lineOffset: number
}

interface ParsedDocument {
  tokens: Token[]
  env: RenderContext
}

function parseDocument(
  body: string,
  deps: RenderDeps,
  dataviewInline = false,
  noteTasks?: NoteTasks,
): ParsedDocument {
  const env: RenderContext = { ...deps, dataviewInline, noteTasks }
  const tokens = md.parse(body, env)
  return { tokens, env }
}

function renderParsed({ tokens, env }: ParsedDocument, interactive = false): DocumentFragment {
  const html = md.renderer.render(tokens, md.options, env)
  // `eq`/`eqn` come from markdown-it-texmath; keep them so the math survives.
  return sanitizeToFragment(html, {
    ADD_TAGS: ['eq', 'eqn'],
    FORBID_ATTR: interactive ? [] : ['data-dv-mount', 'data-dv-task'],
  })
}

// Editor widgets need a synchronous render, without loading the diagram engine.
export function renderDocument(
  body: string,
  deps: RenderDeps,
  pages?: readonly DvPage[] | null,
): DocumentFragment {
  const parsed = parseDocument(body, deps, pages !== undefined)
  if (pages !== undefined)
    applyInlineDataview(collectInlineDataview(parsed.tokens), pages, deps.fromPath, deps.markEmbed)
  return renderParsed(parsed)
}

export type DataviewMarker = (query: string, line: string | null) => string

// Only actual Markdown fences qualify, never a lookalike <pre> in raw note HTML
// or another fence's contents.
export async function renderNoteDocument(
  body: string,
  deps: RenderDeps,
  diagrams = true,
  pages?: DataviewPages,
  markDataview?: DataviewMarker,
  markTask?: TaskMarker,
  noteTasks?: NoteTasks,
): Promise<DocumentFragment> {
  const enabled = pages !== undefined
  const parsed = parseDocument(body, deps, enabled, noteTasks)
  const inline = enabled ? collectInlineDataview(parsed.tokens) : []
  let pageList: readonly DvPage[] | null = null
  // One note snapshot serves every real inline and fenced construct: full as
  // soon as any of them needs it, and always for inline values.
  let mode: 'fields' | 'full' | undefined = inline.length ? 'full' : undefined
  if (enabled && mode === undefined) {
    for (const token of parsed.tokens) {
      if (token.type !== 'fence' || !DATAVIEW_INFO_RE.test(token.info.trim())) continue
      mode = queryPageMode(token.content)
      if (mode === 'full') break
    }
  }
  if (mode) {
    try {
      pageList = (await (typeof pages === 'function' ? pages(mode) : pages)) ?? null
    } catch {
      // An unavailable vault index shouldn't suppress ordinary note content.
    }
    applyInlineDataview(inline, pageList, deps.fromPath, deps.markEmbed)
  }

  let diagramEngine: typeof renderDiagram | null | undefined
  for (const token of parsed.tokens) {
    if (token.type !== 'fence') continue
    const info = token.info.trim()
    if (noteTasks?.options && noteTasks.options.planner && TASKS_INFO_RE.test(info)) {
      const line = token.attrGet('data-line')
      const stamp = line === null ? '' : ` data-line="${escapeHtml(String(line))}"`
      const marker = noteTasks.markQuery(token.content)
      token.content = `<div data-opal-query="${marker}"${stamp}></div>\n`
      token.type = 'html_block'
      continue
    }
    if (enabled && DATAVIEW_INFO_RE.test(info)) {
      const line = token.attrGet('data-line')?.toString() ?? null
      const stamp = line === null ? '' : ` data-line="${escapeHtml(line)}"`
      const marker = markDataview
        ? ` data-dv-mount="${escapeHtml(markDataview(token.content, line))}"`
        : ''
      const html = renderQuery(
        token.content,
        pageList,
        deps.fromPath,
        markDataview ? markTask : undefined,
        deps.markEmbed,
      )
      token.content = `<div class="dv-result"${stamp}${marker}>${html}</div>\n`
      token.type = 'html_block'
      continue
    }
    if (!diagrams || !/^\s*(?:opal-)?mermaid(?:\s|$)/i.test(token.info)) continue
    // A static import would load every Pele diagram type at app startup.
    if (diagramEngine === undefined)
      diagramEngine = (await import('@opal/diagrams').catch(() => undefined))?.renderDiagram ?? null
    if (!diagramEngine) continue // Offline with an uncached chunk: keep the original fence.
    try {
      const { svg, width, height } = diagramEngine(token.content)
      // Keep SVG in an isolated image, not the note DOM. The generated image
      // still goes through the same HTML sanitizer as everything else.
      const src = `data:image/svg+xml,${encodeURIComponent(svg)}`
      const alt = escapeHtml(`Mermaid diagram: ${token.content.trim()}`)
      const line = token.attrGet('data-line')
      const stamp = line === null ? '' : ` data-line="${escapeHtml(String(line))}"`
      token.content = `<img class="mermaid-diagram" src="${src}" alt="${alt}" width="${Math.ceil(width)}" height="${Math.ceil(height)}"${stamp}>\n`
      token.type = 'html_block'
    } catch {
      // Invalid or unsupported syntax: the normal fence renderer escapes the source.
    }
  }
  return renderParsed(parsed, markDataview !== undefined)
}
