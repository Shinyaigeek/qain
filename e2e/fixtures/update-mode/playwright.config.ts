import { defineConfig } from '@playwright/test'

// Run by tests/matcher.spec.ts as a nested Playwright process, because
// --update-snapshots is a whole-run setting a test cannot change for itself.
export default defineConfig({
  testDir: '.',
  reporter: 'line',
  use: {
    channel: process.env.QAIN_CHROME_PATH ? undefined : 'chrome',
    launchOptions: process.env.QAIN_CHROME_PATH
      ? { executablePath: process.env.QAIN_CHROME_PATH }
      : {},
  },
})
