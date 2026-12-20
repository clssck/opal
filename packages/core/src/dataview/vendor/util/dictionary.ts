/** Copy only own enumerable properties into a dictionary without a prototype setter. */
export function dictionary<T>(
  source?: Readonly<Record<string, T>>,
  overrides?: Readonly<Record<string, T>>,
): Record<string, T> {
  return Object.assign(Object.create(null) as Record<string, T>, source, overrides)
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
