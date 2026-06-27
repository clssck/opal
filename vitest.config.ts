import { defineConfig } from 'vitest/config'

// Pure-logic tests (parser/resolver) run in Node — no DOM, no jsdom dependency,
// and independent of the app's Solid Vite config.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
})
