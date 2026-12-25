import { mkdir, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CDPSession, Page } from '@playwright/test'
import { expect, test } from './obsidian'
import { stressVault } from './stress'

// Native stress run on a disposable vault: startup, Dataview indexing, core
// search, incremental updates and renderer heap. Size: OPAL_STRESS_NOTES
// (default from ./stress), repetitions: OPAL_STRESS_ROUNDS (default 5).
const { notes, count, rounds, dashboard, expected, needle, target } = stressVault()

// Separate scalar query: only equals `count` once every note is indexed, while
// the dashboard's top-10 can look right on a partial index.
const total = `\`\`\`opal-dataview
TABLE WITHOUT ID length(rows) AS Notes FROM "notes" GROUP BY true
\`\`\``

async function writeVault(vault: string) {
  await mkdir(join(vault, 'notes'), { recursive: true })
  await writeFile(join(vault, 'Dashboard.md'), `${dashboard}\n\n${total}\n`)
  for (let i = 0; i < notes.length; i += 200) {
    await Promise.all(
      notes.slice(i, i + 200).map(({ path, content }) => writeFile(join(vault, path), content)),
    )
  }
}

test.use({ desktopSeed: { write: writeVault, readyPath: 'Dashboard.md' } })
test.describe.configure({ timeout: 300_000 + count * 200 })

type Want =
  | { kind: 'dataview'; ranks: string[]; notes: string; cold?: boolean }
  | { kind: 'search'; titles: string[] }

interface State {
  ranks?: string[]
  notes?: string
  status?: string | null
  error?: string | null
  titles?: string[]
  empty?: boolean
}

interface Waited {
  ms: number
  timedOut: boolean
  state: State
}

type FileStat = { mtime: number; ctime: number; size: number }

interface AppHandle {
  loadLocalStorage(key: string): unknown
  vault: {
    cachedRead(file: { path: string }): Promise<string>
    getFileByPath(path: string): { stat: FileStat } | null
    on(event: 'modify', callback: (file: { path: string }) => void): unknown
    offref(ref: unknown): void
  }
  workspace: {
    openLinkText(path: string, from: string): Promise<void>
    requestSaveLayout(): { run(): Promise<void> | void }
  }
  plugins: {
    disablePlugin(id: string): Promise<void>
    enablePlugin(id: string): Promise<void>
  }
}

interface DesktopWindow {
  app: AppHandle
  opalNoteReads: Set<string>
}

// A rendered dashboard can precede both the word scan and the last batch of
// writes. Check committed records through a separate read-only connection.
async function persisted(page: Page, edited: string, noteCount: number) {
  const name = await page.evaluate(() => {
    const id = (window as unknown as DesktopWindow).app.loadLocalStorage('opal-index-id')
    if (typeof id !== 'string') throw new Error('Missing Opal index id')
    return `opal-index-${id}`
  })
  const snapshot = () =>
    page.evaluate(
      async ({ name, edited }) => {
        if (!(await indexedDB.databases()).some((db) => db.name === name)) return
        const { app } = window as unknown as DesktopWindow
        const { stat } = app.vault.getFileByPath(edited)!
        const read = <T>(req: IDBRequest<T>) => {
          const { promise, resolve, reject } = Promise.withResolvers<T>()
          req.onsuccess = () => resolve(req.result)
          req.onerror = () => reject(req.error)
          return promise
        }
        const db = await read(indexedDB.open(name))
        try {
          const stores = ['pages', 'words']
          const tx = db.transaction(stores)
          return await Promise.all(
            stores.map(async (store) => {
              const records = tx.objectStore(store)
              const [count, last] = await Promise.all([
                read(records.count()),
                read(records.get(edited) as IDBRequest<FileStat | undefined>),
              ])
              const current =
                last?.mtime === stat.mtime && last.ctime === stat.ctime && last.size === stat.size
              return { count, current }
            }),
          )
        } finally {
          db.close()
        }
      },
      { name, edited },
    )
  const complete = { count: noteCount + 1, current: true } // plus Dashboard.md
  await expect.poll(snapshot, { timeout: 60_000 }).toEqual([complete, complete])
  return name
}

