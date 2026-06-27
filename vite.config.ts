import { readFile } from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import solid from 'vite-plugin-solid'

// Privacy-first Content-Security-Policy. The keystone is `connect-src 'none'`:
// the shipped app cannot make ANY network request (no fetch/XHR/WebSocket/
// beacon), to its own static host or anywhere else, so a user's vault content
// can never leave their device. Remote images are blocked too (no tracking
// pixels); local attachments load via blob: URLs. Module/worker/style/image
// asset loads are governed by script-/worker-/style-/img-src, not connect-src.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  'img-src data: blob:',
  "font-src 'self' data:",
  "connect-src 'none'",
  "worker-src 'self' blob:",
  "base-uri 'self'",
  "form-action 'none'",
  "object-src 'none'",
  "manifest-src 'self'",
].join('; ')

// Inject the CSP into the built HTML only — dev keeps HMR (which needs inline
// scripts / a websocket) working.
const cspPlugin: Plugin = {
  name: 'opal-csp',
  apply: 'build',
  transformIndexHtml(html) {
    return html.replace(
      '</title>',
      `</title>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
    )
  },
}

// Inline a .wasm import (`...?inline-bytes`) as a Uint8Array baked into the JS
// bundle, so SQLite is instantiated from memory (Module.wasmBinary) and the app
// never fetches the binary at runtime — required because the CSP above sets
// `connect-src 'none'`. ~1.1MB base64 lives in the worker chunk; no network.
const WASM_SUFFIX = '?inline-bytes'
function inlineWasm(): Plugin {
  return {
    name: 'opal-inline-wasm',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!source.endsWith(`.wasm${WASM_SUFFIX}`)) return null
      const resolved = await this.resolve(source.slice(0, -WASM_SUFFIX.length), importer, {
        skipSelf: true,
      })
      return resolved ? resolved.id + WASM_SUFFIX : null
    },
    async load(id) {
      if (!id.endsWith(`.wasm${WASM_SUFFIX}`)) return null
      const b64 = (await readFile(id.slice(0, -WASM_SUFFIX.length))).toString('base64')
      return `const B64=${JSON.stringify(b64)}\nexport default Uint8Array.from(atob(B64),(c)=>c.charCodeAt(0))`
    },
  }
}

// base: './' keeps asset URLs relative so Opal works on any static host
// (GitHub Pages subpaths, Netlify, Vercel) with zero config.
// es2022 target parses on enterprise-lagged Edge so feature detection can run.
export default defineConfig({
  base: './',
  resolve: { alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [inlineWasm(), solid(), cspPlugin],
  worker: { format: 'es', plugins: () => [inlineWasm()] },
  build: { target: 'es2022' },
})
