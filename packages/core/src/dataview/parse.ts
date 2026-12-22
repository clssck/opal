import { DataviewError, type DvAst } from './types'
import type { Field } from './vendor/expression/field'
import { DEFAULT_FUNCTIONS } from './vendor/expression/functions'
import { EXPRESSION } from './vendor/expression/parse'
import { QUERY_LANGUAGE } from './vendor/query/parse'

// Keep the original Opal spellings without rewriting words in quoted values,
// wiki links, tags or comments. The canonical grammar owns operator precedence.
function normalize(input: string): string {
  return input.replace(
    /"(?:\\.|[^"\\])*"|\[\[[^\]]*\]\]|\/\/[^\n]*|'(?:\\.|[^'\\])*'|not\b(?=\s+|\()|\bgroup\s+by\b/giu,
    (token, offset: number) => {
      if (token.startsWith("'"))
        return JSON.stringify(token.slice(1, -1).replace(/\\(['\\])/g, '$1'))
      if (/^not$/i.test(token)) {
        const previous = input.slice(Math.max(0, offset - 2), offset)
        return /[\p{L}\p{N}_#./-]$/u.test(previous) ? token : '!'
      }
      return /^group/i.test(token) ? 'GROUP BY' : token
    },
  )
}

function syntaxError(input: string, offset: number, message: string): DataviewError {
  let line = 1
  let column = 1
  for (const char of input.slice(0, offset)) {
    if (char === '\n') {
      line++
      column = 1
    } else column++
  }
  return new DataviewError(`${message} (line ${line}, column ${column})`)
}

function failure(text: string, offset: number, expected: string[]): never {
  const unterminated = /"(?:[^"\\]|\\.)*$/.exec(text)
  if (
    unterminated &&
    offset === text.length &&
    (text.replaceAll('\\"', '').match(/"/g)?.length ?? 0) % 2
  ) {
    throw syntaxError(text, unterminated.index, 'Unterminated string')
  }
  if (offset === text.length && /[+*/%-]$/.test(text)) {
    throw syntaxError(text, offset - 1, 'Missing operand after arithmetic operator')
  }
  throw syntaxError(text, offset, `Expected ${expected.slice(0, 4).join(' or ')}`)
}

function validate(field: Field): void {
  switch (field.type) {
    case 'function': {
      const callee = field.func
      if (callee.type === 'variable') {
        const name = callee.name.toLowerCase()
        if (!Object.hasOwn(DEFAULT_FUNCTIONS, name) && name !== 'progress') {
          throw new DataviewError(`Unknown DQL function "${callee.name}"`)
        }
        callee.name = name
      } else if (callee.type === 'index') {
        throw new DataviewError('DQL does not call JavaScript methods')
      } else validate(callee)
      field.arguments.forEach(validate)
      break
    }
    case 'index':
      validate(field.object)
      validate(field.index)
      break
    case 'binaryop':
      validate(field.left)
      validate(field.right)
      break
    case 'lambda':
      validate(field.value)
      break
    case 'negated':
      validate(field.child)
      break
    case 'list':
      field.values.forEach(validate)
      break
    case 'object':
      Object.values(field.values).forEach(validate)
      break
  }
}

export function parseDql(input: string): DvAst {
  const text = normalize(input.trimEnd())
  const parsed = QUERY_LANGUAGE.query.parse(text)
  if (!parsed.status) failure(text, parsed.index.offset, parsed.expected)
  const query = parsed.value
  const header = query.header
  if (header.type === 'table') {
    for (const col of header.fields) validate(col.field)
  } else if (header.type === 'list') {
    if (header.format) validate(header.format)
  } else if (header.type === 'calendar') validate(header.field.field)
  for (const op of query.operations) {
    switch (op.type) {
      case 'flatten':
      case 'group':
        validate(op.field.field)
        break
      case 'where':
        validate(op.clause)
        break
      case 'sort':
        for (const key of op.fields) validate(key.field)
        break
      case 'limit':
        validate(op.amount)
        if (
          op.amount.type === 'literal' &&
          typeof op.amount.value === 'number' &&
          (!Number.isInteger(op.amount.value) || op.amount.value < 0)
        ) {
          throw new DataviewError('LIMIT must be a non-negative integer')
        }
        break
      default:
        throw new DataviewError('FROM must precede data commands and appear only once')
    }
  }
  return query
}

export function parseInlineExpression(input: string): Field {
  const text = normalize(input.trim())
  const parsed = EXPRESSION.field.parse(text)
  if (!parsed.status) failure(text, parsed.index.offset, parsed.expected)
  validate(parsed.value)
  return parsed.value
}
