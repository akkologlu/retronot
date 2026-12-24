import { test, expect, type Page } from '@playwright/test'

// In a browser as it comes: nothing is put into its storage first.
test.use({ storageState: { cookies: [], origins: [] } })

const banner = (page: Page) => page.getByRole('region', { name: 'Cookies' })
/** What the page asks for to count visits and measure its speed. */
const statistics = (page: Page) => {
  const requests: string[] = []
  page.on('request', (r) => { if (/insights/.test(new URL(r.url()).pathname)) requests.push(r.url()) })
  return requests
}

test('the banner asks on every page, and nothing is counted without a yes', async ({ page }) => {
  const requests = statistics(page)
  for (const path of ['/', '/login', '/cookie-policy']) {
    await page.goto(path)
    await expect(banner(page)).toBeVisible()
  }
  await page.getByRole('button', { name: 'Essentials Only' }).click()
  await expect(banner(page)).toBeHidden()
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect(banner(page)).toBeHidden()
  expect(requests).toEqual([])
})

test('after "Accept All" visits are counted, until the choice is changed', async ({ page }) => {
  const requests = statistics(page)
  await page.goto('/cookie-policy')
  await page.getByRole('button', { name: 'Accept All' }).click()
  await expect.poll(() => requests.length).toBeGreaterThanOrEqual(2)

  await page.getByRole('button', { name: 'Change your choice' }).click()
  await expect(banner(page)).toBeVisible()
  requests.length = 0
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect(banner(page)).toBeVisible()
  expect(requests).toEqual([])
})
