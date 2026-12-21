import { type DvPage, evaluate, evaluateInline, inlineValue, parseDql } from '@opal/core/dataview'
import { escapeHtml } from '../markdown/util'
import { type EmbedMarker, renderCell, renderError, renderResult, type TaskMarker } from './render'

export const DATAVIEW_INFO_RE = /^(?:opal-)?dataview$/i

export { queryPageMode } from './queryPageMode'

export type DataviewPages =
  | readonly DvPage[]
  | Promise<readonly DvPage[]>
  | ((mode: 'fields' | 'full') => Promise<readonly DvPage[]> | undefined)

const unavailable = 'The vault index is unavailable.'

export function renderQuery(
  dql: string,
  pages: readonly DvPage[] | null,
  origin?: string,
  markTask?: TaskMarker,
  embed?: EmbedMarker,
): string {
  if (!pages) return renderError(unavailable)
  const result = runQuery(dql, pages, origin, markTask, embed)
  return result.ok ? result.html : renderError(result.error)
}

export function runQuery(
  dql: string,
  pages: readonly DvPage[],
  origin?: string,
  markTask?: TaskMarker,
  embed?: EmbedMarker,
): { ok: true; html: string } | { ok: false; error: string } {
  try {
    return { ok: true, html: renderResult(evaluate(parseDql(dql), pages, origin), markTask, embed) }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'Dataview query failed' }
  }
}

// Match inline code content, not Markdown delimiters. Markdown parsers on
// each surface decide which backticks actually form a code span.
export function inlineExpression(source: string): string | undefined {
  return /^=(?!=)\s*(\S.*)$/s.exec(source.trim())?.[1]
}

export function renderInlineExpression(
  expression: string,
  pages: readonly DvPage[] | null,
  origin: string,
  embed?: EmbedMarker,
): string {
  const errorHtml = (message: string) =>
    `<span class="dv-inline-error">Dataview: ${escapeHtml(message)}</span>`
  if (!pages) return errorHtml(unavailable)
  try {
    return `<span class="dv-inline-result">${renderCell(evaluateInline(expression, pages, origin), embed)}</span>`
  } catch (error) {
    return errorHtml(error instanceof Error ? error.message : 'Dataview expression failed')
  }
}

export function renderInlineField(
  key: string,
  value: string,
  hidden: boolean,
  pages: readonly DvPage[] | null,
  origin: string,
  embed?: EmbedMarker,
): string {
  const safeKey = escapeHtml(key)
  const name = hidden ? '' : `<span class="dv-inline-key">${safeKey}</span> `
  let cell: string
  try {
    cell = renderCell(inlineValue(value, pages ?? [], origin), embed)
  } catch {
    cell = escapeHtml(value)
  }
  return `<span class="dv-inline-field"${hidden ? ` title="${safeKey}"` : ''}>${name}<span class="dv-inline-value">${cell}</span></span>`
}
