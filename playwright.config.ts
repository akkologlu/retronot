import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'
import { testDatabase } from './e2e/target'

// Test accounts (E2E_*) and the Supabase project the specs and the application
// under test talk to. Only this file counts, never .env.local; variables already
// set in the shell win. e2e/target.ts refuses the production database.
if (existsSync('.env.e2e.local')) process.loadEnvFile('.env.e2e.local')
testDatabase(process.env)

const PORT = 3100
const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || `http://localhost:${PORT}`

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/target.ts',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: BASE_URL,
    // The cookie banner is answered, or it would cover what the specs click on.
    // cookies.spec.ts and whats-new.spec.ts start without this.
    storageState: {
      cookies: [],
      origins: [
        { origin: new URL(BASE_URL).origin, localStorage: [{ name: 'retronot-cookie-consent', value: '{"essential":true,"analytics":false}' }] },
      ],
    },
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  // Its own copy of the application, built for the test project: the address of
  // the database is fixed at build time.
  webServer: process.env.PLAYWRIGHT_BASE_URL
    ? undefined
    : {
        command: `npm run build && npm run start -- -p ${PORT}`,
        url: `${BASE_URL}/login`,
        env: { NEXT_PUBLIC_BASE_URL: BASE_URL },
        reuseExistingServer: false,
        stdout: 'pipe', // a failed build says why
        timeout: 300_000,
      },
})
