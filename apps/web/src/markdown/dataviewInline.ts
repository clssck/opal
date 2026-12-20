import type { DvPage } from '@opal/core/dataview'
import { type InlineFieldRange, inlineFieldRanges } from '@opal/core/metadata'
import type { MarkdownIt, Token } from 'markdown-it'
import { inlineExpression, renderInlineExpression, renderInlineField } from '../dataview'
import type { EmbedMarker } from '../dataview/render'
import { escapeHtml } from './util'

export function dataviewInlinePlugin(md: MarkdownIt): void {
  // The standard text rule consumes parentheses. End its run before a real
  // field so both [key:: value] and (key:: value) get their own inline token.
  const [text] = md.inline.ruler.getRules('')
  const fields = new WeakMap<object, InlineFieldRange[]>()
  md.inline.ruler.at('text', (state, silent) => {
    if (!state.env.dataviewInline || state.linkLevel) return text(state, silent)
    let candidates = fields.get(state)
    if (!candidates) {
      candidates = []
      if (state.src.includes('::')) {
        let offset = 0
        for (const line of state.src.split('\n')) {
          for (const field of inlineFieldRanges(line)) {
            // Preserve a regular Markdown link label before its destination.
            if (line[field.from] === '[' && /[([]/.test(line[field.to] ?? '')) continue
            candidates.push({ ...field, from: field.from + offset, to: field.to + offset })
          }
          offset += line.length + 1
        }
      }
      fields.set(state, candidates)
    }
    let lo = 0
    let hi = candidates.length
    while (lo < hi) {
      const mid = (lo + hi) >>> 1
      if (candidates[mid].from < state.pos) lo = mid + 1
      else hi = mid
    }
    const field = candidates[lo]
    if (!field || field.to > state.posMax) return text(state, silent)
    if (field.from === state.pos) {
      if (!silent) {
        const token = state.push('dataview_field', '', 0)
        token.content = state.src.slice(field.from, field.to)
        token.meta = { field }
      }
      state.pos = field.to
      return true
    }
    const max = state.posMax
    state.posMax = field.from
    try {
      return text(state, silent)
    } finally {
      state.posMax = max
    }
  })
  md.renderer.rules.dataview_field = (tokens, index) => escapeHtml(tokens[index].content)
}

interface InlineDataview {
  token: Token
  source: string | InlineFieldRange
}

export function collectInlineDataview(tokens: readonly Token[]): InlineDataview[] {
  const result: InlineDataview[] = []
  for (const block of tokens) {
    if (block.type !== 'inline') continue
    let protectedTags = 0
    for (const token of block.children ?? []) {
      if (token.type === 'html_inline') {
        const tag = /^<(\/?)(?:code|pre|a)(?:\s|>)/i.exec(token.content)
        if (tag) protectedTags = Math.max(0, protectedTags + (tag[1] ? -1 : 1))
      }
      if (token.type === 'link_open') protectedTags++
      else if (token.type === 'link_close') protectedTags = Math.max(0, protectedTags - 1)
      if (protectedTags) continue
      if (token.type === 'dataview_field')
        result.push({ token, source: token.meta!.field as InlineFieldRange })
      else if (token.type === 'code_inline') {
        const expression = inlineExpression(token.content)
        if (expression !== undefined) result.push({ token, source: expression })
      }
    }
  }
  return result
}

export function applyInlineDataview(
  expressions: readonly InlineDataview[],
  pages: readonly DvPage[] | null,
  origin: string,
  embed?: EmbedMarker,
): void {
  for (const { token, source } of expressions) {
    token.type = 'html_inline'
    token.content =
      typeof source === 'string'
        ? renderInlineExpression(source, pages, origin, embed)
        : renderInlineField(source.key, source.value, source.hidden, pages, origin, embed)
  }
}
