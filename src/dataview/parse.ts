import { DataviewError, type DvAst, type DvExpr, type DvSource, type DvTableColumn } from './types'

type TokenKind = 'identifier' | 'string' | 'number' | 'tag' | 'operator' | 'punct' | 'eof'

interface Token {
  kind: TokenKind
  value: string
  pos: number
}

const CLAUSES = new Set(['from', 'where', 'sort', 'limit'])

export function parseDql(input: string): DvAst {
  const parser = new Parser(tokenize(input), input)
  return parser.parse()
}

class Parser {
  private pos = 0

  constructor(
    private readonly tokens: Token[],
    private readonly input: string,
  ) {}

  parse(): DvAst {
    if (this.matchKeyword('table')) return this.parseTableQuery()
    if (this.matchKeyword('list')) return this.parseListQuery()
    if (this.matchKeyword('task')) return this.parseTaskQuery()
    this.fail('Expected TABLE, LIST, or TASK')
  }

  private parseTableQuery(): DvAst {
    let withoutId = false
    if (this.matchKeyword('without')) {
      this.expectKeyword('id')
      withoutId = true
    }
    const columns: DvTableColumn[] = []
    if (this.isClauseStart() || this.peek().kind === 'eof')
      this.fail('TABLE requires at least one column')
    do {
      const expr = this.parseExpression()
      const alias = this.matchKeyword('as') ? this.parseAlias() : undefined
      columns.push(alias === undefined ? { expr } : { expr, alias })
    } while (this.matchPunct(','))
    const query: DvAst = { kind: 'table', withoutId, columns, sort: [] }
    this.parseClauses(query)
    this.expectEof()
    return query
  }

  private parseListQuery(): DvAst {
    const expr =
      this.isClauseStart() || this.peek().kind === 'eof' ? undefined : this.parseExpression()
    const query: DvAst =
      expr === undefined ? { kind: 'list', sort: [] } : { kind: 'list', expr, sort: [] }
    this.parseClauses(query)
    this.expectEof()
    return query
  }

  private parseTaskQuery(): DvAst {
    const query: DvAst = { kind: 'task', sort: [] }
    this.parseClauses(query)
    this.expectEof()
    return query
  }

  private parseClauses(query: DvAst): void {
    while (this.peek().kind !== 'eof') {
      if (this.matchKeyword('from')) query.source = this.parseSource()
      else if (this.matchKeyword('where')) this.parseWhereClause(query)
      else if (this.matchKeyword('sort')) this.parseSortClause(query)
      else if (this.matchKeyword('limit')) this.parseLimitClause(query)
      else this.fail(`Unexpected token "${this.peek().value}"`)
    }
  }

  private parseWhereClause(query: DvAst): void {
    const expr = this.parseExpression()
    query.where = query.where ? { type: 'binary', op: 'and', left: query.where, right: expr } : expr
  }

  private parseSortClause(query: DvAst): void {
    do {
      const expr = this.parseExpression()
      let direction: 'asc' | 'desc' = 'asc'
      if (this.matchKeyword('desc')) direction = 'desc'
      else this.matchKeyword('asc')
      query.sort.push({ expr, direction })
    } while (this.matchPunct(','))
  }

  private parseLimitClause(query: DvAst): void {
    const token = this.expect('number', 'Expected a numeric LIMIT')
    const limit = Number(token.value)
    if (!Number.isInteger(limit) || limit < 0)
      this.fail('LIMIT must be a non-negative integer', token)
    query.limit = limit
  }

  private parseSource(): DvSource {
    return this.parseSourceOr()
  }

  private parseSourceOr(): DvSource {
    let left = this.parseSourceAnd()
    while (this.matchKeyword('or'))
      left = { type: 'binary', op: 'or', left, right: this.parseSourceAnd() }
    return left
  }

  private parseSourceAnd(): DvSource {
    let left = this.parseSourceUnary()
    while (this.matchKeyword('and'))
      left = { type: 'binary', op: 'and', left, right: this.parseSourceUnary() }
    return left
  }

  private parseSourceUnary(): DvSource {
    if (this.matchOperator('-') || this.matchKeyword('not'))
      return { type: 'not', source: this.parseSourceUnary() }
    return this.parseSourcePrimary()
  }

