import { evaluate } from './eval'
import { parseDql } from './parse'
import { renderResult } from './render'
import { DataviewError, type DvPage } from './types'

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

export * from './eval'
export * from './parse'
export * from './render'
export * from './types'
