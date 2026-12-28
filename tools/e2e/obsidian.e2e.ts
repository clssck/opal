import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { placeRectangle } from './canvas'
import { dashboard } from './dashboard'
import { test, expect } from './obsidian'

async function openFieldNotes(obsidian: Page) {
  await obsidian.locator('.nav-file-title[data-path="Field notes.md"]').click()
  return obsidian.locator('.markdown-source-view:visible')
}

// Obsidian can present pickers and the command palette in a separate Electron window.
function pickerItem(obsidian: Page, text: string) {
  return Promise.any(
    obsidian
      .context()
      .pages()
      .map(async (window) => {
        const item = window.getByText(text)
        await item.waitFor({ timeout: 5000 })
        return item
      }),
  )
}

test('Live Preview renders the survey query and sorts whole rows by status', async ({
  obsidian,
}) => {
  const editor = await openFieldNotes(obsidian)
  const table = editor.locator('.opal-dataview-table')
  const cells = table.getByRole('cell')
  const october = ['October', 'North', 'Complete']
  const research = ['Research', 'South', 'Active']
  await expect(table).toBeVisible()
  await expect(table.getByRole('columnheader')).toHaveText(['File', 'region', 'status'])
  await expect(cells).toHaveText([...october, ...research])

  const status = table.getByRole('columnheader', { name: 'status' })
  await status.getByRole('button').click()
  await expect(status).toHaveAttribute('aria-sort', 'ascending')
  await expect(cells).toHaveText([...research, ...october])
  await status.getByRole('button').click()
  await expect(status).toHaveAttribute('aria-sort', 'descending')
  await expect(cells).toHaveText([...october, ...research])
})

