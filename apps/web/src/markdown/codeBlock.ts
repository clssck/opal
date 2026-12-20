import hljs from 'highlight.js/lib/common'
import { escapeHtml } from './util'

// Syntax-highlight code locally (highlight.js), never a remote theme — token
// colors are themed via Catppuccin CSS variables in ReadingView.css.
export function highlightCodeBlock(code: string, lang: string): string {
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
