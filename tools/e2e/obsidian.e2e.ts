import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Page } from '@playwright/test'
import { placeRectangle } from './canvas'
import { test, expect } from './obsidian'

async function openFieldNotes(obsidian: Page) {
  await obsidian.locator('.nav-file-title[data-path="Field notes.md"]').click()
  return obsidian.locator('.markdown-source-view:visible')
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

test('Canvas picker creates an Opal canvas and saves a placed rectangle', async ({
  obsidian,
  vault,
}) => {
  await obsidian.locator('.workspace-ribbon [aria-label="Open Opal canvas"]').click()
  // Obsidian can present the picker in a separate Electron window.
  const create = await Promise.any(
    obsidian
      .context()
      .pages()
      .map(async (window) => {
        const item = window.getByText('Create new Opal canvas', { exact: true })
        await item.waitFor({ timeout: 5000 })
        return item
      }),
  )
  await create.click()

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
