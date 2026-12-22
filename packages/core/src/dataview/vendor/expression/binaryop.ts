/** Provides a global dispatch table for evaluating binary operators, including comparison. */
import { type LiteralRepr, type LiteralType, type Literal, Values } from '../data-model/value'
import { normalizeDuration } from '../util/normalize'
import { Result } from '../api/result'
import type { BinaryOp } from './field'
import type { Context } from './context'
import { dictionary } from '../util/dictionary'

/** A literal type or a catch-all '*'. */
export type LiteralTypeOrAll = LiteralType | '*'

/** Maps a literal type or the catch-all '*'. */
export type LiteralReprAll<T extends LiteralTypeOrAll> = T extends '*'
  ? Literal
  : T extends LiteralType
    ? LiteralRepr<T>
    : never

/** An implementation for a binary operator. */
export type BinaryOpImpl<A extends Literal, B extends Literal> = (
  first: A,
  second: B,
  ctx: Context,
) => Literal
/** An implementation of a comparator (returning a number) which then automatically defines all of the comparison operators. */
export type CompareImpl<T extends Literal> = (first: T, second: T, ctx: Context) => number

/** Provides implementations for binary operators on two types using a registry. */
export class BinaryOpHandler {
  private map: Map<string, BinaryOpImpl<Literal, Literal>>
  // Sorting and grouping dispatch the same few (op, type, type) triples many times.
  private dispatch = new Map<
    BinaryOp,
    Map<LiteralTypeOrAll, Map<LiteralTypeOrAll, BinaryOpImpl<Literal, Literal> | null>>
  >()
  private defaultOrder?: CompareImpl<Literal>

  public static create() {
    return new BinaryOpHandler()
  }

  public constructor() {
    this.map = new Map()
  }

  public register<T extends LiteralTypeOrAll, U extends LiteralTypeOrAll>(
    left: T,
    op: BinaryOp,
    right: U,
    func: BinaryOpImpl<LiteralReprAll<T>, LiteralReprAll<U>>,
  ): BinaryOpHandler {
    // The registry dispatches only after matching the two operand type tags.
    this.map.set(BinaryOpHandler.repr(op, left, right), func as BinaryOpImpl<Literal, Literal>)
    this.dispatch.clear()
    if (op === '<' || op === '>') this.defaultOrder = undefined
    return this
  }

  public registerComm<T extends LiteralTypeOrAll, U extends LiteralTypeOrAll>(
    left: T,
    op: BinaryOp,
    right: U,
    func: BinaryOpImpl<LiteralReprAll<T>, LiteralReprAll<U>>,
  ): BinaryOpHandler {
    return this.register(left, op, right, func).register(right, op, left, (a, b, ctx) =>
      func(b, a, ctx),
    )
  }

  /** Implement a comparison function. */
  public compare<T extends LiteralTypeOrAll>(
    type: T,
    compare: CompareImpl<LiteralReprAll<T>>,
  ): BinaryOpHandler {
    const universal = type === '*' && this.map.size === 0
    this.register(type, '<', type, (a, b, ctx) => compare(a, b, ctx) < 0)
      .register(type, '<=', type, (a, b, ctx) => compare(a, b, ctx) <= 0)
      .register(type, '>', type, (a, b, ctx) => compare(a, b, ctx) > 0)
      .register(type, '>=', type, (a, b, ctx) => compare(a, b, ctx) >= 0)
      .register(type, '=', type, (a, b, ctx) => compare(a, b, ctx) == 0)
      .register(type, '!=', type, (a, b, ctx) => compare(a, b, ctx) != 0)
    if (universal) this.defaultOrder = compare as CompareImpl<Literal>
    return this
  }

  // The standard registry starts with a single comparator for every type.
  // An override of either ordering operator restores normal dispatch.
  public order(left: Literal, right: Literal, ctx: Context): -1 | 0 | 1 {
    if (this.defaultOrder) {
      const result = this.defaultOrder(left, right, ctx)
      return result < 0 ? -1 : result > 0 ? 1 : 0
    }
    if (Values.isTruthy(this.evaluate('<', left, right, ctx).orElse(false))) return -1
    if (Values.isTruthy(this.evaluate('>', left, right, ctx).orElse(false))) return 1
    return 0
  }

