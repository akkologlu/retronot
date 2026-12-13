import { expect, type Page } from '@playwright/test'

// The account the single-user specs sign in with: a dedicated one when it is set,
// otherwise the smoke test's moderator. playwright.config.ts loads .env.e2e.local.
export const TEST_EMAIL = process.env.E2E_TEST_EMAIL || process.env.E2E_MOD_EMAIL || ''
export const TEST_PASSWORD = process.env.E2E_TEST_PASSWORD || process.env.E2E_MOD_PASSWORD || ''

export const NO_TEST_ACCOUNT = !TEST_EMAIL || !TEST_PASSWORD
export const NO_TEST_ACCOUNT_REASON =
  'No test account: set E2E_TEST_EMAIL/E2E_TEST_PASSWORD or E2E_MOD_EMAIL/E2E_MOD_PASSWORD in .env.e2e.local'

export async function loginAsTestUser(page: Page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(TEST_EMAIL)
  await page.getByLabel('Password').fill(TEST_PASSWORD)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
  // The dashboard streams in after the redirect: wait for it before reading it.
  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 20000 })
}
