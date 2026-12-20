import { DataviewError, type DvPage, evaluate, parseDql } from '@opal/core/dataview'
import { renderResult } from './render'

export function runQuery(
  dql: string,
  pages: readonly DvPage[],
): { ok: true; html: string } | { ok: false; error: string } {
  try {
    return { ok: true, html: renderResult(evaluate(parseDql(dql), pages)) }
  } catch (error) {
    if (error instanceof DataviewError) return { ok: false, error: error.message }
    return { ok: false, error: error instanceof Error ? error.message : 'Dataview query failed' }
  }
}
