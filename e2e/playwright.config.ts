import { defineConfig, devices } from '@playwright/test'
import { BASE_URL } from './support/env.mjs'

const CI = !!process.env.CI

// End-to-end tests: the real PWA (production build embedded in the Go binary)
// against the real server, in Chromium emulating an iPhone. Build first with
// `make build`; `make e2e` does both.
export default defineConfig({
  testDir: './tests',
  fullyParallel: true,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  workers: CI ? 4 : undefined,
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: CI ? [['github'], ['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'iphone',
      // iPhone viewport, touch and user agent, in Chromium only: one browser
      // keeps CI fast, and service worker, IndexedDB and touch behave alike.
      use: { ...devices['iPhone 13'], browserName: 'chromium', defaultBrowserType: 'chromium' },
    },
  ],
  webServer: {
    command: 'node support/serve.mjs',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: !CI,
    stdout: 'ignore',
    stderr: 'pipe',
    timeout: 30_000,
  },
})
