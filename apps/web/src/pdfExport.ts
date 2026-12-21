import dataviewCalendarCss from '@opal/core/dataview/calendar.css?raw'
import type { ModuleSettings } from '@opal/core/modules'
import taskQueryCss from '@opal/core/planner/query.css?raw'
import katexCss from 'katex/dist/katex.min.css?inline'
import readingViewCss from './components/ReadingView.css?raw'
import dataviewCss from './dataview/table.css?raw'
import {
  decorateRenderedTasks,
  renderNoteHtml,
  renderToc,
  runMarkdownPostProcessors,
} from './markdown/renderNote'
import taskChipsCss from './markdown/taskChips.css?raw'
import { escapeHtml } from './markdown/util'
import { resolveLink } from './metadata/resolve'
import { absolutizeCssUrls } from './pdfExportCss'
import {
  buildExportHeadingIndex,
  type ExportHeadingIndex,
  exportHrefForSameNoteTarget,
  PDF_EXPORT_TOP_ID,
} from './pdfExportTargets'
import { getMetadata, getTaskPlanner, plannerSettings } from './store'
import { resolveIndexForTree } from './tree'
import type { TFolder } from './types'
import { createDeferred } from './vault/ownership'

export type PdfExportMode = 'paginated' | 'scroll'

interface PrintNotePdfInput {
  path: string
  content: string
  tree: TFolder | null
  mode: PdfExportMode
  modules: Pick<ModuleSettings, 'dataview' | 'diagrams' | 'tasks' | 'toc'>
}

const PX_TO_MM = 25.4 / 96
const INFINITE_SCROLL_HEIGHT_PAD_MM = 8
const AFTER_PRINT_CLEANUP_MS = 60_000

const EXPORT_CSS = `
:root {
  color-scheme: light;
  --bg: #ffffff;
  --op-text: var(--text);
  --op-muted: var(--text-muted);
  --op-bg: var(--bg);
  --op-panel: var(--surface);
  --op-line: var(--border);
  --op-accent: var(--accent);
  --op-danger: var(--red);
  --op-hover: var(--surface-hover);
  --bg-alt: #f8fafc;
  --bg-deep: #eef2f7;
  --surface: #f6f8fa;
  --surface-hover: #eef2f7;
  --surface-active: #e5e7eb;
  --popover: #ffffff;
  --popover-foreground: #111827;
  --text: #111827;
  --text-muted: #374151;
  --text-faint: #6b7280;
  --border: #d1d5db;
  --border-strong: #9ca3af;
  --accent: #2563eb;
  --accent-hover: #1d4ed8;
  --on-accent: #ffffff;
  --link: #0645ad;
  --link-hover: #0369a1;
  --link-unresolved: #6b7280;
  --tag: #0f766e;
  --tag-bg: #e6fffb;
  --green: #15803d;
  --red: #b91c1c;
  --yellow: #a16207;
  --peach: #c2410c;
  --ctp-red: #b91c1c;
  --ctp-peach: #c2410c;
  --ctp-yellow: #a16207;
  --ctp-green: #15803d;
  --ctp-teal: #0f766e;
  --ctp-sky: #0369a1;
  --ctp-blue: #1d4ed8;
  --ctp-mauve: #7e22ce;
  --ctp-overlay1: #4b5563;
  --selection: #dbeafe;
  --highlight-bg: #fef3c7;
  --shadow-sm: none;
  --shadow: none;
  --shadow-lg: none;
  --radius-sm: 4px;
  --radius: 8px;
  --radius-lg: 12px;
  --ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --ease-out: cubic-bezier(0.16, 1, 0.3, 1);
  --dur-fast: 0ms;
  --dur: 0ms;
  --dur-slow: 0ms;
  --readable-width: 170mm;
  --opal-font-size: 12pt;
  --reading-line-height: 1.55;
  --heading-scale: 1;
  --font-text: ui-serif, Georgia, Cambria, "Times New Roman", Times, serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
}

html,
body {
  margin: 0;
  min-height: 100%;
  background: #ffffff;
  color: var(--text);
}

body {
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

.pdf-export {
  box-sizing: border-box;
  background: #ffffff;
  color: var(--text);
}

.pdf-export .markdown {
  max-width: none;
  margin: 0;
  padding: 0;
  contain: none;
}

body[data-mode="scroll"] .pdf-export {
  width: 210mm;
  min-height: 297mm;
  padding: 18mm;
}

body[data-mode="paginated"] .pdf-export {
  width: auto;
  padding: 0;
}

body[data-mode="paginated"] .markdown img.mermaid-diagram {
  /* A4 less the page margins and the image's vertical margins. */
  max-height: calc(297mm - 36mm - 1.2em);
  object-fit: contain;
}

.markdown a[data-export-link="cross-note"] {
  color: var(--text-muted);
  text-decoration: none;
}

.markdown a[href],
.markdown .toc-link[href] {
  color: var(--link);
  text-decoration: underline;
}

.markdown input.task-list-item-checkbox {
  pointer-events: none;
}

.markdown .dv-table-scroll {
  overflow: visible;
}

.markdown pre,
.markdown code,
.markdown table,
.markdown blockquote,
.markdown .callout,
.markdown .tag,
.markdown .task-chip {
  -webkit-print-color-adjust: exact;
  print-color-adjust: exact;
}

@page {
  size: A4;
  margin: 18mm;
}

@media print {
  html,
  body {
    background: #ffffff;
  }

  body[data-mode="scroll"] .pdf-export {
    width: 210mm;
    min-height: 0;
    padding: 18mm;
  }

  body[data-mode="paginated"] .pdf-export {
    width: auto;
    padding: 0;
  }

  .markdown pre,
  .markdown blockquote,
  .markdown table,
  .markdown .callout,
  .markdown .katex-display {
    break-inside: avoid;
  }

  .markdown a {
    break-inside: avoid;
  }
}
`

