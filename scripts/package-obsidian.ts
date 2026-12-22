import { mkdir, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { $ } from 'bun'

const destination = process.argv[2]
if (!destination) throw new Error('Usage: bun run package:obsidian <new-directory>')
const out = resolve(destination)
const revision = (await $`git rev-parse --verify HEAD`.text()).trim()
// Never overlay an existing checkout, including a previous export.
await mkdir(out)
const inputs = [
  '.github/workflows/plugin.yml',
  '.gitignore',
  '.oxlintrc.json',
  'FEATURES.md',
  'LICENSE',
  'MANUAL_TEST.md',
  'README.md',
  'apps/obsidian',
  'assets',
  'bun.lock',
  'bunfig.toml',
  'fixtures',
  'licenses',
  'manifest.json',
  'package.json',
  'packages',
  'tools/asset-pipeline/src/data-pack/LICENSE',
  'tsconfig.base.json',
  'tsconfig.json',
  'versions.json',
]
const archive = resolve(out, 'source.tar')
await $`git archive --format=tar --output=${archive} ${revision} -- ${inputs}`
await $`tar -xf ${archive} -C ${out}`
await unlink(archive)
await Bun.write(resolve(out, 'SOURCE_REVISION'), `${revision}\n`)

const manifest = Bun.file(resolve(out, 'package.json'))
const pkg = await manifest.json()
pkg.workspaces = [
  'apps/obsidian',
  ...pkg.workspaces.filter((p: string) => p.startsWith('packages/')),
]
pkg.scripts = {
  build: 'bun run build:obsidian',
  'build:obsidian': pkg.scripts['build:obsidian'],
  typecheck: pkg.scripts.typecheck,
  test: pkg.scripts['test:shared'],
  lint: pkg.scripts.lint,
  check: pkg.scripts.check,
}
await Bun.write(manifest, JSON.stringify(pkg, null, 2) + '\n')
const config = Bun.file(resolve(out, 'tsconfig.json'))
const ts = await config.json()
ts.references = ts.references.filter(
  ({ path }: { path: string }) => path === 'apps/obsidian' || path.startsWith('packages/'),
)
await Bun.write(config, JSON.stringify(ts, null, 2) + '\n')
// Prune the Web and tooling dependency graph without upgrading shared versions.
await $`bun install --lockfile-only --ignore-scripts`.cwd(out)
await $`bun fmt --no-config package.json tsconfig.json`.cwd(out)
