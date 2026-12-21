import { stressVault } from './stress'
import { expect, test } from './web'

test('cold Web vault, full-text search and live Dataview', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const { count, rounds, notes, dashboard, expected, needle, target } = stressVault()
  await page.goto('/')
  const open = page.getByRole('button', { name: 'Open demo vault', exact: true })
  await expect(open).toBeVisible()
  // Seed the empty OPFS origin before starting the timer. No picker or real vault.
  await page.evaluate(
    async ({ notes, dashboard, module }) => {
      const { DEMO_VAULT_DIR } = await import(module)
      const root = await navigator.storage.getDirectory()
      const vault = await root.getDirectoryHandle(DEMO_VAULT_DIR, { create: true })
      const folder = await vault.getDirectoryHandle('notes', { create: true })
      async function write(dir: FileSystemDirectoryHandle, name: string, text: string) {
        const handle = await dir.getFileHandle(name, { create: true })
        const stream = await handle.createWritable()
        await stream.write(text)
        await stream.close()
      }
      await write(vault, 'Dashboard.md', dashboard)
      const queue = notes.values()
      await Promise.all(
        Array.from({ length: 12 }, async () => {
          for (const note of queue)
            await write(folder, note.path.slice('notes/'.length), note.content)
        }),
      )
    },
    { notes, dashboard, module: '/src/vault/demo.ts' },
  )

  const cdp = await page.context().newCDPSession(page)
  const heap = async () => {
    await cdp.send('HeapProfiler.collectGarbage')
    return (await cdp.send('Runtime.getHeapUsage')).usedSize
  }
  const beforeBytes = await heap()
  const start = performance.now()
  await open.click()
  const board = page.getByRole('treeitem', { name: 'Dashboard', exact: true })
  const store = '/src/store.ts'
  const elapsed = () => performance.now() - start
  const [explorerMs, index] = await Promise.all([
    board.waitFor({ timeout: 60_000 }).then(elapsed),
    page
      .evaluate(async (module) => {
        const { state } = await import(module)
        // Frame-sampled milestones: a fast scan can cross both in one frame.
        while (!state.index.total && state.metadataHealth.status !== 'ready') {
          if (state.metadataHealth.status === 'failed') throw new Error('Vault discovery failed')
          await new Promise(requestAnimationFrame)
        }
        const discovered = performance.now()
        while (state.metadataHealth.status !== 'ready') {
          if (state.metadataHealth.status === 'failed') throw new Error('Vault indexing failed')
          await new Promise(requestAnimationFrame)
        }
        return { scanMs: performance.now() - discovered, total: state.index.total }
      }, store)
      .then(({ scanMs, total }) => ({ indexReadyMs: elapsed(), scanMs, total })),
  ])
  expect(index.total).toBe(count + 1)
  const indexedBytes = await heap()
  const searchMs: number[] = []
  // Use one renderer clock from input through the first frame with the hit.
  // The outer Playwright timer also includes filling the field and the CDP round trip.
  const timings = await page.evaluateHandle(
    async ({ store, needle }) => {
      // The live store belongs to the Vite page, not the Playwright process.
      const { getMetadata } = await import(store)
      const client: { search: (query: string, limit?: number) => Promise<unknown> } = getMetadata()
      const original = client.search
      let input = 0
      let sent = 0
      let received = 0
      const capture = (event: Event) => {
        if (event.target instanceof HTMLInputElement && event.target.value === needle) {
          input = performance.now()
          sent = received = 0
        }
      }
      document.addEventListener('input', capture, true)
      client.search = function (query, limit) {
        const start = performance.now()
        const result = original.call(this, query, limit)
        if (query === needle) {
          sent = start
          void result.then(
            () => {
              if (start === sent) received = performance.now()
            },
            () => {},
          )
        }
        return result
      }
      return {
        sample() {
          if (!document.querySelector('.ov-search-item')?.textContent?.includes(needle))
            return false
          if (!input || sent < input || received < sent) throw new Error('Missing search milestone')
          return {
            inputToRequestMs: sent - input,
            requestToResponseMs: received - sent,
            responseToHitMs: performance.now() - received,
          }
        },
        stop() {
          client.search = original
          document.removeEventListener('input', capture, true)
        },
      }
    },
    { store, needle },
  )
  const searchPhases = []
  const openHitMs: number[] = []
  const dataviewMs: number[] = []
  const cells = page.locator('.dv-table tbody td')
  const name = `Note ${target.slice('notes/n-'.length, -3)}`
  for (let i = 0; i < rounds; i++) {
    await page.getByRole('button', { name: /^Search all notes/ }).click()
    const input = page.getByRole('combobox', { name: 'Search all notes' })
    await input.fill('nomatchingterm')
    const hit = page.getByRole('option').filter({ hasText: needle })
    await expect(hit).toHaveCount(0)
    const search = performance.now()
    await input.fill(needle)
    const sample = await page.waitForFunction((probe) => probe.sample(), timings)
    searchMs.push(performance.now() - search)
    searchPhases.push(await sample.jsonValue())
    await sample.dispose()
    await expect(hit).toContainText(name)
    // A faster search must not just move the wait to opening the result.
    const selecting = performance.now()
    await hit.click()
    await page.waitForFunction(
      (word) => document.querySelector('.editor-cm')?.textContent?.includes(word),
      needle,
    )
    openHitMs.push(performance.now() - selecting)
    await expect(page.locator('.editor-cm')).toContainText(needle)
    await expect(cells).toHaveCount(0)
    const query = performance.now()
    await board.click()
    await page.waitForFunction(() => document.querySelectorAll('.dv-table tbody td').length === 10)
    dataviewMs.push(performance.now() - query)
    await expect(cells).toHaveText(expected)
  }
  await timings.evaluate((probe) => probe.stop())
  await timings.dispose()
  const afterBytes = await heap()
  // A correct top ten alone cannot prove that the middle of the vault was indexed.
  const paths = await page.evaluate(async (module) => {
    const { getMetadata } = await import(module)
    const pages: { path: string }[] = await getMetadata().pages()
    return pages.map((p) => p.path).sort()
  }, store)
  expect(paths).toEqual(['Dashboard.md', ...notes.map((n) => n.path)].sort())
  console.log(
    JSON.stringify({
      host: 'Web',
      chrome: browser.version(),
      count,
      explorerMs,
      indexReadyMs: index.indexReadyMs,
      discoveryToReadyMs: index.scanMs,
      searchMs,
      searchPhases,
      openHitMs,
      dataviewMs,
      mainThreadHeapAfterGC: { beforeBytes, indexedBytes, afterBytes },
    }),
  )
})
