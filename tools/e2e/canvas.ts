import { expect, type Locator, type Page } from '@playwright/test'

export async function placeRectangle(host: Page | Locator) {
  await host.getByRole('button', { name: 'Shapes', exact: true }).click()
  await host.getByRole('button', { name: 'Rectangle', exact: true }).click()
  await host.getByRole('application', { name: /^Canvas\./ }).click()
  await expect(host.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled()
}
