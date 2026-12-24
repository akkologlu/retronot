import { test, expect } from '@playwright/test'
import { setNewsSeen } from './news'
import { NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON, TEST_EMAIL, TEST_PASSWORD } from './test-account'

// In a browser as it comes: nothing is put into its storage first.
test.describe("What's new", () => {
  test.use({ storageState: { cookies: [], origins: [] } })
  test.skip(NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON)
  test.afterEach(() => setNewsSeen(true, [[TEST_EMAIL, TEST_PASSWORD]]))

  test('opens without an answer to the cookie banner, and not again once it is closed', async ({ page }) => {
    await setNewsSeen(false, [[TEST_EMAIL, TEST_PASSWORD]])
    await page.goto('/login')
    await page.getByLabel('Email').fill(TEST_EMAIL)
    await page.getByLabel('Password').fill(TEST_PASSWORD)
    await page.getByRole('button', { name: 'Sign In' }).click()
    const news = page.getByRole('dialog', { name: /new in RetroNot/ })
    await expect(news).toBeVisible({ timeout: 30000 })

    const saved = page.waitForResponse((r) => r.url().includes('/auth/v1/user') && r.request().method() === 'PUT')
    await page.keyboard.press('Escape')
    await expect(news).toBeHidden()
    // The banner was behind the window and can be answered now.
    await page.getByRole('button', { name: 'Essentials Only' }).click()
    await expect(page.getByRole('region', { name: 'Cookies' })).toBeHidden()
    expect((await saved).ok()).toBe(true)

    await page.reload()
    await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible({ timeout: 20000 })
    await page.waitForTimeout(5000) // it would wait up to 4 s before it opens
    await expect(news).toBeHidden()
  })
})
