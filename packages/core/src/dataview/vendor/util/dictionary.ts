/** Copy only own enumerable properties into a dictionary without a prototype setter. */
export function dictionary<T>(
  source?: Readonly<Record<string, T>>,
  overrides?: Readonly<Record<string, T>>,
): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, source, overrides)
}

// Rows that hold enumerable accessors, with the keys that may be accessors. Reading
// every key's descriptor costs several times a plain copy, so only the named keys pay it.
const accessorRows = new WeakMap<object, { original: object; keys: readonly string[] }>()

/** Declare that `row` holds enumerable accessors under `keys`, which lazyDictionary() must not run when copying. */
export function markAccessorRow(row: object, keys: readonly string[]): void {
  accessorRows.set(row, { original: row, keys })
}

/**
 * Copy a row like `dictionary(source)`, but keep accessors of a registered row lazy.
 * Page rows expose `file` as an enumerable getter that builds the expensive file
 * object, and FLATTEN or a lambda would otherwise run it for every row, even rows
 * that a later WHERE or LIMIT discards. The first read (or write) turns the copy's
 * accessor into a plain data property, so values, key order and overrides match
 * Object.assign. An unregistered row is copied eagerly, exactly like dictionary().
 */
export function lazyDictionary<T>(source: Readonly<Record<string, T>>): Record<string, T> {
  const accessors = accessorRows.get(source)
  if (!accessors) return dictionary(source)
  const target = Object.create(null) as Record<PropertyKey, T>
  accessorRows.set(target, accessors)
  for (const key of Object.keys(source)) {
    // A copy must never invoke an intermediate copy's setter or memoizing
    // getter: that could resurrect a deleted key or overwrite a later edit.
    const descriptor: TypedPropertyDescriptor<T> | undefined =
      accessors.keys.includes(key) && Object.getOwnPropertyDescriptor(source, key)!.get
        ? Object.getOwnPropertyDescriptor(accessors.original, key)
        : undefined
    const read = descriptor?.get
    if (!read) {
      target[key] = source[key]
      continue
    }
    const settle = (value: T) => {
      Object.defineProperty(target, key, {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      })
      return value
    }
    Object.defineProperty(target, key, {
      get: () => settle(read.call(accessors.original)),
      set: settle,
      enumerable: true,
      configurable: true,
    })
  }
  for (const key of Object.getOwnPropertySymbols(source))
    if (Object.prototype.propertyIsEnumerable.call(source, key))
      target[key] = (source as Record<PropertyKey, T>)[key]
  return target
}

/** Resolve an exact own key first, then an own key ignoring case (Opal field matching). */
export function fieldKey(
  record: Readonly<Record<string, unknown>>,
  name: string,
): string | undefined {
  if (Object.hasOwn(record, name)) return name
  const lower = name.toLowerCase()
  for (const key in record) {
    if (Object.hasOwn(record, key) && key.toLowerCase() === lower) return key
  }
  return undefined
}

/**
 * Look up a field of `dictionary(base, overrides)` without building the merged copy.
 * Exact keys win, then the first case-insensitive match in the merged key order:
 * every `base` key (valued by its override, if any), then the remaining override keys.
 */
export function mergedValue<T>(
  base: Readonly<Record<string, T>>,
  overrides: Readonly<Record<string, T>>,
  name: string,
): T | undefined {
  if (Object.hasOwn(overrides, name)) return overrides[name]
  if (Object.hasOwn(base, name)) return base[name]
  const lower = name.toLowerCase()
  for (const key in base)
    if (Object.hasOwn(base, key) && key.toLowerCase() === lower)
      return Object.hasOwn(overrides, key) ? overrides[key] : base[key]
  for (const key in overrides)
    if (Object.hasOwn(overrides, key) && key.toLowerCase() === lower) return overrides[key]
  return undefined
}