  /** Attempt to evaluate the given binary operator on the two literal fields. */
  public evaluate(
    op: BinaryOp,
    left: Literal,
    right: Literal,
    ctx: Context,
  ): Result<Literal, string> {
    let leftType = Values.typeOf(left)
    let rightType = Values.typeOf(right)
    if (!leftType) return Result.failure(`Unrecognized value '${left}'`)
    else if (!rightType) return Result.failure(`Unrecognized value '${right}'`)

    let byLeft = this.dispatch.get(op)
    if (!byLeft) {
      byLeft = new Map()
      this.dispatch.set(op, byLeft)
    }
    let byRight = byLeft.get(leftType)
    if (!byRight) {
      byRight = new Map()
      byLeft.set(leftType, byRight)
    }
    let handler = byRight.get(rightType)
    if (handler === undefined) {
      handler = this.resolve(op, leftType, rightType)
      byRight.set(rightType, handler)
    }
    if (handler) return Result.success(handler(left, right, ctx))

    return Result.failure(`No implementation found for '${leftType} ${op} ${rightType}'`)
  }

  private resolve(
    op: BinaryOp,
    leftType: LiteralType,
    rightType: LiteralType,
  ): BinaryOpImpl<Literal, Literal> | null {
    return (
      this.map.get(BinaryOpHandler.repr(op, leftType, rightType)) ??
      // Right-'*' fallback:
      this.map.get(BinaryOpHandler.repr(op, leftType, '*')) ??
      // Left-'*' fallback:
      this.map.get(BinaryOpHandler.repr(op, '*', rightType)) ??
      // Double '*' fallback.
      this.map.get(BinaryOpHandler.repr(op, '*', '*')) ??
      null
    )
  }

  /** Create a string representation of the given triplet for unique lookup in the map. */
  public static repr(op: BinaryOp, left: LiteralTypeOrAll, right: LiteralTypeOrAll) {
    return `${left},${op},${right}`
  }
}

/** Configure and create a binary OP handler with the given parameters. */
export function createBinaryOps(linkNormalizer: (x: string) => string): BinaryOpHandler {
  return (
    BinaryOpHandler.create()
      // TODO: Consider not using a universal comparison function.
      .compare('*', (a, b) => Values.compareValue(a, b, linkNormalizer))
      // Global boolean operations.
      .register('*', '&', '*', (a, b) => Values.isTruthy(a) && Values.isTruthy(b))
      .register('*', '|', '*', (a, b) => Values.isTruthy(a) || Values.isTruthy(b))
      // Number implementations.
      .register('number', '+', 'number', (a, b) => a + b)
      .register('number', '-', 'number', (a, b) => a - b)
      .register('number', '*', 'number', (a, b) => a * b)
      .register('number', '/', 'number', (a, b) => a / b)
      .register('number', '%', 'number', (a, b) => a % b)
      // String implementations.
      .register('string', '+', '*', (a, b, ctx) => a + Values.toString(b, ctx.settings))
      .register('*', '+', 'string', (a, b, ctx) => Values.toString(a, ctx.settings) + b)
      .registerComm('string', '*', 'number', (a, b) => (b < 0 ? '' : a.repeat(b)))
      // Date Operations.
      .register('date', '-', 'date', (a, b) => {
        return normalizeDuration(
          a.diff(b, ['years', 'months', 'days', 'hours', 'minutes', 'seconds', 'milliseconds']),
        )
      })
      .register('date', '-', 'duration', (a, b) => a.minus(b))
      .registerComm('date', '+', 'duration', (a, b) => a.plus(b))
      // Duration Operations.
      .register('duration', '+', 'duration', (a, b) => normalizeDuration(a.plus(b)))
      .register('duration', '-', 'duration', (a, b) => normalizeDuration(a.minus(b)))
      .register('duration', '/', 'number', (a, b) => normalizeDuration(a.mapUnits((x) => x / b)))
      .registerComm('duration', '*', 'number', (a, b) =>
        normalizeDuration(a.mapUnits((x) => x * b)),
      )
      // Array operations.
      .register('array', '+', 'array', (a, b) => ([] as Literal[]).concat(a).concat(b))
      // Object operations.
      .register('object', '+', 'object', (a, b) => dictionary(a, b))
      // Null handling operators.
      .register('null', '+', 'null', (_a, _b) => null)
      .register('null', '-', 'null', (_a, _b) => null)
      .register('null', '*', 'null', (_a, _b) => null)
      .register('null', '/', 'null', (_a, _b) => null)
      .register('null', '%', 'null', (_a, _b) => null)
      .register('date', '+', 'null', (_a, _b) => null)
      .register('null', '+', 'date', (_a, _b) => null)
      .register('date', '-', 'null', (_a, _b) => null)
      .register('null', '-', 'date', (_a, _b) => null)
  )
}
