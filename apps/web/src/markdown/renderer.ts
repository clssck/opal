import type { DvPage } from '@opal/core/dataview'
import type { renderDiagram } from '@opal/diagrams'
import DOMPurify from 'dompurify'
import katex from 'katex'
import MarkdownIt, { type Token } from 'markdown-it'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import texmath from 'markdown-it-texmath'
import 'katex/dist/katex.min.css'
import { DATAVIEW_INFO_RE, type DataviewPages, renderQuery } from '../dataview'
import type { EmbedMarker, TaskMarker } from '../dataview/render'
import type { ResolveIndex } from '../metadata/resolve'
import { highlightCodeBlock } from './codeBlock'
import { applyInlineDataview, collectInlineDataview, dataviewInlinePlugin } from './dataviewInline'
import { obsidianPlugin, type RenderContext } from './obsidian'
import { escapeHtml } from './util'

const TASK_FENCE = /^\s*(```|~~~)/
const TASK_ALT_STATUS = /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)[/-](\] )/
// markdown-it-task-lists only knows [ ]/[x]; rewrite [/]/[-] to [ ] so they render
// as checkboxes too. decorateTasks restores the real status from parseTasks.
function normalizeTaskStatus(src: string): string {
  const lines = src.split('\n')
  let fence = ''
  for (let i = 0; i < lines.length; i++) {
    const f = TASK_FENCE.exec(lines[i])
    if (f) {
      if (!fence) fence = f[1]
      else if (lines[i].trimStart().startsWith(fence)) fence = ''
      continue
    }
    if (fence) continue
    lines[i] = lines[i].replace(TASK_ALT_STATUS, '$1 $2')
  }
  return lines.join('\n')
}

const md = new MarkdownIt({
  html: true,
  linkify: true,
  typographer: true,
  highlight: highlightCodeBlock,
})

md.use(dataviewInlinePlugin)
md.use(footnote)
md.use(taskLists, { enabled: true, label: false })
md.use(texmath, {
  engine: katex,
  delimiters: 'dollars',
  katexOptions: { throwOnError: false, strict: false },
})
md.use(obsidianPlugin)

// Force external links to open safely in a new tab so a note can't navigate the
// app away or leak a referrer. Internal links carry no href and are skipped.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node instanceof HTMLAnchorElement && /^https?:/i.test(node.getAttribute('href') ?? '')) {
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

function parseDocument(body: string, deps: RenderDeps, dataviewInline = false): ParsedDocument {
  const env: RenderContext = { ...deps, dataviewInline }
  const tokens = md.parse(normalizeTaskStatus(body), env)
  return { tokens, env }
}

function renderParsed({ tokens, env }: ParsedDocument, interactive = false): string {
  const html = md.renderer.render(tokens, md.options, env)
  // `eq`/`eqn` come from markdown-it-texmath; keep them so the math survives.
  return DOMPurify.sanitize(html, {
    ADD_TAGS: ['eq', 'eqn'],
    FORBID_ATTR: interactive ? [] : ['data-dv-mount', 'data-dv-task'],
  })
}

// Editor widgets need a synchronous render, without loading the diagram engine.
export function renderDocument(
  body: string,
  deps: RenderDeps,
  pages?: readonly DvPage[] | null,
): string {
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
): Promise<string> {
  const enabled = pages !== undefined
  const parsed = parseDocument(body, deps, enabled)
  const inline = enabled ? collectInlineDataview(parsed.tokens) : []
  let pageList: readonly DvPage[] | null = null
  if (
    enabled &&
    (inline.length ||
      parsed.tokens.some(
        (token) => token.type === 'fence' && DATAVIEW_INFO_RE.test(token.info.trim()),
      ))
  ) {
    // All real inline and fenced constructs share a single note snapshot.
    try {
      pageList = (await (typeof pages === 'function' ? pages() : pages)) ?? null
    } catch {
      // An unavailable vault index shouldn't suppress ordinary note content.
    }
    applyInlineDataview(inline, pageList, deps.fromPath, deps.markEmbed)
  }

  let diagramEngine: typeof renderDiagram | null | undefined
  for (const token of parsed.tokens) {
    if (token.type !== 'fence') continue
    if (enabled && DATAVIEW_INFO_RE.test(token.info.trim())) {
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
