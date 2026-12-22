import type { Page } from '@playwright/test'
import { placeRectangle } from './canvas'
import { dashboard } from './dashboard'
import { expect, test } from './web'

test.beforeEach(async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: 'Open demo vault', exact: true }).click()
  await expect(page.getByRole('treeitem', { name: 'Dataview', exact: true })).toBeVisible()
})

test('Explorer double-click keeps the editor usable and rename follows the moved row', async ({
  page,
}) => {
  await page.setViewportSize({ width: 947, height: 333 })
  const dataview = page.getByRole('treeitem', { name: 'Dataview', exact: true })
  const rename = page.getByRole('textbox', { name: 'Rename Dataview' })
  const editor = page.locator('.editor-cm').getByRole('textbox')

  await dataview.dblclick()
  await expect(rename).toBeFocused()
  await expect(rename).toHaveValue('Dataview')
  // Typing without selecting first must replace the entire basename.
  await page.keyboard.insertText('Discard this name')
  await expect(rename).toHaveValue('Discard this name')
  await page.keyboard.press('Escape')
  await expect(dataview).toBeFocused()
  await expect(rename).toHaveCount(0)

  await editor.getByText(/Edit the rating or author/).click()
  await page.keyboard.insertText('Editor still works')
  await expect(editor).toContainText('Editor still works')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await dataview.dblclick()
  await rename.fill('Queries')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('treeitem', { name: 'Queries', exact: true })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('treeitem', { name: 'Sandbox', exact: true })).toBeFocused()
})

