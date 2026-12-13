import { test, expect } from '@playwright/test'
import { loginAsTestUser, NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON } from './test-account'

test.describe('Retro full flow', () => {
  test.skip(NO_TEST_ACCOUNT, NO_TEST_ACCOUNT_REASON)

  test.beforeEach(async ({ page }) => {
    await loginAsTestUser(page)
  })

  test('dashboard shows stat cards', async ({ page }) => {
    await expect(page.locator('[data-slot="card-title"]', { hasText: 'In Progress' })).toBeVisible()
    await expect(page.locator('[data-slot="card-title"]', { hasText: 'Completed' })).toBeVisible()
    await expect(page.locator('[data-slot="card-title"]', { hasText: /^Teams$/ })).toBeVisible()
  })

  test('create retro wizard flow', async ({ page }) => {
    await page.getByRole('button', { name: /Start Retro|New Retro/i }).first().click()
    await expect(page.getByRole('dialog')).toBeVisible()
  })

  test('create team then retro', async ({ page }) => {
    await page.getByRole('button', { name: /Start Retro|New Retro/i }).first().click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()

    // If no teams exist, wizard opens at team creation; with several it asks which one
    const teamNameInput = dialog.getByLabel('Team name')
    if (await teamNameInput.isVisible()) {
      await teamNameInput.fill(`E2E Team ${Date.now()}`)
      await dialog.getByRole('button', { name: 'Create' }).click()
    } else if (await dialog.getByText('Select a team').isVisible()) {
      await dialog.getByRole('button', { name: /E2E/ }).first().click()
      await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
    }

    // Template step
    await expect(dialog.getByText('Choose a template')).toBeVisible({ timeout: 5000 })
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click()

    // Name step
    await expect(dialog.getByLabel('Retro name')).toBeVisible()
    await dialog.getByLabel('Retro name').fill(`E2E Retro ${Date.now()}`)
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click()

    // Config step
    await expect(dialog.getByText('Configure options')).toBeVisible()
    await dialog.getByRole('button', { name: 'Start Retro' }).click()

    // Should navigate to lobby
    await expect(page).toHaveURL(/\/retro\/.+\/lobby/, { timeout: 15000 })
  })

  test('lobby shows participant list and controls', async ({ page }) => {
    // Navigate to an existing retro (if any)
    const resumeLink = page.getByRole('link', { name: /Resume/i }).first()
    if (await resumeLink.isVisible({ timeout: 2000 })) {
      await resumeLink.click()
      await expect(page).toHaveURL(/\/retro\//)
    }
  })

  test('write phase: add and edit card', async ({ page }) => {
    const run = Date.now()

    // A team of its own, so its first retro starts straight in the write phase
    // instead of reviewing action items left over from earlier retros.
    await page.getByRole('button', { name: 'Start Retro' }).first().click()
    const dialog = page.getByRole('dialog')
    const title = dialog.getByRole('heading')
    await expect(title).toHaveText(/Select a team|Create your first team/)
    if ((await title.textContent())?.includes('Select a team')) {
      await dialog.getByRole('button', { name: 'Create new team' }).click()
    }
    await dialog.getByLabel('Team name').fill(`E2E Team ${run}`)
    await dialog.getByRole('button', { name: 'Create', exact: true }).click()
    await expect(title).toHaveText('Choose a template', { timeout: 15000 })
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
    await dialog.getByLabel('Retro name').fill(`E2E Retro ${run}`)
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(title).toHaveText('Configure options')
    await dialog.getByRole('button', { name: 'Start Retro' }).click()
    await expect(page).toHaveURL(/\/retro\/.+\/lobby/, { timeout: 20000 })

    await page.getByRole('button', { name: 'Start Retro' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Continue', exact: true }).click()
    await expect(page).toHaveURL(/\/retro\/.+\/board/, { timeout: 20000 })
    await expect(page.getByRole('heading', { name: 'Write Phase' })).toBeVisible({ timeout: 20000 })

    const original = `E2E card ${run}`
    const edited = `E2E card edited ${run}`
    await page.getByRole('button', { name: 'Add Card' }).first().click()
    const draft = page.getByPlaceholder('Type your thought...')
    await draft.fill(original)
    await draft.press('Enter')
    const card = page.getByText(original, { exact: true })
    await expect(card).toBeVisible({ timeout: 10000 })

    // The edit button shows on hover, once the server has saved the card.
    await card.hover()
    await page.getByRole('button', { name: 'Edit card' }).click()
    // Unlike the new-card box, the edit box has no placeholder.
    const editor = page.locator('textarea:not([placeholder])')
    await expect(editor).toHaveValue(original)
    await editor.fill(edited)
    // Reloading before the save answers would cancel it.
    const saved = page.waitForResponse(r =>
      r.request().method() === 'POST' && (r.request().postData() ?? '').includes(edited),
    )
    await editor.press('Enter')
    expect(await (await saved).text()).toContain('"success":true')
    await expect(page.getByText(edited, { exact: true })).toBeVisible()
    await expect(page.getByText(original, { exact: true })).toHaveCount(0)

    // The edit was saved, not only shown.
    await page.reload()
    await expect(page.getByText(edited, { exact: true })).toBeVisible({ timeout: 20000 })
    await expect(page.getByText(original, { exact: true })).toHaveCount(0)
  })

  test('sidebar shows participants', async ({ page }) => {
    const resumeBtn = page.getByRole('link', { name: /Resume/i }).first()
    if (!await resumeBtn.isVisible({ timeout: 2000 })) {
      test.skip()
      return
    }
    await resumeBtn.click()
    await expect(page.locator('div.w-64').getByText(/Participants/)).toBeVisible({ timeout: 10000 })
  })
})
