import DOMPurify from 'dompurify'
import hljs from 'highlight.js/lib/common'
import katex from 'katex'
import MarkdownIt from 'markdown-it'
import footnote from 'markdown-it-footnote'
import taskLists from 'markdown-it-task-lists'
import texmath from 'markdown-it-texmath'
import 'katex/dist/katex.min.css'
import type { ResolveIndex } from '../metadata/resolve'
import { obsidianPlugin, type RenderContext } from './obsidian'
import { escapeHtml } from './util'

// Syntax-highlight fenced code locally (highlight.js), never a remote theme —
// token colors are themed via Catppuccin CSS variables in ReadingView.css.
function highlightCode(code: string, lang: string): string {
  let inner = ''
  try {
    inner =
      lang && hljs.getLanguage(lang)
        ? hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
        : escapeHtml(code)
  } catch {
    inner = escapeHtml(code)
  }
  const langClass = lang ? ` language-${escapeHtml(lang)}` : ''
  return `<pre class="hljs"><code class="hljs${langClass}">${inner}</code></pre>`
}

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
  highlight: highlightCode,
})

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
  resolve: ResolveIndex
  fromPath: string
  images: Map<string, string>
  lineOffset: number
}

// Body (frontmatter stripped) -> sanitized HTML. Synchronous: image embeds must
// already be loaded into `deps.images` (see loadEmbeddedImages) before calling.
export function renderDocument(body: string, deps: RenderDeps): string {
  const env: RenderContext = {
    resolve: deps.resolve,
    fromPath: deps.fromPath,
    images: deps.images,
    lineOffset: deps.lineOffset,
  }
  const html = md.render(normalizeTaskStatus(body), env)
  // `eq`/`eqn` come from markdown-it-texmath; keep them so the math survives.
  return DOMPurify.sanitize(html, { ADD_TAGS: ['eq', 'eqn'] })
}