  private parseSourcePrimary(): DvSource {
    const token = this.peek()
    if (this.matchPunct('(')) {
      const source = this.parseSource()
      this.expectPunct(')')
      return source
    }
    if (token.kind === 'tag') {
      this.pos++
      return { type: 'tag', tag: token.value.slice(1) }
    }
    if (token.kind === 'string') {
      this.pos++
      return { type: 'folder', folder: token.value }
    }
    this.fail('Expected a FROM source (#tag, "folder", or parenthesized source)', token)
  }

  private parseExpression(): DvExpr {
    return this.parseOr()
  }

  private parseOr(): DvExpr {
    let left = this.parseAnd()
    while (this.matchKeyword('or'))
      left = { type: 'binary', op: 'or', left, right: this.parseAnd() }
    return left
  }

  private parseAnd(): DvExpr {
    let left = this.parseComparison()
    while (this.matchKeyword('and'))
      left = { type: 'binary', op: 'and', left, right: this.parseComparison() }
    return left
  }

  private parseComparison(): DvExpr {
    let left = this.parseUnary()
    while (this.isComparison(this.peek())) {
      const op = this.peek().value as '=' | '!=' | '>' | '<' | '>=' | '<='
      this.pos++
      left = { type: 'binary', op, left, right: this.parseUnary() }
    }
    return left
  }

  private parseUnary(): DvExpr {
    if (this.matchKeyword('not')) return { type: 'unary', op: 'not', expr: this.parseUnary() }
    return this.parsePrimary()
  }

  private parsePrimary(): DvExpr {
    const token = this.peek()
    if (this.matchPunct('(')) {
      const expr = this.parseExpression()
      this.expectPunct(')')
      return expr
    }
    if (token.kind === 'string') {
      this.pos++
      return { type: 'literal', value: token.value }
    }
    if (token.kind === 'number') {
      this.pos++
      return { type: 'literal', value: Number(token.value) }
    }
    if (token.kind === 'identifier') {
      if (keyword(token, 'true') || keyword(token, 'false')) {
        this.pos++
        return { type: 'literal', value: keyword(token, 'true') }
      }
      if (keyword(token, 'null')) {
        this.pos++
        return { type: 'literal', value: null }
      }
      return this.parseIdentifierExpr()
    }
    this.fail('Expected an expression', token)
  }

  private parseIdentifierExpr(): DvExpr {
    const head = this.expect('identifier', 'Expected an identifier').value
    if (this.matchPunct('(')) {
      const name = head.toLowerCase()
      if (name !== 'contains') this.fail(`Unknown function "${head}"`)
      const args: DvExpr[] = []
      if (!this.matchPunct(')')) {
        do {
          args.push(this.parseExpression())
        } while (this.matchPunct(','))
        this.expectPunct(')')
      }
      if (args.length !== 2) this.fail('contains() expects exactly two arguments')
      return { type: 'call', name: 'contains', args }
    }

    const path = [head]
    while (this.matchPunct('.'))
      path.push(this.expect('identifier', 'Expected an identifier after .').value)
    return { type: 'field', path }
  }

  private parseAlias(): string {
    const token = this.peek()
    if (token.kind === 'string' || token.kind === 'identifier') {
      this.pos++
      return token.value
    }
    this.fail('Expected a column alias', token)
  }

  private isClauseStart(): boolean {
    const token = this.peek()
    return token.kind === 'identifier' && CLAUSES.has(token.value.toLowerCase())
  }

  private isComparison(token: Token): boolean {
    return token.kind === 'operator' && ['=', '!=', '>', '<', '>=', '<='].includes(token.value)
  }

  private peek(): Token {
    return this.tokens[this.pos]
  }

  private matchKeyword(value: string): boolean {
    if (!keyword(this.peek(), value)) return false
    this.pos++
    return true
  }

  private expectKeyword(value: string): void {
    if (!this.matchKeyword(value)) this.fail(`Expected ${value.toUpperCase()}`)
  }

  private matchOperator(value: string): boolean {
    const token = this.peek()
    if (token.kind !== 'operator' || token.value !== value) return false
    this.pos++
    return true
  }

