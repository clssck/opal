// Candidate extensions for a filename, longest compound first so a theme can
// prefer "*.test.ts" over "*.ts".
//   "component.test.ts" -> ["test.ts", "ts"]
//   "Foo.md"            -> ["md"]
//   ".env" / "Makefile" -> []  (leading dot is not an extension, matching extOf)
export function extensionCandidates(name: string): string[] {
  const lower = name.toLowerCase()
  const out: string[] = []
  // Start past index 0 so a leading-dot name (".env") is treated as extensionless.
  let idx = lower.indexOf('.', 1)
  while (idx >= 0 && idx < lower.length - 1) {
    out.push(lower.slice(idx + 1))
    idx = lower.indexOf('.', idx + 1)
  }
  return out
}
