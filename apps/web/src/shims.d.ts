// Type shims for markdown-it plugins that ship without their own types.
declare module 'markdown-it-task-lists'
declare module 'markdown-it-footnote'
declare module 'markdown-it-texmath'

// SQLite WASM binary inlined as bytes by the inlineWasm plugin in vite.config.ts.
declare module '*.wasm?inline-bytes' {
  const bytes: Uint8Array<ArrayBuffer>
  export default bytes
}