export async function printNotePdf(input: PrintNotePdfInput): Promise<void> {
  const rendered = await renderNoteHtml(
    {
      content: input.content,
      path: input.path,
      tree: input.tree,
      diagrams: input.modules.diagrams,
      dataview: input.modules.dataview,
      tasks: input.modules.tasks
        ? { planner: getTaskPlanner(), statuses: plannerSettings().statuses }
        : false,
    },
    (mode) => getMetadata()?.pages(mode),
  )

  const iframe = document.createElement('iframe')
  iframe.setAttribute('aria-hidden', 'true')
  iframe.style.position = 'fixed'
  iframe.style.left = '-10000px'
  iframe.style.top = '0'
  iframe.style.width = '210mm'
  iframe.style.height = '297mm'
  iframe.style.border = '0'
  iframe.style.opacity = '0'
  iframe.style.pointerEvents = 'none'
  document.body.appendChild(iframe)

  try {
    const doc = iframe.contentDocument
    if (!doc) throw new Error('Could not create PDF export document.')
    doc.open()
    doc.write(printDocumentHtml(input.path, input.mode, rendered.html))
    doc.close()

    const root = doc.querySelector<HTMLElement>('.pdf-export .markdown')
    if (!root) throw new Error('Could not prepare PDF export document.')
    decorateRenderedTasks(root, rendered.noteTasks)
    runMarkdownPostProcessors(root, rendered.path)
    if (input.modules.toc) renderToc(root)
    rendered.noteTasks?.mountQueries(root, true)()
    rewriteExportLinks(root, input.path, input.tree)

    const win = iframe.contentWindow
    if (!win) throw new Error('Could not open PDF export frame.')
    await waitForPrintDocument(doc, win)
    if (input.mode === 'scroll') injectInfiniteScrollPageSize(doc)
    await printFrame(iframe, rendered.blobs)
  } catch (error) {
    cleanupPrintFrame(iframe, rendered.blobs)
    throw error
  }
}

