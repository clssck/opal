import { expect, test as base } from '@playwright/test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

export { expect }

// Run the development client: Solid's invalid lifecycle checks are dev-only.
// Each test gets a fresh browser context, including IndexedDB and OPFS.
export const test = base.extend<object, { origin: string }>({
  origin: [
    // Playwright requires object destructuring even for a fixture with no dependencies.
    // oxlint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const server = await createServer({
        root: fileURLToPath(new URL('../../apps/web/', import.meta.url)),
        server: { host: '127.0.0.1', port: 0, forwardConsole: false },
      })
      try {
        await server.listen()
        const address = server.httpServer?.address()
        if (!address || typeof address === 'string') throw new Error('Missing local Vite port')
        await use(`http://127.0.0.1:${address.port}`)
      } finally {
        await server.close()
      }
    },
    { scope: 'worker' },
  ],
  baseURL: async ({ origin }, use) => use(origin),
  page: async ({ page, origin }, use) => {
    const errors: Error[] = []
    page.on('pageerror', (error) => errors.push(error))
    await page.route(
      (url) => url.origin !== origin,
      (route) => route.abort(),
    )
    await use(page)
    expect(errors).toEqual([])
  },
})
