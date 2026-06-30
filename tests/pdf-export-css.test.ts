import { describe, expect, it } from 'vitest'
import { absolutizeCssUrls } from '../src/pdfExportCss'

describe('absolutizeCssUrls', () => {
  const base = 'https://app.example/opal/'

  it('resolves relative font URLs against the base', () => {
    expect(absolutizeCssUrls('@font-face{src:url(fonts/KaTeX_Main.woff2)}', base)).toBe(
      '@font-face{src:url(https://app.example/opal/fonts/KaTeX_Main.woff2)}',
    )
    expect(absolutizeCssUrls("a{background:url('./img/x.png')}", base)).toBe(
      "a{background:url('https://app.example/opal/img/x.png')}",
    )
  })

  it('roots absolute-path URLs at the origin (about:blank cannot)', () => {
    expect(absolutizeCssUrls('a{src:url(/assets/x.woff2)}', base)).toBe(
      'a{src:url(https://app.example/assets/x.woff2)}',
    )
  })

  it('leaves data:, blob:, http(s):, protocol-relative, and fragment URLs untouched', () => {
    const css =
      'a{src:url(data:font/woff2;base64,AAAA)}b{src:url(https://cdn/x.woff2)}c{clip-path:url(#clip)}d{src:url(blob:abc)}e{src:url(//cdn/y.woff2)}'
    expect(absolutizeCssUrls(css, base)).toBe(css)
  })

  it('preserves the original quote style', () => {
    expect(absolutizeCssUrls('a{src:url("fonts/x.woff2")}', base)).toBe(
      'a{src:url("https://app.example/opal/fonts/x.woff2")}',
    )
  })
})
