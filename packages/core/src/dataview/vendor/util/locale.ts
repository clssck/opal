declare const navigator: { language?: string } | undefined

/** Test-environment-friendly function which fetches the current system locale. */
export function currentLocale(): string {
  return typeof navigator === 'undefined' ? 'en-US' : (navigator?.language ?? 'en-US')
}
