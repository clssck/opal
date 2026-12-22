import { DateTime, Duration } from 'luxon'
import { DEFAULT_QUERY_SETTINGS, type QuerySettings } from '../settings'
import { getFileTitle, normalizeHeaderForLink, renderMinimalDuration } from '../util/normalize'
import type { FunctionImpl } from '../expression/functions'
import { dictionary } from '../util/dictionary'

/** Shorthand for a mapping from keys to values. */
export type DataObject = { [key: string]: Literal }
/** The literal types supported by the query engine. */
export type LiteralType =
  | 'boolean'
  | 'number'
  | 'string'
  | 'date'
  | 'duration'
  | 'link'
  | 'array'
  | 'object'
  | 'function'
  | 'null'
  | 'widget'
/** The raw values that a literal can take on. */
export type Literal =
  | boolean
  | number
  | string
  | DateTime
  | Duration
  | Link
  | Array<Literal>
  | DataObject
  | FunctionImpl
  | null
  | Widget

/** A grouping on a type which supports recursively-nested groups. */
export type GroupElement<T> = { key: Literal; rows: Grouping<T> }
export type Grouping<T> = T[] | GroupElement<T>[]

/** Maps the string type to it's external, API-facing representation. */
export type LiteralRepr<T extends LiteralType> = T extends 'boolean'
  ? boolean
  : T extends 'number'
    ? number
    : T extends 'string'
      ? string
      : T extends 'duration'
        ? Duration
        : T extends 'date'
          ? DateTime
          : T extends 'null'
            ? null
            : T extends 'link'
              ? Link
              : T extends 'array'
                ? Array<Literal>
                : T extends 'object'
                  ? Record<string, Literal>
                  : T extends 'function'
                    ? FunctionImpl
                    : T extends 'widget'
                      ? Widget
                      : never

/** A wrapped literal value which can be switched on. */
export type WrappedLiteral =
  | LiteralWrapper<'string'>
  | LiteralWrapper<'number'>
  | LiteralWrapper<'boolean'>
  | LiteralWrapper<'date'>
  | LiteralWrapper<'duration'>
  | LiteralWrapper<'link'>
  | LiteralWrapper<'array'>
  | LiteralWrapper<'object'>
  | LiteralWrapper<'widget'>
  | LiteralWrapper<'function'>
  | LiteralWrapper<'null'>

export interface LiteralWrapper<T extends LiteralType> {
  type: T
  value: LiteralRepr<T>
}

export namespace Values {
  /** Convert an arbitrary value into a reasonable, Markdown-friendly string if possible. */
  export function toString(
    field: unknown,
    setting: QuerySettings = DEFAULT_QUERY_SETTINGS,
    recursive: boolean = false,
  ): string {
    let wrapped = wrapValue(field)
    if (!wrapped) return setting.renderNullAs

    switch (wrapped.type) {
      case 'null':
        return setting.renderNullAs
      case 'string':
        return wrapped.value
      case 'number':
      case 'boolean':
        return '' + wrapped.value
      case 'widget':
        return wrapped.value.markdown()
      case 'link':
        return wrapped.value.markdown()
      case 'function':
        return '<function>'
      case 'array': {
        let result = ''
        if (recursive) result += '['
        result += wrapped.value.map((f) => toString(f, setting, true)).join(', ')
        if (recursive) result += ']'
        return result
      }
      case 'object':
        return (
          '{ ' +
          Object.entries(wrapped.value)
            .map((e) => e[0] + ': ' + toString(e[1], setting, true))
            .join(', ') +
          ' }'
        )
      case 'date':
        if (wrapped.value.second == 0 && wrapped.value.hour == 0 && wrapped.value.minute == 0) {
          return wrapped.value.toFormat(setting.defaultDateFormat)
        }

        return wrapped.value.toFormat(setting.defaultDateTimeFormat)
      case 'duration':
        return renderMinimalDuration(wrapped.value)
    }
  }

  /** Wrap a literal value so you can switch on it easily. */
  export function wrapValue(val: unknown): WrappedLiteral | undefined {
    if (isNull(val)) return { type: 'null', value: null }
    else if (isNumber(val)) return { type: 'number', value: val }
    else if (isString(val)) return { type: 'string', value: val }
    else if (isBoolean(val)) return { type: 'boolean', value: val }
    else if (isDuration(val)) return { type: 'duration', value: val }
    else if (isDate(val)) return { type: 'date', value: val }
    else if (isWidget(val)) return { type: 'widget', value: val }
    else if (isArray(val)) return { type: 'array', value: val }
    else if (isLink(val)) return { type: 'link', value: val }
    else if (isFunction(val)) return { type: 'function', value: val }
    else if (isObject(val)) return { type: 'object', value: val }
    else return undefined
  }

