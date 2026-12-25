/// <reference types="bun" />

// The community installer only downloads main.js, styles.css and manifest.json.
const notices = new Map<string, string>()
const tableNotices = await Bun.file('dist/table-licenses.txt').text()
notices.set('table-licenses.txt', tableNotices)
for (const name of ['LICENSE', 'OFL.txt']) {
  notices.set(name, await Bun.file(`dist/${name}`).text())
}

notices.set('Apache-2.0', await Bun.file('../../licenses/Apache-2.0.txt').text())
notices.set(
  'Data Pipeline icons',
  await Bun.file('../../tools/asset-pipeline/src/data-pack/LICENSE').text(),
)

// Use the resolved package copies, including transitive dependencies, not just package.json.
type Output = { inputs: Record<string, { bytesInOutput: number }> }
const { outputs }: { outputs: Record<string, Output> } = await Bun.file('build-graph.local').json()
const packages = new Set<string>()
for (const output of Object.values(outputs)) {
  for (const [file, input] of Object.entries(output.inputs)) {
    if (!input.bytesInOutput) continue
    const root = file.replaceAll('\\', '/').match(/^.*node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0]
    if (!root) continue
    packages.add(root)
    if (file.endsWith('.js') && file.includes('/dist/')) {
      const legal = Bun.file(`${file}.LEGAL.txt`)
      const name = file.slice(file.lastIndexOf('/') + 1)
      if (await legal.exists()) notices.set(`${name}.LEGAL.txt`, await legal.text())
    }
  }
}

for (const root of packages) {
  const { name, version } = await Bun.file(`${root}/package.json`).json()
  // Glob's file filter would skip symlinked licenses.
  const entries = await Array.fromAsync(new Bun.Glob('*').scan({ cwd: root, onlyFiles: false }))
  const files = entries.filter((f) => /^(licen[cs]e|copying|notice|copyrightnotice)\b/i.test(f))
  if (!files.length) throw new Error(`Missing license for ${name}@${version}`)
  for (const file of files) {
    const text = await Bun.file(`${root}/${file}`).text()
    if (!tableNotices.includes(text)) notices.set(`${name}@${version} ${file}`, text)
  }
}

// Bun.write replaces the file, so read the whole bundle first.
const bundle: BlobPart[] = [await Bun.file('dist/main.js').bytes()]
for (const [label, notice] of [...notices].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
  const text = notice.replaceAll('*/', '* /')
  bundle.push(`\n/*! ${label}\n${text}\n*/\n`)
}
await Bun.write('dist/main.js', new Blob(bundle))

// Obsidian Sync Standard applies its file limit to each installed asset.
for (const file of ['main.js', 'styles.css']) {
  const size = Bun.file(`dist/${file}`).size
  if (size > 5_000_000) throw new Error(`${file} (${size} bytes) exceeds the 5 MB sync limit`)
}