test('folder context menu returns focus to the renamed folder after sorting', async ({ page }) => {
  await page.getByRole('treeitem', { name: /\bProjects$/ }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename' }).click()
  await page.getByRole('textbox', { name: 'Rename Projects' }).fill('Archive')
  await page.keyboard.press('Enter')
  await expect(page.getByRole('treeitem', { name: /\bArchive$/ })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(page.getByRole('treeitem', { name: /\bAssets$/ })).toBeFocused()
})

test('closing with pending edits warns, and cancelling lets autosave finish', async ({ page }) => {
  const note = page.getByRole('treeitem', { name: 'Dataview', exact: true })
  await note.click()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await editor.getByText(/Edit the rating or author/).click()
  const marker = 'Keep this pending edit'
  await page.keyboard.insertText(marker)
  const prompt = page.waitForEvent('dialog', { timeout: 5000 })
  await page.close({ runBeforeUnload: true })
  const dialog = await prompt
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
  await expect(editor).toContainText(marker)
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  // With no listener Playwright dismisses a second prompt, blocking reload.
  await page.reload()
  await page.getByRole('button', { name: 'Open demo vault', exact: true }).click()
  await note.click()
  await expect(editor).toContainText(marker)
})

test('a saved note is searchable by its body and survives reopening the demo vault', async ({
  page,
}) => {
  const editor = page.locator('.editor-cm').getByRole('textbox')
  const body = 'The quartzbadger census starts on Friday.'
  await page.getByRole('button', { name: 'New note', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New note' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Field report')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(page.getByRole('tab', { name: /^Field report,/, selected: true })).toBeVisible()
  await editor.click()
  await page.keyboard.insertText(body)
  await expect(editor).toHaveText(body)
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.getByRole('treeitem', { name: 'Tasks', exact: true }).click()
  await expect(editor).toContainText('Open my real vault')
  await page.getByRole('button', { name: /^Search all notes/ }).click()
  await page.getByRole('combobox', { name: 'Search all notes' }).fill('quartzbadger')
  const result = page.getByRole('option', { name: /Field report/ })
  await expect(result).toContainText('quartzbadger')
  await result.click()
  await expect(editor).toHaveText(body)

  await page.reload()
  await page.getByRole('button', { name: 'Open demo vault', exact: true }).click()
  await page.getByRole('treeitem', { name: 'Field report', exact: true }).click()
  await expect(editor).toHaveText(body)
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
})

test('keyboard focus enters the active toolbar and reset restores the default size', async ({
  page,
}) => {
  await page.getByRole('treeitem', { name: 'Sandbox', exact: true }).click()
  const toolbar = page.getByRole('toolbar', { name: 'Editing tools' })
  const reset = toolbar.getByRole('button', { name: 'Reset font size' })
  await toolbar.getByRole('button', { name: 'Increase font size' }).click()
  await expect(reset).toContainText('16')
  await page.getByRole('button', { name: /^Command palette/ }).click()
  const search = page.getByRole('combobox', { name: 'Type a command' })
  await search.fill('Focus editing toolbar')
  await search.press('Enter')
  await expect(toolbar.locator('button:focus')).toHaveCount(1)
  await page.keyboard.press('Home')
  await expect(toolbar.getByRole('button', { name: 'Heading 1' })).toBeFocused()
  await page.keyboard.press('ArrowDown')
  await expect(toolbar.getByRole('button', { name: 'Heading 2' })).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowUp')
  await expect(reset).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(reset).toContainText('15')
})

async function findCommand(page: Page, name: string) {
  await page.getByRole('button', { name: /^Command palette/ }).click()
  const search = page.getByRole('combobox', { name: 'Type a command' })
  await search.fill(name)
  return search
}

test('task commands use the cursor line, not a fenced example or an adjacent task', async ({
  page,
}) => {
  await page.getByRole('treeitem', { name: 'Sandbox', exact: true }).click()
  await page.getByTitle('Source view', { exact: true }).click()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(
    '```\n- [ ] Example\n```\n- [ ] Leave intact\n- [ ] Order supplies',
  )
  const toggle = 'Toggle task status at cursor'
  await (await findCommand(page, 'Edit task at cursor')).press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Edit task' })
  await expect(dialog).toContainText('Order supplies')
  await dialog.getByLabel('Due date', { exact: true }).fill('2031-02-01')
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await expect(editor).toContainText('Order supplies 📅 2031-02-01')
  await expect(editor).toBeFocused()
  await (await findCommand(page, toggle)).press('Enter')
  await expect(editor).toContainText('[x] Order supplies')
  await expect(editor).toContainText('[ ] Leave intact')
  await editor.getByText(/Example/).click()
  await findCommand(page, toggle)
  await expect(page.getByText('No commands', { exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(editor).toContainText('[ ] Example')
})

test('the folder note command creates the home beside the active note and reuses edits', async ({
  page,
}) => {
  const name = 'Open or create the current folder note'
  const tree = page.getByRole('treeitem', { name: /Templates$/ })
  if (!(await page.getByRole('treeitem', { name: 'Meeting', exact: true }).isVisible()))
    await tree.click()
  const meeting = page.getByRole('treeitem', { name: 'Meeting', exact: true })
  await meeting.click()
  await (await findCommand(page, name)).press('Enter')
  await expect(page.getByRole('tab', { name: /^Templates,/, selected: true })).toBeVisible()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await editor.click()
  // Write outside the generated Waypoint list, which owns its contents.
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.insertText('Preserve my overview\n\n')
  await expect(editor).toContainText('Preserve my overview')
  await meeting.click()
  await (await findCommand(page, name)).press('Enter')
  await expect(editor).toContainText('Preserve my overview')
  await expect(editor).toContainText('Meeting')
})

test('Settings validates snippets, cancels cleanly and applies edits to the active editor', async ({
  page,
}) => {
  await page.getByRole('treeitem', { name: 'Sandbox', exact: true }).click()
  await page.getByRole('button', { name: /^Settings \(/ }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  const file = settings.getByRole('textbox', { name: 'Snippets file' })
  const edit = settings.getByRole('button', { name: 'Edit', exact: true })
  await file.fill('Writing/phrases.yml')
  await edit.click()
  const yaml = settings.getByRole('textbox', { name: 'YAML substitutions' })
  await expect(yaml).toBeFocused()
  const raw = settings.getByRole('button', { name: 'Open snippets file' })
  await expect(raw).toBeDisabled()
  await expect(yaml).toHaveValue(/btw: by the way/)
  await yaml.fill('invalid trigger: expansion')
  const create = settings.getByRole('button', { name: 'Create', exact: true })
  await create.click()
  await expect(yaml).toHaveAttribute('aria-invalid', 'true')
  await expect(yaml).toBeFocused()
  await yaml.fill('zzt: original phrase')
  await create.click()
  await expect(edit).toBeFocused()
  await edit.click()
  await expect(yaml).toHaveValue('zzt: original phrase')
  await yaml.fill('zzt: cancelled')
  await yaml.press('Escape')
  await expect(edit).toBeFocused()
  await expect(raw).toBeEnabled()
  await edit.click()
  await expect(yaml).toHaveValue('zzt: original phrase')
  await yaml.fill('zzt: ready for review')
  await settings.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(edit).toBeFocused()
  await settings.getByRole('button', { name: 'Close settings' }).click()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+Home')
  await page.keyboard.type('zzt')
  await expect(page.getByRole('option', { name: /ready for review/ })).toBeVisible()
  await page.keyboard.press('Tab')
  await expect(editor).toContainText('ready for review')
})

test('vault preferences require confirmation before replacing local settings', async ({ page }) => {
  await page.getByRole('button', { name: /^Settings \(/ }).click()
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
  await settings.getByRole('button', { name: 'Save to vault' }).click()
  const result = settings.locator('[data-preferences-result]')
  await expect(result).toContainText('Saved opal-preferences.json')
  const load = settings.getByRole('button', { name: 'Load from vault' })
  await load.click()
  const confirm = page.getByRole('dialog', { name: 'Load settings from vault' })
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
  await page.keyboard.press('Escape')
  await expect(confirm).toHaveCount(0)
  await load.click()
  await confirm.getByRole('button', { name: 'Replace settings' }).click()
  await expect(result).toContainText(/^Loaded .*opal-preferences\.json/)
})

test('portable dashboard updates the task source and both query results', async ({ page }) => {
  await page.getByRole('treeitem', { name: 'Sandbox', exact: true }).click()
  await page.getByTitle('Source view', { exact: true }).click()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await editor.click()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.insertText(dashboard)
  await expect(editor).toContainText('End of survey')
  await page.getByTitle('Live preview view', { exact: true }).click()
  const diagram = editor.locator('.cm-lp-mermaid img.mermaid-diagram')
  await expect(diagram).toBeVisible()
  await diagram.click()
  await expect(editor).toContainText('flowchart LR')
  await editor.getByText('End of survey', { exact: true }).click()
  await expect(diagram).toBeVisible()
  const open = editor.locator('.opq-checkbox')
  await expect(open).toBeVisible()
  const results = editor.locator('.dv-task input')
  await expect(results).toBeEnabled()
  await results.click()
  await expect(results).toBeChecked()
  await expect(open).toHaveCount(0)
  await page.getByTitle('Source view', { exact: true }).click()
  await expect(editor).toContainText(/- \[x\] Collect samples \u2705 \d{4}-\d\d-\d\d/)
})

test('drawing, undo and redo survive a canvas save and reopen', async ({ page }) => {
  await page.getByRole('button', { name: 'New canvas', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New canvas' })
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Site map')
  await dialog.getByRole('button', { name: 'Create' }).click()
  const status = page.locator('.oc-status')
  await expect(status).toHaveText('0 objects')
  await placeRectangle(page)
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect(status).toHaveText('0 objects')
  await page.getByRole('button', { name: 'Redo', exact: true }).click()
  await expect(status).toHaveText(/^1 (selected|object)$/)
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()

  await page.reload()
  await page.getByRole('button', { name: 'Open demo vault', exact: true }).click()
  await page.getByRole('treeitem', { name: /Site map/ }).click()
  await expect(status).toHaveText('1 object')
})

test('Dataview sorts book links, restores query order and reflects an edited rating', async ({
  page,
}) => {
  const dataview = page.getByRole('treeitem', { name: 'Dataview', exact: true })
  await dataview.click()
  const table = page
    .getByRole('region', { name: 'Dataview results table' })
    .filter({ has: page.getByRole('button', { name: 'Author' }) })
  const links = table.getByRole('link')
  const author = table.getByRole('columnheader', { name: 'Author' })
  const sort = author.getByRole('button')
  const darkness = 'The Left Hand of Darkness'
  await expect(table.getByRole('cell')).toHaveText([
    darkness,
    '10',
    'Ursula K. Le Guin',
    'Dune',
    '9',
    'Frank Herbert',
    'Neuromancer',
    '9',
    'William Gibson',
    'Hyperion',
    '8',
    'Dan Simmons',
  ])

  await sort.click()
  await expect(author).toHaveAttribute('aria-sort', 'ascending')
  await expect(sort).toBeFocused()
  await expect(links).toHaveText(['Hyperion', 'Dune', darkness, 'Neuromancer'])
  await sort.click()
  await expect(author).toHaveAttribute('aria-sort', 'descending')
  await expect(links).toHaveText(['Neuromancer', darkness, 'Dune', 'Hyperion'])
  await sort.click()
  await expect(links).toHaveText([darkness, 'Dune', 'Neuromancer', 'Hyperion'])

  await table.getByRole('link', { name: 'Dune', exact: true }).click()
  const editor = page.locator('.editor-cm').getByRole('textbox')
  await expect(editor).toContainText("Frank Herbert's desert epic.")
  await page.getByTitle('Source view', { exact: true }).click()
  await editor.getByText('rating:: 9', { exact: true }).click()
  await page.keyboard.press('End')
  await page.keyboard.press('Backspace')
  await page.keyboard.insertText('7')
  await expect(editor).toContainText('rating:: 7')
  await expect(page.getByText('Saved', { exact: true })).toBeVisible()
  await page.getByTitle('Live preview view', { exact: true }).click()
  await dataview.click()
  await expect(links).toHaveText([darkness, 'Neuromancer', 'Hyperion', 'Dune'], {
    timeout: 15_000,
  })
  await expect(table.getByRole('row').filter({ hasText: 'Dune' }).getByRole('cell')).toHaveText([
    'Dune',
    '7',
    'Frank Herbert',
  ])
})
