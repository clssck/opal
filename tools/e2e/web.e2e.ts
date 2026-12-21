import { placeRectangle } from './canvas'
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