  /** Recursively map complex objects at the leaves. */
  export function mapLeaves(val: Literal, func: (t: Literal) => Literal): Literal {
    if (isObject(val)) {
      let result = dictionary<Literal>()
      for (let [key, value] of Object.entries(val)) result[key] = mapLeaves(value, func)
      return result
    } else if (isArray(val)) {
      let result: Literal[] = []
      for (let value of val) result.push(mapLeaves(value, func))
      return result
    } else {
      return func(val)
    }
  }

  /** Compare two arbitrary JavaScript values. Produces a total ordering over ANY possible dataview value. */
  export function compareValue(
    val1: Literal,
    val2: Literal,
    linkNormalizer?: (link: string) => string,
  ): number {
    // Handle undefined/nulls first.
    if (val1 === undefined) val1 = null
    if (val2 === undefined) val2 = null
    if (val1 === null && val2 === null) return 0
    else if (val1 === null) return -1
    else if (val2 === null) return 1

    // Primitives of one type need no wrapper to be ordered.
    if (typeof val1 === 'string' && typeof val2 === 'string')
      return val1 === val2 ? 0 : val1.localeCompare(val2)
    if (typeof val1 === 'number' && typeof val2 === 'number')
      return val1 === val2 ? 0 : val1 < val2 ? -1 : 1

    // A non-null value now which we can wrap & compare on.
    let wrap1 = wrapValue(val1)
    let wrap2 = wrapValue(val2)

    if (wrap1 === undefined && wrap2 === undefined) return 0
    else if (wrap1 === undefined) return -1
    else if (wrap2 === undefined) return 1

    // Short-circuit on different types or on reference equality.
    if (wrap1.type != wrap2.type) return wrap1.type.localeCompare(wrap2.type)
    if (wrap1.value === wrap2.value) return 0

    switch (wrap1.type) {
      case 'string':
        return wrap1.value.localeCompare(wrap2.value as string)
      case 'number':
        if (wrap1.value < (wrap2.value as number)) return -1
        else if (wrap1.value == (wrap2.value as number)) return 0
        return 1
      case 'null':
        return 0
      case 'boolean':
        if (wrap1.value == wrap2.value) return 0
        else return wrap1.value ? 1 : -1
      case 'link': {
        let link1 = wrap1.value
        let link2 = wrap2.value as Link
        let normalize = linkNormalizer ?? ((x: string) => x)

        // We can't compare by file name or display, since that would break link equality. Compare by path.
        let pathCompare = normalize(link1.path).localeCompare(normalize(link2.path))
        if (pathCompare != 0) return pathCompare

        // Then compare by type.
        let typeCompare = link1.type.localeCompare(link2.type)
        if (typeCompare != 0) return typeCompare

        // Then compare by subpath existence.
        if (link1.subpath && !link2.subpath) return 1
        if (!link1.subpath && link2.subpath) return -1
        if (!link1.subpath && !link2.subpath) return 0

        // Since both have a subpath, compare by subpath.
        return (link1.subpath ?? '').localeCompare(link2.subpath ?? '')
      }
      case 'date':
        return wrap1.value < (wrap2.value as DateTime)
          ? -1
          : wrap1.value.equals(wrap2.value as DateTime)
            ? 0
            : 1
      case 'duration':
        return wrap1.value < (wrap2.value as Duration)
          ? -1
          : wrap1.value.equals(wrap2.value as Duration)
            ? 0
            : 1
      case 'array': {
        let f1 = wrap1.value
        let f2 = wrap2.value as Literal[]
        for (let index = 0; index < Math.min(f1.length, f2.length); index++) {
          let comp = compareValue(
            Object.hasOwn(f1, index) ? f1[index] : null,
            Object.hasOwn(f2, index) ? f2[index] : null,
          )
          if (comp != 0) return comp
        }
        return f1.length - f2.length
      }
      case 'object': {
        let o1 = wrap1.value
        let o2 = wrap2.value as DataObject
        let k1 = Array.from(Object.keys(o1))
        let k2 = Array.from(Object.keys(o2))
        k1.sort()
        k2.sort()

        let keyCompare = compareValue(k1, k2)
        if (keyCompare != 0) return keyCompare

        for (let key of k1) {
          let comp = compareValue(o1[key], o2[key])
          if (comp != 0) return comp
        }

        return 0
      }
      case 'widget':
      case 'function':
        return 0
    }
  }

  /** Find the corresponding Dataview type for an arbitrary value. */
  export function typeOf(val: unknown): LiteralType | undefined {
    return wrapValue(val)?.type
  }

