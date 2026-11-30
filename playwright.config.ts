import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: 'tests',
  testMatch: '**/*.browser.ts',
  workers: 1,
  use: { actionTimeout: 5000, launchOptions: { executablePath: process.env.UNIREMOTE_CHROME }, screenshot: 'only-on-failure' },
})
