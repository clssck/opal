import { dirname, join } from 'node:path'

// Run from the host's build directory. Resolve from the calculator, not from
// the host: Bun's isolated install keeps its transitive dependencies private.
const calculator = '@tgrosinger/md-advanced-tables'
const base = dirname(Bun.resolveSync(`${calculator}/package.json`, import.meta.dir))
const notices = []
for (const name of [calculator, 'decimal.js', 'ebnf', 'lodash', 'meaw']) {
  const root = name === calculator ? base : dirname(Bun.resolveSync(`${name}/package.json`, base))
  const file = name === 'decimal.js' ? 'LICENCE.md' : 'LICENSE'
  notices.push(`${name}\n\n${await Bun.file(join(root, file)).text()}`)
}
notices.push(
  `Dataview 0.5.70 (blacksmithgu/obsidian-dataview)\n\n${await Bun.file(join(import.meta.dir, 'src/dataview/vendor/LICENSE.txt')).text()}`,
)
for (const [name, file] of [
  ['emoji-regex', 'LICENSE-MIT.txt'],
  ['luxon', 'LICENSE.md'],
  ['markdown-it', 'LICENSE'],
  ['papaparse', 'LICENSE'],
  ['parsimmon', 'LICENSE'],
  ['remove-markdown', 'LICENSE'],
]) {
  const root = dirname(Bun.resolveSync(`${name}/package.json`, import.meta.dir))
  notices.push(`${name}\n\n${await Bun.file(join(root, file)).text()}`)
}
await Bun.write('dist/table-licenses.txt', notices.join('\n\n'))
