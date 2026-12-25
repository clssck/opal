const packageDir = (name: string, from: string) =>
  Bun.resolveSync(`${name}/package.json`, from).slice(0, -'/package.json'.length)

// Run from the host's build directory. Resolve from the calculator, not from
// the host: Bun's isolated install keeps its transitive dependencies private.
const calculator = '@tgrosinger/md-advanced-tables'
const base = packageDir(calculator, import.meta.dir)
const notices = []
for (const name of [calculator, 'decimal.js', 'ebnf', 'lodash', 'meaw']) {
  const root = name === calculator ? base : packageDir(name, base)
  const file = name === 'decimal.js' ? 'LICENCE.md' : 'LICENSE'
  notices.push(`${name}\n\n${await Bun.file(`${root}/${file}`).text()}`)
}
notices.push(
  `Dataview 0.5.70 (blacksmithgu/obsidian-dataview)\n\n${await Bun.file(`${import.meta.dir}/src/dataview/vendor/LICENSE.txt`).text()}`,
)
for (const [name, file, parent] of [
  ['chrono-node', 'LICENSE.txt'],
  ['dayjs', 'LICENSE', 'chrono-node'],
  ['rrule', 'LICENCE'],
  ['tslib', 'LICENSE.txt', 'rrule'],
  ['safe-regex2', 'LICENSE'],
  ['ret', 'LICENSE', 'safe-regex2'],
  ['emoji-regex', 'LICENSE-MIT.txt'],
  ['luxon', 'LICENSE.md'],
  ['markdown-it', 'LICENSE'],
  ['papaparse', 'LICENSE'],
  ['parsimmon', 'LICENSE'],
  ['remove-markdown', 'LICENSE'],
]) {
  const from = parent ? packageDir(parent, import.meta.dir) : import.meta.dir
  const root = packageDir(name, from)
  notices.push(`${name}\n\n${await Bun.file(`${root}/${file}`).text()}`)
}
await Bun.write('dist/table-licenses.txt', notices.join('\n\n'))