  private matchPunct(value: string): boolean {
    const token = this.peek()
    if (token.kind !== 'punct' || token.value !== value) return false
    this.pos++
    return true
  }

  private expectPunct(value: string): void {
    if (!this.matchPunct(value)) this.fail(`Expected "${value}"`)
  }

  private expect(kind: TokenKind, message: string): Token {
    const token = this.peek()
    if (token.kind !== kind) this.fail(message, token)
    this.pos++
    return token
  }

  private expectEof(): void {
    if (this.peek().kind !== 'eof') this.fail(`Unexpected token "${this.peek().value}"`)
  }

  private fail(message: string, token = this.peek()): never {
    const at = token.kind === 'eof' ? this.input.length : token.pos
    throw new DataviewError(`${message} at ${at}`)
  }
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < input.length) {
    const ch = input[i]
    if (/\s/u.test(ch)) {
      i++
      continue
    }
    if (ch === '"' || ch === "'") {
      i = scanString(input, i, tokens)
      continue
    }
    if (ch === '#') {
      i = scanTag(input, i, tokens)
      continue
    }
    if (/[0-9]/u.test(ch) || (ch === '-' && /[0-9]/u.test(input[i + 1] ?? ''))) {
      i = scanNumber(input, i, tokens)
      continue
    }
    const next = scanSymbol(input, i, tokens)
    if (next !== null) {
      i = next
      continue
    }
    if (isIdentifierStart(ch)) {
      i = scanIdentifier(input, i, tokens)
      continue
    }
    throw new DataviewError(`Unexpected character "${ch}" at ${i}`)
  }
  tokens.push({ kind: 'eof', value: '', pos: input.length })
  return tokens
}

function scanString(input: string, start: number, tokens: Token[]): number {
  const quote = input[start]
  let i = start + 1
  let value = ''
  while (i < input.length && input[i] !== quote) {
    if (input[i] === '\\' && i + 1 < input.length) {
      value += input[i + 1]
      i += 2
    } else {
      value += input[i]
      i++
    }
  }
  if (i >= input.length) throw new DataviewError(`Unterminated string at ${start}`)
  i++
  tokens.push({ kind: 'string', value, pos: start })
  return i
}

function scanTag(input: string, start: number, tokens: Token[]): number {
  let i = start + 1
  while (i < input.length && /[\p{L}\p{N}_/-]/u.test(input[i])) i++
  if (i === start + 1) throw new DataviewError(`Empty tag source at ${start}`)
  tokens.push({ kind: 'tag', value: input.slice(start, i), pos: start })
  return i
}

function scanNumber(input: string, start: number, tokens: Token[]): number {
  let i = start + 1
  while (i < input.length && /[0-9]/u.test(input[i])) i++
  if (input[i] === '.') {
    i++
    while (i < input.length && /[0-9]/u.test(input[i])) i++
  }
  tokens.push({ kind: 'number', value: input.slice(start, i), pos: start })
  return i
}

function scanSymbol(input: string, i: number, tokens: Token[]): number | null {
  const ch = input[i]
  const two = input.slice(i, i + 2)
  if (two === '>=' || two === '<=' || two === '!=') {
    tokens.push({ kind: 'operator', value: two, pos: i })
    return i + 2
  }
  if (ch === '=' || ch === '>' || ch === '<' || ch === '-') {
    tokens.push({ kind: 'operator', value: ch, pos: i })
    return i + 1
  }
  if (ch === '(' || ch === ')' || ch === ',' || ch === '.') {
    tokens.push({ kind: 'punct', value: ch, pos: i })
    return i + 1
  }
  return null
}

function scanIdentifier(input: string, start: number, tokens: Token[]): number {
  let i = start + 1
  while (i < input.length && isIdentifierPart(input[i])) i++
  tokens.push({ kind: 'identifier', value: input.slice(start, i), pos: start })
  return i
}

function keyword(token: Token, value: string): boolean {
  return token.kind === 'identifier' && token.value.toLowerCase() === value
}

function isIdentifierStart(ch: string): boolean {
  return /[\p{L}_]/u.test(ch)
}

function isIdentifierPart(ch: string): boolean {
  return /[\p{L}\p{N}_-]/u.test(ch)
}
