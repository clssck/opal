import * as fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const viteConfig = fs.readFileSync(new URL('../vite.config.ts', import.meta.url), 'utf8')
const caddyConfig = fs.readFileSync(new URL('../Caddyfile', import.meta.url), 'utf8')
const caddyPolicies = [...caddyConfig.matchAll(/Content-Security-Policy "([^"]+)"/g)].map(
  (match) => match[1],
)
const globalHeaders = caddyConfig.match(/^\theader \{\n([\s\S]*?)^\t\}/m)?.[1] ?? ''

describe('PWA deployment policy', () => {
  it('denies framing with modern and legacy response controls', () => {
    expect(caddyPolicies.length).toBeGreaterThan(0)
    for (const policy of caddyPolicies) expect(policy).toContain("frame-ancestors 'none'")
    expect(globalHeaders).toContain('X-Frame-Options "DENY"')
  })

  it('allows same-origin install icons while document connections stay disabled', () => {
    expect(viteConfig).toContain('"img-src \'self\' data: blob:"')
    expect(viteConfig).toContain('"connect-src \'none\'"')
    expect(caddyPolicies[0]).toContain("img-src 'self' data: blob:")
    expect(caddyPolicies[0]).toContain("connect-src 'none'")
  })

  it('gives root and nested service workers a same-origin connection override', () => {
    const matcherPattern = caddyConfig.match(
      /@service_worker path_regexp service_worker_path (\S+)/,
    )?.[1]
    expect(matcherPattern).toBe('/sw\\.js$')

    const serviceWorkerPath = new RegExp(matcherPattern ?? '(?!)')
    expect(serviceWorkerPath.test('/sw.js')).toBe(true)
    expect(serviceWorkerPath.test('/opal/sw.js')).toBe(true)
    expect(serviceWorkerPath.test('/opal/sw.js.map')).toBe(false)
    expect(caddyPolicies[1]).toContain("connect-src 'self'")
    expect(caddyConfig).toMatch(/header @service_worker \{[\s\S]*?Cache-Control "no-cache"/)
  })
})