  /** Determine if the given value is "truthy" (i.e., is non-null and has data in it). */
  export function isTruthy(field: Literal): boolean {
    let wrapped = wrapValue(field)
    if (!wrapped) return false

    switch (wrapped.type) {
      case 'number':
        return wrapped.value != 0
      case 'string':
        return wrapped.value.length > 0
      case 'boolean':
        return wrapped.value
      case 'link':
        return !!wrapped.value.path
      case 'date':
        return wrapped.value.toMillis() != 0
      case 'duration':
        return wrapped.value.as('seconds') != 0
      case 'object':
        return Object.keys(wrapped.value).length > 0
      case 'array':
        return wrapped.value.length > 0
      case 'null':
        return false
      case 'widget':
      case 'function':
        return true
    }
  }

  /** Deep copy a field. */
  export function deepCopy<T extends Literal>(field: T): T {
    if (field === null || field === undefined) return field

    if (Values.isArray(field)) {
      return ([] as Literal[]).concat(field.map((v) => deepCopy(v))) as T
    } else if (Values.isObject(field)) {
      let result = dictionary<Literal>()
      for (let [key, value] of Object.entries(field)) result[key] = deepCopy(value)
      return result as T
    } else {
      return field
    }
  }

  export function isString(val: unknown): val is string {
    return typeof val == 'string'
  }

  export function isNumber(val: unknown): val is number {
    return typeof val == 'number'
  }

  export function isDate(val: unknown): val is DateTime {
    return val instanceof DateTime
  }

  export function isDuration(val: unknown): val is Duration {
    return val instanceof Duration
  }

  export function isNull(val: unknown): val is null | undefined {
    return val === null || val === undefined
  }

  export function isArray(val: unknown): val is Literal[] {
    return Array.isArray(val)
  }

  export function isBoolean(val: unknown): val is boolean {
    return typeof val === 'boolean'
  }

  export function isLink(val: unknown): val is Link {
    return val instanceof Link
  }

  export function isWidget(val: unknown): val is Widget {
    return val instanceof Widget
  }

  /** Checks if the given value is an object (and not any other dataview-recognized object-like type). */
  export function isObject(val: unknown): val is DataObject {
    return (
      typeof val == 'object' &&
      !isWidget(val) &&
      !isArray(val) &&
      !isDuration(val) &&
      !isDate(val) &&
      !isLink(val) &&
      val !== undefined &&
      !isNull(val)
    )
  }

  export function isFunction(val: unknown): val is FunctionImpl {
    return typeof val == 'function'
  }
}

///////////////
// Groupings //
///////////////

export namespace Groupings {
  /** Determines if the given group entry is a standalone value, or a grouping of sub-entries. */
  export function isElementGroup<T>(entry: T | GroupElement<T>): entry is GroupElement<T> {
    return (
      Values.isObject(entry) &&
      Object.keys(entry).length == 2 &&
      Object.hasOwn(entry, 'key') &&
      Object.hasOwn(entry, 'rows')
    )
  }

  /** Determines if the given array is a grouping array. */
  export function isGrouping<T>(entry: Grouping<T>): entry is GroupElement<T>[] {
    for (let element of entry) if (!isElementGroup(element)) return false

    return true
  }

  /** Count the total number of elements in a recursive grouping. */
  export function count<T>(elements: Grouping<T>): number {
    if (isGrouping(elements)) {
      let result = 0
      for (let subgroup of elements) result += count(subgroup.rows)
      return result
    } else {
      return elements.length
    }
  }
}

//////////
// LINK //
//////////

/** The Obsidian 'link', used for uniquely describing a file, header, or block. */
export class Link {
  /** The file path this link points to. */
  public path: string
  /** The display name associated with the link. */
  public display?: string
  /** The block ID or header this link points to within a file, if relevant. */
  public subpath?: string
  /** Is this link an embedded link (!)? */
  public embed: boolean
  /** The type of this link, which determines what 'subpath' refers to, if anything. */
  public type: 'file' | 'header' | 'block'

  /** Create a link to a specific file. */
  public static file(path: string, embed: boolean = false, display?: string) {
    return new Link({
      path,
      embed,
      display,
      subpath: undefined,
      type: 'file',
    })
  }

  public static infer(linkpath: string, embed: boolean = false, display?: string) {
    if (linkpath.includes('#^')) {
      let split = linkpath.split('#^')
      return Link.block(split[0], split[1], embed, display)
    } else if (linkpath.includes('#')) {
      let split = linkpath.split('#')
      return Link.header(split[0], split[1], embed, display)
    } else return Link.file(linkpath, embed, display)
  }

  /** Create a link to a specific file and header in that file. */
  public static header(path: string, header: string, embed?: boolean, display?: string) {
    // Headers need to be normalized to alpha-numeric & with extra spacing removed.
    return new Link({
      path,
      embed,
      display,
      subpath: normalizeHeaderForLink(header),
      type: 'header',
    })
  }

  /** Create a link to a specific file and block in that file. */
  public static block(path: string, blockId: string, embed?: boolean, display?: string) {
    return new Link({
      path,
      embed,
      display,
      subpath: blockId,
      type: 'block',
    })
  }