function printDocumentHtml(path: string, mode: PdfExportMode, html: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(path)} PDF export</title>
<style>${readingViewCss}</style>
<style>${dataviewCss}</style>
<style>${dataviewCalendarCss}</style>
<style>${taskQueryCss}</style>
<style>${taskChipsCss}</style>
<style>${absolutizeCssUrls(katexCss, document.baseURI)}</style>
<style>${EXPORT_CSS}</style>
</head>
<body data-mode="${mode}">
<main id="${PDF_EXPORT_TOP_ID}" class="pdf-export">
<article class="markdown">${html}</article>
</main>
</body>
</html>`
}

function rewriteExportLinks(root: HTMLElement, path: string, tree: TFolder | null): void {
  const headings = [...root.querySelectorAll<HTMLElement>('h1, h2, h3, h4, h5, h6')]
  const headingIndex = buildExportHeadingIndex(headings.map((heading) => heading.textContent ?? ''))
  for (let i = 0; i < headings.length; i++) headings[i].id = headingIndex.ids[i]

  root.querySelectorAll<HTMLAnchorElement>('a.toc-link[data-toc-target]').forEach((link) => {
    const tocTarget = link.getAttribute('data-toc-target')
    const heading = tocTarget
      ? root.querySelector<HTMLElement>(`[data-toc-id="${tocTarget}"]`)
      : null
    if (heading?.id) link.setAttribute('href', `#${heading.id}`)
    else link.removeAttribute('href')
  })

  const resolve = resolveIndexForTree(tree)
  const resolvePath = (targetPath: string): string | null => resolveLink(targetPath, resolve, path)
  root.querySelectorAll<HTMLAnchorElement>('a.internal-link').forEach((link) => {
    const target = link.getAttribute('data-target') ?? link.getAttribute('data-href') ?? ''
    applyExportHref(link, target, headingIndex, path, resolvePath)
  })
  root.querySelectorAll<HTMLAnchorElement>('a[href^="#"]').forEach((link) => {
    if (link.classList.contains('toc-link') || link.classList.contains('internal-link')) return
    applyExportHref(link, link.getAttribute('href') ?? '', headingIndex, path, resolvePath, true)
  })
}

function applyExportHref(
  link: HTMLAnchorElement,
  target: string,
  headingIndex: ExportHeadingIndex,
  currentPath: string,
  resolvePath: (targetPath: string) => string | null,
  preserveUnmatchedHash = false,
): void {
  const href = exportHrefForSameNoteTarget(target, headingIndex, currentPath, resolvePath)
  if (href) {
    link.setAttribute('href', href)
    link.removeAttribute('data-export-link')
  } else if (!preserveUnmatchedHash) {
    link.removeAttribute('href')
    link.setAttribute('data-export-link', 'cross-note')
  }
}

async function waitForPrintDocument(doc: Document, win: Window): Promise<void> {
  await waitForDocumentReady(doc)
  await doc.fonts?.ready.catch(() => undefined)
  await Promise.all([...doc.images].filter((img) => !img.complete).map(waitForImage))
  await waitForAnimationFrame(win)
}

function waitForDocumentReady(doc: Document): Promise<void> {
  if (doc.readyState !== 'loading') return Promise.resolve()
  const { promise, resolve } = createDeferred<void>()
  doc.addEventListener('DOMContentLoaded', () => resolve(), { once: true })
  return promise
}

function waitForImage(img: HTMLImageElement): Promise<void> {
  if (img.complete) return Promise.resolve()
  const { promise, resolve } = createDeferred<void>()
  const done = (): void => {
    img.removeEventListener('load', done)
    img.removeEventListener('error', done)
    resolve()
  }
  img.addEventListener('load', done, { once: true })
  img.addEventListener('error', done, { once: true })
  return promise
}

function waitForAnimationFrame(win: Window): Promise<void> {
  const { promise, resolve } = createDeferred<void>()
  win.requestAnimationFrame(() => resolve())
  return promise
}

function injectInfiniteScrollPageSize(doc: Document): void {
  const heightPx = Math.max(
    doc.documentElement.scrollHeight,
    doc.body.scrollHeight,
    doc.body.getBoundingClientRect().height,
  )
  const heightMm = Math.max(297, Math.ceil(heightPx * PX_TO_MM + INFINITE_SCROLL_HEIGHT_PAD_MM))
  const style = doc.createElement('style')
  style.textContent = `@page { size: 210mm ${heightMm}mm; margin: 0; }`
  doc.head.appendChild(style)
}

function printFrame(iframe: HTMLIFrameElement, blobs: readonly string[]): Promise<void> {
  const win = iframe.contentWindow
  if (!win) throw new Error('Could not open PDF export frame.')
  const { promise, resolve } = createDeferred<void>()
  let cleaned = false
  let timer: number | undefined
  const cleanup = (): void => {
    if (cleaned) return
    cleaned = true
    if (timer !== undefined) window.clearTimeout(timer)
    win.removeEventListener('afterprint', cleanup)
    cleanupPrintFrame(iframe, blobs)
    resolve()
  }

  win.addEventListener('afterprint', cleanup, { once: true })
  timer = window.setTimeout(cleanup, AFTER_PRINT_CLEANUP_MS)
  win.focus()
  win.print()
  return promise
}

function cleanupPrintFrame(iframe: HTMLIFrameElement, blobs: readonly string[]): void {
  for (const url of blobs) URL.revokeObjectURL(url)
  iframe.remove()
}
