import { test, expect, type BrowserContext, type Page } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Joining a team from a retro link. Needs the same accounts as retro-smoke.spec.ts
// and writes real data to the configured Supabase project, prefixed "E2E Join".

const env = process.env
const MOD = { email: env.E2E_MOD_EMAIL ?? '', password: env.E2E_MOD_PASSWORD ?? '' }
const GUEST = { email: env.E2E_USER2_EMAIL ?? '', password: env.E2E_USER2_PASSWORD ?? '' }
const RUN = Date.now()

test.describe.serial('Joining a team from a retro link', () => {
  test.skip(!MOD.email || !GUEST.email, 'E2E_* credentials not set')
  test.setTimeout(60_000)

  let context: BrowserContext
  let page: Page
  let owner: SupabaseClient
  let teamId = ''
  let retroId = ''
  const join = () => page.getByRole('button', { name: 'Join Team & Retro' })

  test.beforeAll(async ({ browser }) => {
    owner = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { data: session, error } = await owner.auth.signInWithPassword(MOD)
    if (error) throw error
    const userId = session.user.id
    const team = await owner.from('teams').insert({ name: `E2E Join Team ${RUN}`, owner_id: userId }).select().single()
    if (team.error) throw team.error
    teamId = team.data.id
    const member = await owner.from('team_members').insert({ team_id: teamId, user_id: userId, role: 'owner' })
    if (member.error) throw member.error
    const retro = await owner
      .from('retros')
      .insert({ name: `E2E Join Retro ${RUN}`, team_id: teamId, template_type: 'start-stop-continue', created_by: userId, phase: 'lobby', config: {} })
      .select()
      .single()
    if (retro.error) throw retro.error
    retroId = retro.data.id

    context = await browser.newContext()
    page = await context.newPage()
    await page.goto('/login')
    await page.getByLabel('Email').fill(GUEST.email)
    await page.getByLabel('Password').fill(GUEST.password)
    await page.getByRole('button', { name: 'Sign In' }).click()
    await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
  })

  test.afterAll(async () => {
    await context?.close()
  })

  test('the join button makes the user a member of the team', async () => {
    await page.goto(`/retro/${retroId}`)
    await expect(join()).toBeVisible({ timeout: 20000 })
    await join().click()
    const members = async () => (await owner.from('team_members').select('user_id').eq('team_id', teamId)).data?.length
    await expect.poll(members, { timeout: 20000 }).toBe(2)
  })

  // KNOWN DEFECT, tracked as PR 6B: the membership is saved, but the page stays on
  // the join card until it is reloaded. This test is expected to fail; once the
  // defect is fixed it is reported as an unexpected pass, and test.fail must go.
  test('joining opens the retro without a reload', async () => {
    test.fail(true, 'Known defect (PR 6B): the page stays on the join card after joining')
    await expect(page).toHaveURL(/\/retro\/.+\/lobby/, { timeout: 10000 })
  })

  test('a member who opens the retro link reaches the lobby', async () => {
    await page.goto(`/retro/${retroId}`)
    await expect(page).toHaveURL(/\/retro\/.+\/lobby/, { timeout: 20000 })
    await expect(join()).toHaveCount(0)
  })
})
