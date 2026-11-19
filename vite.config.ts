import * as fs from 'node:fs/promises'
import { fileURLToPath, URL } from 'node:url'
import { defineConfig, type Plugin } from 'vite'
import solid from 'vite-plugin-solid'
import { opalServiceWorkerPlugin } from './pwa/vite-plugin.ts'

// Privacy-first Content-Security-Policy. The keystone is `connect-src 'none'`:
// the production app cannot use connection APIs (fetch/XHR/WebSocket/beacon) to
// send vault content to its own static host or elsewhere. Remote images are
// blocked too (no tracking pixels); local attachments load via blob: URLs.
// Module/worker/style/font asset loads are governed by their own CSP directives.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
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

// vite-plugin-solid tells Rolldown's dependency scanner to preserve JSX, but the
// scanner then re-parses that output with JSX disabled and aborts, so dev skips
// pre-bundling and serves lucide-solid as thousands of separate modules. The
// scan only collects imports; classic-runtime JSX parses and adds none.
const depScanJsxPlugin: Plugin = {
  name: 'opal-dep-scan-jsx',
  apply: 'serve',
  config: () => ({
    optimizeDeps: { rolldownOptions: { transform: { jsx: { runtime: 'classic' } } } },
  }),
}

// Inline a .wasm import (`...?inline-bytes`) as a Uint8Array baked into the JS
// bundle, so SQLite is instantiated from memory (Module.wasmBinary) and no
// runtime connection is needed for the binary under `connect-src 'none'`.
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
      const b64 = (await fs.readFile(id.slice(0, -WASM_SUFFIX.length))).toString('base64')
      return `const B64=${JSON.stringify(b64)}\nexport default Uint8Array.from(atob(B64),(c)=>c.charCodeAt(0))`
    },
  }
}

const MARKDOWN_CHUNK_MAX = 420 * 1024
const markdownChunkGroups = [
  {
    name: 'markdown-parser',
    test: /node_modules[\\/](?:markdown-it(?:[\\/]|-)|linkify-it[\\/]|mdurl[\\/]|uc\.micro[\\/]|entities[\\/])/,
    maxSize: MARKDOWN_CHUNK_MAX,
  },
  {
    name: 'markdown-highlight',
    test: /node_modules[\\/]highlight\.js[\\/]/,
    maxSize: MARKDOWN_CHUNK_MAX,
  },
  {
    name: 'markdown-katex',
    test: /node_modules[\\/]katex[\\/]/,
    maxSize: MARKDOWN_CHUNK_MAX,
  },
  {
    name: 'markdown-sanitize',
    test: /node_modules[\\/]dompurify[\\/]/,
    maxSize: MARKDOWN_CHUNK_MAX,
  },
  {
    name: 'markdown-yaml',
    test: /node_modules[\\/]js-yaml[\\/]/,
    maxSize: MARKDOWN_CHUNK_MAX,
  },
]

// base: './' keeps asset URLs relative so Opal works on any static host
// (GitHub Pages subpaths, Netlify, Vercel) with zero config.
// es2022 target parses on enterprise-lagged Edge so feature detection can run.
export default defineConfig({
  base: './',
  resolve: { alias: { '~': fileURLToPath(new URL('./src', import.meta.url)) } },
  plugins: [inlineWasm(), solid(), depScanJsxPlugin, cspPlugin, opalServiceWorkerPlugin()],
  worker: { format: 'es', plugins: () => [inlineWasm()] },
  build: {
    target: 'es2022',
    rolldownOptions: {
      output: {
        codeSplitting: { groups: markdownChunkGroups },
      },
    },
  },
})