test('Editing toolbar changes just the selected heading in the saved note', async ({
  obsidian,
  vault,
}) => {
  const path = join(vault, 'Field notes.md')
  const before = await readFile(path, 'utf8')
  expect(before).toContain('\n## Observations\n')
  const editor = await openFieldNotes(obsidian)
  await editor.locator('.cm-line').filter({ hasText: 'Observations' }).click()
  const toolbar = editor.getByRole('toolbar', { name: 'Editing toolbar' })
  await expect(toolbar.getByRole('button', { name: 'Heading 2' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  const heading = toolbar.getByRole('button', { name: 'Heading 3' })
  await heading.click()
  await expect(heading).toHaveAttribute('aria-pressed', 'true')
  await expect
    .poll(() => readFile(path, 'utf8'), { timeout: 15_000 })
    .toBe(before.replace('\n## Observations\n', '\n### Observations\n'))
})

test('Focus filters live tasks beside a note and completes only the selected source', async ({
  obsidian,
  vault,
}, testInfo) => {
  const local = new Date()
  const day = new Date(local.getTime() - local.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10)
  const path = join(vault, 'Focus checks.md')
  const before = [
    `- [ ] Call the lab 📅 ${day}`,
    '- [ ] Order supplies 📅 2099-01-01',
    '- [ ] Follow up 📅 2000-01-01',
    '- [x] Already done',
    '- [-] Cancelled',
  ].join('\n')
  await writeFile(path, before)
  const editor = await openFieldNotes(obsidian)
  const ribbon = obsidian.locator('.workspace-ribbon [aria-label="Open Focus"]')
  await ribbon.click()
  const panel = obsidian.locator('.mod-right-split .opal-focus')
  await expect(editor).toBeVisible()
  await expect(panel.getByRole('checkbox', { name: 'Complete: Call the lab' })).toBeVisible()
  await ribbon.click()
  await expect(panel).toHaveCount(1)
  await panel.getByRole('button', { name: /Upcoming/ }).click()
  await expect(panel.getByRole('checkbox')).toHaveAccessibleName('Complete: Order supplies')
  await panel.getByRole('button', { name: /Overdue/ }).click()
  await expect(panel.getByRole('checkbox')).toHaveAccessibleName('Complete: Follow up')
  const unplanned = panel.getByRole('button', { name: /Unplanned/ })
  await unplanned.press('Enter')
  await expect(panel.getByRole('checkbox')).toHaveCount(2)
  await panel.screenshot({ path: testInfo.outputPath('focus.png') })
  const box = (await panel.boundingBox())!
  const handle = obsidian.locator('.mod-right-split > .workspace-leaf-resize-handle')
  const grip = (await handle.boundingBox())!
  await obsidian.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await obsidian.mouse.down()
  await obsidian.mouse.move(grip.x - 150, grip.y + grip.height / 2, { steps: 5 })
  await obsidian.mouse.up()
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(box.width)
  await panel.screenshot({ path: testInfo.outputPath('focus-wide.png') })
  await panel.getByRole('button', { name: /Photograph leaves/ }).click()
  await expect(editor).toContainText('Photograph leaves')
  const today = panel.getByRole('button', { name: /Today/ })
  await today.click()
  await panel.getByRole('checkbox').press('Space')
  await expect(panel.getByText('No tasks in this group.')).toBeVisible()
  await expect(today).toBeFocused()
  await expect
    .poll(() => readFile(path, 'utf8'))
    .toBe(before.replace('- [ ] Call the lab 📅 ' + day, `- [x] Call the lab 📅 ${day} ✅ ${day}`))
  await panel.getByRole('button', { name: 'Open Tasks & Calendar' }).click()
  await expect(obsidian.locator('.op-dashboard')).toBeVisible()
})

test('portable dashboard updates the task source and both query results', async ({
  obsidian,
  vault,
}) => {
  await obsidian.locator('.nav-file-title[data-path="Survey.md"]').click()
  const editor = obsidian.locator('.markdown-source-view:visible')
  await expect(editor.locator('.opal-diagram svg')).toBeVisible()
  await expect(editor.locator('.opal-toc-link')).toHaveText(['Survey', 'Follow up'])
  await editor.locator('.opal-toc-link').last().click()
  const open = editor.locator('.opq-checkbox')
  await expect(open).toBeVisible()
  const result = editor.locator('input[data-opal-dv-task]')
  await result.click()
  await expect(open).toHaveCount(0)
  await expect(result).toBeChecked()
  await expect
    .poll(async () =>
      (await readFile(join(vault, 'Survey.md'), 'utf8')).replace(
        / \u2705 \d{4}-\d\d-\d\d/,
        ' [completed]',
      ),
    )
    .toBe(dashboard.replace('- [ ] Collect samples', '- [x] Collect samples [completed]'))
})

async function openSettings(obsidian: Page) {
  await obsidian.keyboard.press('ControlOrMeta+,')
  return Promise.any(
    obsidian
      .context()
      .pages()
      .map(async (window) => {
        await window.getByText('Opal', { exact: true }).click({ timeout: 5000 })
        return window
      }),
  )
}

// This isolated profile holds only the fixture vault. Check disk independently
// of the notice and the live query, which should not change on a cache clear.
async function savedIndexCounts(page: Page) {
  return page.evaluate(async () => {
    const name = (await indexedDB.databases()).find((db) =>
      db.name?.startsWith('opal-index-'),
    )?.name
    if (!name) return
    const read = <T>(request: IDBRequest<T>) => {
      const { promise, resolve, reject } = Promise.withResolvers<T>()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
      return promise
    }
    const db = await read(indexedDB.open(name))
    try {
      const stores = ['pages', 'words']
      const tx = db.transaction(stores)
      return await Promise.all(stores.map((name) => read(tx.objectStore(name).count())))
    } finally {
      db.close()
    }
  })
}

test('Opal settings clear the local index without changing notes or live results', async ({
  obsidian,
  vault,
}, testInfo) => {
  const path = join(vault, 'Field notes.md')
  const before = await readFile(path, 'utf8')
  const editor = await openFieldNotes(obsidian)
  const cells = editor.locator('.opal-dataview-table').getByRole('cell')
  await expect(cells).toHaveCount(6)
  await expect.poll(async () => (await savedIndexCounts(obsidian))?.[0]).toBeGreaterThan(0)
  const settings = await openSettings(obsidian)
  const clear = settings.getByRole('button', { name: 'Clear local index' })
  await clear.focus()
  await settings.screenshot({ path: testInfo.outputPath('local-index.png') })
  await clear.press('Enter')
  await Promise.any(
    obsidian
      .context()
      .pages()
      .map((page) =>
        page.getByText('Local index cleared.', { exact: false }).waitFor({ timeout: 5000 }),
      ),
  )
  expect(await savedIndexCounts(obsidian)).toEqual([0, 0])
  await expect(cells).toHaveCount(6)
  expect(await readFile(path, 'utf8')).toBe(before)
})

test('snippet settings validate before creation and protect external changes', async ({
  obsidian,
  vault,
}) => {
  const settings = await openSettings(obsidian)
  const edit = settings.getByRole('button', { name: 'Edit', exact: true })
  const yaml = settings.getByRole('textbox', { name: 'YAML substitutions' })
  const path = join(vault, 'snippets.yaml')
  await edit.click()
  await expect(yaml).toHaveValue(/btw: by the way/)
  await yaml.fill('invalid trigger: expansion')
  const create = settings.getByRole('button', { name: 'Create', exact: true })
  await create.click()
  await expect(yaml).toHaveAttribute('aria-invalid', 'true')
  await yaml.fill('zzt: original phrase')
  await create.click()
  await expect(edit).toBeFocused()
  expect(await readFile(path, 'utf8')).toBe('zzt: original phrase')
  await edit.click()
  await yaml.fill('zzt: my draft')
  await writeFile(path, 'zzt: external change')
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(yaml).not.toBeEditable()
  await expect(yaml).toHaveValue('zzt: my draft')
  expect(await readFile(path, 'utf8')).toBe('zzt: external change')
  await settings.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(edit).toBeFocused()
})

test('Opal settings save and restore preferences from the vault', async ({ obsidian, vault }) => {
  const settings = await openSettings(obsidian)
  await settings.getByRole('button', { name: 'Save to vault' }).click()
  const path = join(vault, 'opal-preferences.json')
  await expect(async () => {
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
      version: 1,
      planner: {
        filters: [],
        statuses: expect.arrayContaining([expect.objectContaining({ marker: 'x' })]),
      },
      templates: { rules: [] },
    })
  }).toPass({ timeout: 5000 })
  const filter = { name: 'Outstanding', view: 'all', query: 'not done' }
  const preferences = JSON.parse(await readFile(path, 'utf8')) as {
    planner: { filters: unknown[] }
  }
  preferences.planner.filters = [filter]
  await writeFile(path, JSON.stringify(preferences))
  await settings.getByRole('button', { name: 'Load from vault' }).click()
  await settings.getByRole('button', { name: 'Replace settings' }).click()
  const saved = join(vault, '.obsidian', 'plugins', 'opal-tools', 'data.json')
  await expect(async () => {
    const data = JSON.parse(await readFile(saved, 'utf8')) as { tasks: { filters: unknown[] } }
    expect(data.tasks.filters).toEqual([filter])
  }).toPass({ timeout: 5000 })
})

test('Excalidraw notes convert to canvas copies and stay unchanged', async ({
  obsidian,
  vault,
}) => {
  const source = await readFile(
    new URL('../../packages/canvas/formats/test/fixtures/excalidraw-note.md', import.meta.url),
    'utf8',
  )
  const path = join(vault, 'Plan.excalidraw.md')
  await writeFile(path, source)
  const drawing = obsidian.locator('.nav-file-title[data-path="Plan.excalidraw.md"]')
  for (const name of ['Plan.opalcanvas', 'Plan 2.opalcanvas']) {
    await drawing.click()
    await expect(drawing).toHaveClass(/is-active/)
    if (name === 'Plan.opalcanvas') {
      await obsidian.locator('.workspace-ribbon [aria-label="Open command palette"]').click()
      await (await pickerItem(obsidian, 'Convert Excalidraw drawing to canvas')).click()
    } else {
      await drawing.click({ button: 'right' })
      await obsidian.locator('.menu-item', { hasText: 'Convert to Opal canvas' }).click()
    }
    await expect(obsidian.locator('.opal-canvas-view:visible')).toContainText('2 objects')
    await expect(async () => {
      const canvas: unknown = JSON.parse(await readFile(join(vault, name), 'utf8'))
      expect(canvas).toMatchObject({
        kind: 'opal-canvas',
        elements: [{ type: 'shape', label: { text: 'Ildikó 🙏' } }, { type: 'connector' }],
      })
    }).toPass({ timeout: 5000 })
  }
  expect(await readFile(path, 'utf8')).toBe(source)

  await obsidian.locator('.nav-file-title[data-path="Field notes.md"]').click({ button: 'right' })
  await expect(obsidian.locator('.menu-item').first()).toBeVisible()
  await expect(obsidian.locator('.menu-item', { hasText: 'Convert to Opal canvas' })).toHaveCount(0)
  await obsidian.keyboard.press('Escape')

  // The board shows as a picture in both note modes, follows edits, and opens on click.
  await writeFile(join(vault, 'Embeds.md'), 'Intro\n\n![[Plan.opalcanvas|300]]\n')
  const note = obsidian.locator('.nav-file-title[data-path="Embeds.md"]')
  await note.click()
  const live = obsidian.locator('.markdown-source-view:visible .opal-canvas-embed img')
  await expect(live).toHaveJSProperty('complete', true)
  await expect(live).toHaveJSProperty('width', 300)
  expect(await live.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0)

  const before = await live.getAttribute('src')
  const board = join(vault, 'Plan.opalcanvas')
  const canvas = await readFile(board, 'utf8')
  await writeFile(board, canvas.replace('Ildikó', 'Edited'))
  await expect(live).not.toHaveAttribute('src', before!)
  const picture = await live.evaluate(async (image: HTMLImageElement) =>
    (await fetch(image.src)).text(),
  )
  expect(picture).toContain('Edited')

  await obsidian.locator('.view-action[aria-label*="Click to read"]:visible').click()
  const reading = obsidian.locator('.markdown-reading-view:visible .opal-canvas-embed img')
  await expect(reading).toHaveJSProperty('width', 300)
  await reading.click()
  await expect(obsidian.locator('.opal-canvas-view:visible')).toContainText('2 objects')
})

test('Canvas picker creates an Opal canvas and saves a placed rectangle', async ({
  obsidian,
  vault,
}) => {
  await obsidian.locator('.workspace-ribbon [aria-label="Open Opal canvas"]').click()
  await (await pickerItem(obsidian, 'Create new Opal canvas')).click()

  await placeRectangle(obsidian.locator('.opal-canvas-view'))

  const path = join(vault, 'Untitled canvas.opalcanvas')
  await expect(async () => {
    const drawing: unknown = JSON.parse(await readFile(path, 'utf8'))
    expect(drawing).toMatchObject({
      kind: 'opal-canvas',
      elements: [{ type: 'shape', shape: 'rectangle' }],
    })
  }).toPass({ timeout: 5000 })
})