  private constructor(
    fields: Pick<Link, 'path' | 'type' | 'display' | 'subpath'> & { embed?: boolean },
  ) {
    this.path = fields.path
    this.type = fields.type
    this.embed = fields.embed ?? false
    this.display = fields.display
    this.subpath = fields.subpath
  }

  /** Checks for link equality (i.e., that the links are pointing to the same exact location). */
  public equals(other: Link): boolean {
    if (other == undefined || other == null) return false

    return this.path == other.path && this.type == other.type && this.subpath == other.subpath
  }

  /** Convert this link to it's markdown representation. */
  public toString(): string {
    return this.markdown()
  }

  /** Convert this link to a raw object which is serialization-friendly. */
  public toObject(): Pick<Link, 'path' | 'type' | 'subpath' | 'display' | 'embed'> {
    return {
      path: this.path,
      type: this.type,
      subpath: this.subpath,
      display: this.display,
      embed: this.embed,
    }
  }

  /** Update this link with a new path. */
  public withPath(path: string) {
    return new Link({ ...this, path })
  }

  /** Return a new link which points to the same location but with a new display value. */
  public withDisplay(display?: string) {
    return new Link({ ...this, display })
  }

  /** Convert a file link into a link to a specific header. */
  public withHeader(header: string) {
    return Link.header(this.path, header, this.embed, this.display)
  }

  /** Convert any link into a link to its file. */
  public toFile() {
    return Link.file(this.path, this.embed, this.display)
  }

  /** Convert this link into an embedded link. */
  public toEmbed(): Link {
    if (this.embed) {
      return this
    } else {
      let link = new Link(this)
      link.embed = true
      return link
    }
  }

  /** Convert this link into a non-embedded link. */
  public fromEmbed(): Link {
    if (!this.embed) {
      return this
    } else {
      let link = new Link(this)
      link.embed = false
      return link
    }
  }

  /** Convert this link to markdown so it can be rendered. */
  public markdown(): string {
    let result = (this.embed ? '!' : '') + '[[' + this.obsidianLink()

    if (this.display) {
      result += '|' + this.display
    } else {
      result += '|' + getFileTitle(this.path)
      if (this.type == 'header' || this.type == 'block') result += ' > ' + this.subpath
    }

    result += ']]'
    return result
  }

  /** Convert the inner part of the link to something that Obsidian can open / understand. */
  public obsidianLink(): string {
    const escaped = this.path.replaceAll('|', '\\|')
    if (this.type == 'header') return escaped + '#' + this.subpath?.replaceAll('|', '\\|')
    if (this.type == 'block') return escaped + '#^' + this.subpath?.replaceAll('|', '\\|')
    else return escaped
  }

  /** The stripped name of the file this link points to. */
  public fileName(): string {
    return getFileTitle(this.path).replace('.md', '')
  }
}

/////////////////
// WIDGET BASE //
/////////////////

/**
 * A DQL widget describes a value like an external link without depending on a renderer.
 */
export abstract class Widget {
  public constructor(public $widget: string) {}

  /**
   * Return a Markdown representation for use by expression functions such as string().
   */
  public abstract markdown(): string
}

/** A trivial widget which renders a (key, value) pair, and allows accessing the key and value. */
export class ListPairWidget extends Widget {
  public constructor(
    public key: Literal,
    public value: Literal,
  ) {
    super('dataview:list-pair')
  }

  public override markdown(): string {
    return `${Values.toString(this.key)}: ${Values.toString(this.value)}`
  }
}

/** A simple widget which renders an external link. */
export class ExternalLinkWidget extends Widget {
  public constructor(
    public url: string,
    public display?: string,
  ) {
    super('dataview:external-link')
  }

  public override markdown(): string {
    return `[${this.display ?? this.url}](${this.url})`
  }
}

export namespace Widgets {
  /** Create a list pair widget matching the given key and value. */
  export function listPair(key: Literal, value: Literal): ListPairWidget {
    return new ListPairWidget(key, value)
  }

  /** Create an external link widget which renders an external Obsidian link. */
  export function externalLink(url: string, display?: string): ExternalLinkWidget {
    return new ExternalLinkWidget(url, display)
  }

  /** Checks if the given widget is a list pair widget. */
  export function isListPair(widget: Widget): widget is ListPairWidget {
    return widget.$widget === 'dataview:list-pair'
  }

  export function isExternalLink(widget: Widget): widget is ExternalLinkWidget {
    return widget.$widget === 'dataview:external-link'
  }

  /** Determines if the given widget is any kind of built-in widget with special rendering handling. */
  export function isBuiltin(widget: Widget): boolean {
    return isListPair(widget) || isExternalLink(widget)
  }
}
