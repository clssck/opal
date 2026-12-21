import { expect, test as base, type BrowserType, type Page } from '@playwright/test'
import { spawn } from 'node:child_process'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { dashboard } from './dashboard'

export { expect }

const executable =
  process.env.OBSIDIAN_BIN ??
  (process.platform === 'darwin'
    ? '/Applications/Obsidian.app/Contents/MacOS/Obsidian'
    : 'obsidian')

async function seed(root: string, vault: string) {
  const settings = join(vault, '.obsidian')
  const plugin = join(settings, 'plugins', 'opal')
  await mkdir(plugin, { recursive: true })
  await mkdir(join(vault, 'Archive'))
  await mkdir(join(root, 'profile'))
  for (const file of ['manifest.json', 'main.js', 'styles.css', 'OFL.txt', 'table-licenses.txt']) {
    await copyFile(new URL(`../../apps/obsidian/dist/${file}`, import.meta.url), join(plugin, file))
  }
  await writeFile(
    join(root, 'profile', 'obsidian.json'),
    JSON.stringify({
      updateDisabled: true,
      vaults: { ba5eba11ba5eba15: { path: vault, ts: Date.now(), open: true } },
    }),
  )
  await writeFile(join(settings, 'community-plugins.json'), '["opal"]')
  await writeFile(join(vault, 'Survey.md'), dashboard)
  await writeFile(
    join(settings, 'app.json'),
    JSON.stringify({ defaultViewMode: 'source', livePreview: true }),
  )
  await writeFile(
    join(vault, 'Field notes.md'),
    `# Field notes

Maple, willow and ginkgo along the canal. See [[Research]].

## Observations

| Species | Location | Count |
| --- | --- | ---: |
| Maple | South | 3 |
| Willow | North | 12 |

## Related notes

\`\`\`dataview
TABLE region, status FROM #survey
\`\`\`

\`\`\`tasks
not done
\`\`\`
`,
  )
  await writeFile(
    join(vault, 'Research.md'),
    `---
region: South
status: Active
---
# Research

#survey

- [ ] Photograph leaves
`,
  )
  await writeFile(
    join(vault, 'Archive', 'October.md'),
    `---
region: North
status: Complete
---
#survey
`,
  )
}

// Only connect to the socket advertised by our own child. Never discover or
// reuse a running Obsidian instance, its plugin directory or its vaults.
async function withObsidian(
  chromium: BrowserType,
  profile: string,
  use: (page: Page) => Promise<void>,
) {
  const child = spawn(
    executable,
    [
      `--user-data-dir=${profile}`,
      '--tag=obsidian-launcher',
      '--remote-debugging-address=127.0.0.1',
      '--remote-debugging-port=0',
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND',
      '--disable-background-timer-throttling',
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--use-mock-keychain',
      '--password-store=basic',
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  )
  const closed = Promise.withResolvers<void>()
  const endpoint = Promise.withResolvers<string>()
  child.once('close', () => closed.resolve())
  child.once('error', endpoint.reject)
  child.once('exit', () =>
    endpoint.reject(new Error('Obsidian quit before opening its debug socket')),
  )
  const logs = createInterface({ input: child.stderr })
  logs.on('line', (line) => {
    const match = line.match(
      /^DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/\S+)/,
    )
    if (match) endpoint.resolve(match[1])
  })
  const timer = setTimeout(() => endpoint.reject(new Error('Obsidian did not start')), 10000)
  try {
    const browser = await chromium.connectOverCDP(await endpoint.promise, {
      noDefaults: true,
      timeout: 5000,
    })
    try {
      const context = browser.contexts()[0]
      // Settings may also be a page in the default context.
      const workspace = () =>
        context.pages().find((page) => page.url().startsWith('app://obsidian.md/index.html'))
      await expect.poll(workspace).toBeDefined()
      const page = workspace()!
      const errors: Error[] = []
      context.on('weberror', (event) => errors.push(event.error()))
      await expect(page.locator('.nav-file-title[data-path="Field notes.md"]')).toBeVisible()
      // Only this fresh profile and our own staged plugin are in scope.
      const trust = page.getByRole('button', {
        name: 'Trust author and enable plugins',
        exact: true,
      })
      const ribbon = page.locator('.workspace-ribbon [aria-label="Open Opal canvas"]')
      await expect(trust.or(ribbon).first()).toBeVisible()
      if (await trust.isVisible()) await trust.click()
      await expect(ribbon).toBeVisible()
      await use(page)
      expect(errors).toEqual([])
    } finally {
      await browser.close()
    }
  } finally {
    clearTimeout(timer)
    logs.close()
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed.promise
  }
}

type Desktop = { vault: string; obsidian: Page }

export const test = base.extend<Desktop & { desktop: Desktop }>({
  desktop: async ({ playwright }, use) => {
    const root = await mkdtemp(join(tmpdir(), 'opal-e2e-'))
    const vault = join(root, 'vault')
    try {
      await seed(root, vault)
      await withObsidian(playwright.chromium, join(root, 'profile'), (obsidian) =>
        use({ vault, obsidian }),
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
  vault: async ({ desktop }, use) => use(desktop.vault),
  obsidian: async ({ desktop }, use) => use(desktop.obsidian),
})
