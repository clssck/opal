// Resolve relative asset URLs (e.g. the KaTeX font files referenced by the
// bundled katex stylesheet) against a base URL. PDF export writes its stylesheet
// into an about:blank print iframe whose own base is about:blank, so relative or
// root-absolute url() refs that work in the main document would otherwise fail to
// load there. Absolute (scheme), protocol-relative, data:, blob:, and fragment
// refs are left untouched.
const CSS_URL_RE = /url\(\s*(['"]?)([^'")]+)\1\s*\)/g

export function absolutizeCssUrls(css: string, base: string): string {
  return css.replace(CSS_URL_RE, (match, quote: string, ref: string) => {
    const trimmed = ref.trim()
    if (trimmed === '' || /^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(trimmed)) return match
    try {
      return `url(${quote}${new URL(trimmed, base).href}${quote})`
    } catch {
      return match
    }
  })
}
