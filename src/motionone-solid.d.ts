// @motionone/solid ships its declarations at dist/types/index.d.ts but its
// package.json "exports" map has no "types" condition, so TypeScript's
// "bundler" module resolution can't find them (the import would be implicitly
// `any` and error under strict). A shorthand ambient declaration resolves the
// module — same convention shims.d.ts uses for untyped deps.
declare module '@motionone/solid'