// Install before either index can start reading. Ignore Obsidian's own search
// and metadata reads; an offline edit below is a positive control for the probe.
function observeReads(database: string) {
  const state = window as unknown as DesktopWindow
  const open = indexedDB.open.bind(indexedDB)
  indexedDB.open = (name, version) => {
    if (name === database) {
      indexedDB.open = open
      const { vault } = state.app
      const read = vault.cachedRead.bind(vault)
      state.opalNoteReads = new Set<string>()
      vault.cachedRead = (file) => {
        if (file.path.startsWith('notes/') && new Error().stack?.includes('plugin:opal-tools:')) {
          state.opalNoteReads.add(file.path)
        }
        return read(file)
      }
    }
    return open(name, version)
  }
}

// Measures in the renderer so Playwright's polling cadence is not part of the
// number. `since` is the wall-clock time taken just before the trigger.
function waitFor(page: Page, want: Want, since: number, timeout = 60_000): Promise<Waited> {
  return page.evaluate(
    ({ want, since, timeout }) => {
      const { promise, resolve } = Promise.withResolvers<Waited>()
      {
        const visible = (el: Element | null): el is HTMLElement =>
          el instanceof HTMLElement && el.offsetParent !== null
        const cells = (root: ParentNode, header: string) => {
          const table = [...root.querySelectorAll('.opal-dataview-table')].find((t) =>
            [...t.querySelectorAll('th')].some((h) => h.textContent?.trim().startsWith(header)),
          )
          return table && [...table.querySelectorAll('td')].map((c) => c.textContent?.trim() ?? '')
        }
        const read = (): State => {
          if (want.kind === 'dataview') {
            const view = [...document.querySelectorAll('.markdown-source-view')].find(visible)
            if (!view) return {}
            return {
              ranks: cells(view, 'Rank'),
              notes: cells(view, 'Notes')?.[0],
              status: view.querySelector('.opal-dataview-status')?.textContent,
              error: view.querySelector('.opal-dataview-error')?.textContent,
            }
          }
          const leaf = document.querySelector('.workspace-leaf-content[data-type="search"]')
          return {
            titles: [
              ...(leaf?.querySelectorAll('.search-result-file-title .tree-item-inner') ?? []),
            ].map((el) => el.textContent ?? ''),
            empty: visible(leaf?.querySelector('.search-empty-state') ?? null),
          }
        }
        const matches = (state: State) =>
          want.kind === 'dataview'
            ? JSON.stringify(state.ranks) === JSON.stringify(want.ranks) &&
              state.notes === want.notes
            : JSON.stringify(state.titles) === JSON.stringify(want.titles) &&
              (want.titles.length > 0 || state.empty === true)

        // Cold indexing publishes growing previews. Only a higher note count
        // is progress: unrelated DOM churn or repeated partial results must
        // still time out. Keep the original start for the reported duration.
        let lastProgress = since
        let highWater = 0
        let found: number | undefined
        let stable: number | undefined
        let tick: number | undefined
        const finish = (timedOut: boolean) => {
          observer.disconnect()
          window.clearInterval(tick)
          window.clearTimeout(stable)
          resolve({ ms: (found ?? Date.now()) - since, timedOut, state: read() })
        }
        const check = () => {
          const now = Date.now()
          if (now - lastProgress > timeout || now - since > 3 * timeout) return finish(true)
          const state = read()
          if (want.kind === 'dataview' && want.cold) {
            const indexed = Number(state.notes)
            if (Number.isInteger(indexed) && indexed > highWater && indexed <= Number(want.notes)) {
              highWater = indexed
              lastProgress = now
            }
          }
          if (matches(state)) {
            if (found === undefined) {
              found = now
              // A result that is only transiently right must not count.
              stable = window.setTimeout(
                () => (matches(read()) ? finish(false) : (found = undefined)),
                150,
              )
            }
          } else {
            window.clearTimeout(stable)
            found = undefined
          }
        }
        const observer = new MutationObserver(check)
        observer.observe(document.body, { subtree: true, childList: true, characterData: true })
        tick = window.setInterval(check, 20)
        check()
      }
      return promise
    },
    { want, since, timeout },
  )
}

async function settled(page: Page, want: Want, since: number) {
  const result = await waitFor(page, want, since)
  expect(result.timedOut, JSON.stringify({ want, got: result.state })).toBe(false)
  return result.ms
}

