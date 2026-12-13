import { test, expect } from '@playwright/test'
import { loginAsTestUser, NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON } from './test-account'

test.describe('Auth flow', () => {
  test('login page renders all tabs', async ({ page }) => {
    await page.goto('/login')
    await expect(page.getByRole('tab', { name: 'Login' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Sign Up' })).toBeVisible()
    await expect(page.getByRole('tab', { name: 'Magic Link' })).toBeVisible()
  })

  test('login with invalid credentials shows error', async ({ page }) => {
    await page.goto('/login')
    await page.getByLabel('Email').fill('invalid@example.com')
    await page.getByLabel('Password').fill('wrongpassword')
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page.locator('[data-sonner-toast]')).toBeVisible({ timeout: 5000 })
  })

  test('magic link tab shows email form', async ({ page }) => {
    await page.goto('/login')
    await page.getByRole('tab', { name: 'Magic Link' }).click()
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send Magic Link' })).toBeVisible()
  })

  test('reset password page renders', async ({ page }) => {
    await page.goto('/reset-password')
    await expect(page.getByLabel('Email')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send Reset Link' })).toBeVisible()
  })

  test('unauthenticated user redirected from dashboard', async ({ page }) => {
    await page.goto('/dashboard')
    await expect(page).toHaveURL(/\/login/)
  })

  test('successful login redirects to dashboard', async ({ page }) => {
    test.skip(NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON)
    // Checks the redirect and that the dashboard renders.
    await loginAsTestUser(page)
  })

  test('sign out returns to login', async ({ page }) => {
    test.skip(NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON)
    await loginAsTestUser(page)

    await page.getByRole('button', { name: 'Sign Out' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Sign Out' }).click()
    // Signing out waits on Supabase, which can take several seconds.
    await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
  })
})
