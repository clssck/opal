/** Test-environment-friendly function which fetches the current system locale. */
export function currentLocale(): string {
  // Read the host language without requiring DOM types in core.
  const host = globalThis as typeof globalThis & { navigator?: { language?: string } }
  return host.navigator?.language ?? 'en-US'
}
