import { existsSync } from 'node:fs'
import { defineConfig, devices } from '@playwright/test'

// Test accounts (E2E_*) and the Supabase project the specs talk to. Loaded here
// so every spec sees them; variables already set in the shell win.
for (const file of ['.env.local', '.env.e2e.local']) {
  if (existsSync(file)) process.loadEnvFile(file)
}

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: 'html',
  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:3000',
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: process.env.CI
    ? {
        command: 'npm run start',
        url: 'http://localhost:3000',
        reuseExistingServer: false,
      }
    : undefined,
})
