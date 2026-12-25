// SQLite WASM binary inlined as bytes by the inlineWasm plugin in vite.config.ts.
declare module '*.wasm?inline-bytes' {
  const bytes: Uint8Array<ArrayBuffer>
  export default bytes
}