async function heap(cdp: CDPSession) {
  await cdp.send('HeapProfiler.collectGarbage')
  const { usedSize, totalSize } = await cdp.send('Runtime.getHeapUsage')
  return { usedBytes: usedSize, totalBytes: totalSize }
}

function summary(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]
  return { n: sorted.length, min: sorted[0], median: at(0.5), p95: at(0.95), max: at(1) }
}

const id = (path: string) => path.slice(8, -3)
const base = (path: string) => `n-${id(path)}`

test('native vault stays correct and responsive on a large synthetic vault', async ({
  obsidian,
  startup,
  vault,
}, testInfo) => {
  const cdp = await obsidian.context().newCDPSession(obsidian)
  try {
    const heapReady = await heap(cdp)

    // Indexing: the dashboard only completes once every note is indexed.
    const indexStart = Date.now()
    await obsidian.locator('.nav-file-title[data-path="Dashboard.md"]').click()
    const indexMs = await settled(
      obsidian,
      { kind: 'dataview', ranks: expected, notes: String(count), cold: true },
      indexStart,
    )
    const heapIndexed = await heap(cdp)

    // Re-render after leaving and returning to the note.
    const open = (path: string) =>
      obsidian.evaluate((path) => {
        // Obsidian exposes its App on window; Playwright cannot import its types.
        const { app } = window as unknown as DesktopWindow
        return app.workspace.openLinkText(path, '')
      }, path)
    const reopenMs: number[] = []
    for (let i = 0; i < rounds; i++) {
      await open(notes[1].path)
      await expect(obsidian.locator('.markdown-source-view:visible')).toContainText('Note ')
      const since = Date.now()
      await open('Dashboard.md')
      reopenMs.push(
        await settled(obsidian, { kind: 'dataview', ranks: expected, notes: String(count) }, since),
      )
    }

    // Core search: three queries with exactly known results, cycled so each
    // result set differs from the previous one.
    await obsidian.locator('.workspace-tab-header[aria-label="Search"]').click()
    const input = obsidian.locator(
      '.workspace-leaf-content[data-type="search"] .search-input-container input',
    )
    await expect(input).toBeVisible()
    const middle = notes[Math.floor(count / 2)].path
    const queries = [
      { name: 'needle', query: needle, titles: [base(target)] },
      { name: 'absent', query: `${needle}absent`, titles: [] },
      { name: 'phrase', query: `"Archive note ${id(middle)}"`, titles: [base(middle)] },
    ]
    const searchMs = Object.fromEntries(queries.map(({ name }) => [name, [] as number[]]))
    for (let i = 0; i < rounds; i++) {
      for (const { name, query, titles } of queries) {
        const start = Date.now()
        await input.fill(query)
        searchMs[name].push(await settled(obsidian, { kind: 'search', titles }, start))
      }
    }

    // Incremental update: rewrite one note's rank on disk and wait for the
    // dashboard, still open in the editor, to reorder.
    const since = Date.now()
    await open('Dashboard.md')
    await settled(obsidian, { kind: 'dataview', ranks: expected, notes: String(count) }, since)
    const mutated = notes[Math.floor(count / 2)]
    const originalRank = String(Number(id(mutated.path)))
    const updateMs: number[] = []
    const detectionMs: number[] = []
    const refreshMs: number[] = []
    let ranks = expected
    for (let i = 0; i < rounds; i++) {
      const rank = String(count + 1000 + i)
      ranks = [rank, ...expected.filter((r) => r !== originalRank)].slice(0, 10)
      const content = mutated.content.replace(`\nrank: ${originalRank}\n`, `\nrank: ${rank}\n`)
      expect(content).not.toBe(mutated.content)
      // Register before writing so even an immediate filesystem event is timed.
      const watch = await obsidian.evaluateHandle((path) => {
        const { app } = window as unknown as DesktopWindow
        let detected: number | undefined
        const ref = app.vault.on('modify', (file) => {
          if (file.path === path) detected ??= Date.now()
        })
        return () => {
          app.vault.offref(ref)
          return detected
        }
      }, mutated.path)
      const since = Date.now()
      try {
        await writeFile(join(vault, mutated.path), content)
        updateMs.push(
          await settled(obsidian, { kind: 'dataview', ranks, notes: String(count) }, since),
        )
      } finally {
        const detected = await watch.evaluate((stop) => stop())
        await watch.dispose()
        if (detected !== undefined) detectionMs.push(detected - since)
      }
      expect(detectionMs).toHaveLength(i + 1)
      refreshMs.push(updateMs[i] - detectionMs[i])
      expect(refreshMs[i]).toBeGreaterThanOrEqual(0)
    }

    const heapAfter = await heap(cdp)

    // Restore the open dashboard, not the last full-text search. Both indexes
    // can start before a click, so time the entire renderer reload to the
    // correct, stable dashboard, separately from the cold click-to-result.
    if (await input.isVisible()) await input.fill('')
    await open('Dashboard.md')
    await obsidian.evaluate(() => {
      const { app } = window as unknown as DesktopWindow
      return app.workspace.requestSaveLayout().run()
    })
    const database = await persisted(obsidian, mutated.path, count)
    await obsidian.addInitScript(observeReads, database)
    const noteReads = () => [...(window as unknown as DesktopWindow).opalNoteReads]
    const reloadStart = Date.now()
    await obsidian.reload({ waitUntil: 'domcontentloaded' })
    const rendererReloadToDashboardMs = await settled(
      obsidian,
      { kind: 'dataview', ranks, notes: String(count) },
      reloadStart,
    )
    const warmHeap = await heap(cdp)
    const warmReads = await obsidian.evaluate(noteReads)
    expect(warmReads).toEqual([])

    // Keep this out of warm timings. Suspend only Opal while the host observes
    // an edit and a deletion, then verify only the edited note needs a read.
    await open(notes[1].path)
    await obsidian.evaluate(() => {
      const { app } = window as unknown as DesktopWindow
      return app.plugins.disablePlugin('opal-tools')
    })
    const changed = notes[0]
    const rank = String(count + 1000 + rounds)
    const content = changed.content.replace('\nrank: 0\n', `\nrank: ${rank}\n`)
    await writeFile(join(vault, changed.path), content)
    await unlink(join(vault, target))
    await obsidian.waitForFunction(
      ({ path, size, target }) => {
        const { vault } = (window as unknown as DesktopWindow).app
        return vault.getFileByPath(path)?.stat.size === size && !vault.getFileByPath(target)
      },
      { path: changed.path, size: Buffer.byteLength(content), target },
      { timeout: 30_000 },
    )
    await obsidian.evaluate(() => {
      const { app, opalNoteReads } = window as unknown as DesktopWindow
      opalNoteReads.clear()
      return app.plugins.enablePlugin('opal-tools')
    })
    const offlineRanks = [rank, ...ranks.filter((r) => r !== '0' && r !== String(count - 1))]
    const reopenStart = Date.now()
    await open('Dashboard.md')
    await settled(
      obsidian,
      { kind: 'dataview', ranks: offlineRanks, notes: String(count - 1) },
      reopenStart,
    )
    await persisted(obsidian, changed.path, count - 1)
    expect(await obsidian.evaluate(noteReads)).toEqual([changed.path])

    const metrics = {
      notes: count,
      rounds,
      startupMs: { vault: startup.vaultMs, pluginReady: startup.pluginMs },
      indexMs,
      reopenMs: summary(reopenMs),
      searchMs: Object.fromEntries(
        Object.entries(searchMs).map(([name, values]) => [name, summary(values)]),
      ),
      updateMs: summary(updateMs),
      writeToModifyMs: summary(detectionMs),
      modifyToDashboardMs: summary(refreshMs),
      heap: { ready: heapReady, indexed: heapIndexed, after: heapAfter },
      warmRestart: {
        rendererReloadToDashboardMs,
        heapIndexed: warmHeap,
        notePathsRead: warmReads.length,
      },
    }
    const json = JSON.stringify(metrics, null, 2)
    console.log(`[opal-stress] ${json}`)
    await testInfo.attach('stress-metrics.json', { body: json, contentType: 'application/json' })
    for (const value of [
      startup.vaultMs,
      startup.pluginMs,
      indexMs,
      heapReady.usedBytes,
      heapIndexed.usedBytes,
      heapAfter.usedBytes,
      rendererReloadToDashboardMs,
      warmHeap.usedBytes,
    ]) {
      expect(value).toBeGreaterThan(0)
      expect(Number.isFinite(value)).toBe(true)
    }
  } finally {
    await cdp.detach()
  }
})
