import { test, expect, type Browser, type BrowserContext, type Page, type Route } from '@playwright/test'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

// Multi-user smoke test. Needs real test accounts in .env.e2e.local (see E2E_* below;
// playwright.config.ts loads the file) and writes real data to the configured
// Supabase project, all prefixed "E2E Smoke".

const env = process.env
const CREDENTIALS = {
  mod: { email: env.E2E_MOD_EMAIL ?? '', password: env.E2E_MOD_PASSWORD ?? '' },
  u2: { email: env.E2E_USER2_EMAIL ?? '', password: env.E2E_USER2_PASSWORD ?? '' },
  u3: { email: env.E2E_USER3_EMAIL ?? '', password: env.E2E_USER3_PASSWORD ?? '' },
}
type UserKey = keyof typeof CREDENTIALS

const RUN = Date.now()
const TEAM_NAME = `E2E Smoke Team ${RUN}`
const ITEMS = { done: `Smoke item done ${RUN}`, carry: `Smoke item carry ${RUN}`, drop: `Smoke item drop ${RUN}` }
const CARD_COUNT = 5
const STALE_READ_HOLD_MS = 1200

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const retroIdOf = (page: Page) => page.url().match(/\/retro\/([0-9a-f-]{36})/)![1]

const sidebar = (page: Page) => page.locator('div.w-64')
const sidebarTitle = (page: Page) => sidebar(page).locator('span.font-semibold')
const sidebarNames = (page: Page) => sidebar(page).locator('.group span.truncate.font-medium').allTextContents()

async function pressBack(page: Page) {
  await page.goBack({ timeout: 5000 }).catch(() => {})
  await sleep(600)
}

async function expectBackBlocked(page: Page, visibleAfter: ReturnType<Page['getByText']>) {
  const url = page.url()
  await pressBack(page)
  await pressBack(page)
  expect(page.url()).toBe(url)
  await expect(visibleAfter).toBeVisible()
}

async function login(context: BrowserContext, user: UserKey) {
  const page = await context.newPage()
  await page.goto('/login')
  await page.getByLabel('Email').fill(CREDENTIALS[user].email)
  await page.getByLabel('Password').fill(CREDENTIALS[user].password)
  await page.getByRole('button', { name: 'Sign In' }).click()
  await expect(page).toHaveURL(/\/dashboard/, { timeout: 20000 })
  return page
}

async function createRetro(page: Page, name: string) {
  await page.goto('/dashboard')
  await page.getByRole('button', { name: 'Start Retro' }).first().click()
  const dialog = page.getByRole('dialog')
  const title = dialog.getByRole('heading')
  await expect(title).toHaveText(/Select a team|Choose a template/)
  if ((await title.textContent())?.includes('Select a team')) {
    await dialog.getByRole('button', { name: new RegExp(TEAM_NAME) }).click()
    await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
  }
  await expect(title).toHaveText('Choose a template')
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
  await dialog.getByLabel('Retro name').fill(name)
  await dialog.getByRole('button', { name: 'Continue', exact: true }).click()
  await expect(title).toHaveText('Configure options')
  await dialog.getByRole('button', { name: 'Start Retro' }).click()
  await expect(page).toHaveURL(/\/retro\/.+\/lobby/, { timeout: 20000 })
}

// Opens a retro as a member of its team. Joining the team from the retro link has
// its own spec, retro-join.spec.ts.
async function openRetro(page: Page, retroId: string) {
  await page.goto(`/retro/${retroId}`)
  await expect(page).toHaveURL(/\/retro\/.+\/(lobby|board)/, { timeout: 20000 })
}

// Replays a server action as this user, bypassing the UI, and returns the raw response.
async function replayAction(page: Page, actionId: string, args: unknown[]) {
  return page.evaluate(
    async ({ actionId, args }) => {
      const res = await fetch(location.href, {
        method: 'POST',
        headers: { 'Next-Action': actionId, Accept: 'text/x-component', 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(args),
      })
      return res.text()
    },
    { actionId, args },
  )
}

// Phase moves go through a confirmation dialog.
async function confirmPhaseMove(page: Page, button: string, confirm = 'Continue') {
  await page.getByRole('button', { name: button, exact: button === 'Back' }).click()
  await page.getByRole('dialog').getByRole('button', { name: confirm, exact: true }).click()
  // The dialog stays up while the move is in flight and closes with the phase change.
  await expect(page.getByRole('dialog')).toBeHidden({ timeout: 20000 })
}

async function captureActionId(page: Page, trigger: () => Promise<void>) {
  const request = page.waitForRequest(r => r.method() === 'POST' && !!r.headers()['next-action'])
  await trigger()
  return (await request).headers()['next-action']
}

// Every retros read this page makes gets the server's answer immediately, but is only
// delivered later. A click made in between reproduces a stale poll landing mid-transition.
async function holdRetroReads(page: Page, holdMs: number) {
  let onRead: (() => void) | null = null
  const handler = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    onRead?.()
    onRead = null
    await sleep(holdMs)
    await route.fulfill({ response }).catch(() => {})
  }
  await page.route('**/rest/v1/retros?*', handler)
  return {
    nextRead: () => new Promise<void>(resolve => { onRead = resolve }),
    release: () => page.unroute('**/rest/v1/retros?*', handler),
  }
}

// Records each change of the "topic : card" shown, including frames during transitions.
async function recordTopics(page: Page) {
  await page.evaluate(() => {
    const read = () => {
      const topic = document.body.textContent?.match(/Topic (\d+) of/)?.[1] ?? '?'
      const card = document.querySelector('p.text-2xl')?.textContent ?? '?'
      return `${topic}:${card}`
    }
    const w = window as unknown as { __topics: string[] }
    w.__topics = [read()]
    new MutationObserver(() => {
      const value = read()
      if (w.__topics[w.__topics.length - 1] !== value) w.__topics.push(value)
    }).observe(document.body, { subtree: true, childList: true, characterData: true })
  })
}

const readTopics = (page: Page) => page.evaluate(() => (window as unknown as { __topics: string[] }).__topics)
const topicOf = (entry: string) => Number(entry.split(':')[0])

test.describe.serial('Retro smoke (3 users)', () => {
  test.skip(!CREDENTIALS.mod.email || !CREDENTIALS.u2.email || !CREDENTIALS.u3.email, 'E2E_* credentials not set')
  test.setTimeout(180_000)
  test.use({ actionTimeout: 20_000 })

  const contexts: BrowserContext[] = []
  const pages = {} as Record<UserKey, Page>
  const clients = {} as Record<UserKey, SupabaseClient>
  const userIds = {} as Record<UserKey, string>
  const pageErrors: string[] = []
  const trackErrors = (page: Page, user: string) => page.on('pageerror', e => pageErrors.push(`${user}: ${e.message}`))
  let retroA = ''
  let retroB = ''
  let advanceActionId = ''
  let teamId = ''

  test.beforeAll(async ({ browser }: { browser: Browser }) => {
    for (const user of Object.keys(CREDENTIALS) as UserKey[]) {
      const context = await browser.newContext()
      contexts.push(context)
      pages[user] = await login(context, user)
      trackErrors(pages[user], user)

      clients[user] = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
      const { data, error } = await clients[user].auth.signInWithPassword(CREDENTIALS[user])
      if (error) throw error
      userIds[user] = data.user.id
    }

    const { data: team, error } = await clients.mod
      .from('teams')
      .insert({ name: TEAM_NAME, owner_id: userIds.mod })
      .select()
      .single()
    if (error) throw error
    teamId = team.id
    const { error: memberError } = await clients.mod
      .from('team_members')
      .insert({ team_id: team.id, user_id: userIds.mod, role: 'owner' })
    if (memberError) throw memberError
  })

  // Membership through the same function the "Join Team & Retro" button calls.
  const joinTeam = async (user: UserKey, retroId: string) => {
    const { error } = await clients[user].rpc('join_team_via_retro', { p_retro_id: retroId })
    if (error) throw error
  }

  test.afterAll(async () => {
    await Promise.all(contexts.map(context => context.close()))
  })

  test('participants who join at the same time see the same list', async () => {
    await createRetro(pages.mod, `E2E Smoke Retro A ${RUN}`)
    retroA = retroIdOf(pages.mod)
    await Promise.all([joinTeam('u2', retroA), joinTeam('u3', retroA)])
    await Promise.all([openRetro(pages.u2, retroA), openRetro(pages.u3, retroA)])

    for (const page of Object.values(pages)) {
      await expect(sidebarTitle(page)).toHaveText('Participants (3/3 online)', { timeout: 15000 })
    }
    const lists = await Promise.all(Object.values(pages).map(sidebarNames))
    console.warn('[smoke] sidebar names:', lists[0])
    expect(lists[1]).toEqual(lists[0])
    expect(lists[2]).toEqual(lists[0])
  })

  test('first retro of a team skips review, and Back is blocked in every active phase', async () => {
    // Cancelling the confirmation leaves everyone in the lobby.
    await pages.mod.getByRole('button', { name: 'Start Retro' }).click()
    await pages.mod.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(pages.mod).toHaveURL(/\/lobby/)

    advanceActionId = await captureActionId(pages.mod, () => confirmPhaseMove(pages.mod, 'Start Retro'))
    for (const page of Object.values(pages)) {
      await expect(page.getByRole('heading', { name: 'Write Phase' })).toBeVisible({ timeout: 20000 })
      await expect(page).toHaveURL(/\/board/)
    }

    // A repeated "Start Retro" (double click, stale tab) must not skip the write phase.
    await replayAction(pages.mod, advanceActionId, [retroA, 'lobby'])
    const phaseOf = async (id: string) =>
      (await clients.mod.from('retros').select('phase').eq('id', id).single()).data?.phase
    expect(await phaseOf(retroA)).toBe('write')

    // A half-typed card proves Back does not remount the page.
    await pages.mod.getByRole('button', { name: 'Add Card' }).first().click()
    const draft = pages.mod.getByPlaceholder('Type your thought...')
    await draft.fill('draft survives back')
    await expectBackBlocked(pages.mod, pages.mod.getByRole('heading', { name: 'Write Phase' }))
    await expectBackBlocked(pages.u2, pages.u2.getByRole('heading', { name: 'Write Phase' }))
    await expect(draft).toHaveValue('draft survives back')

    for (let i = 1; i <= CARD_COUNT; i++) {
      // The composer closes after each card.
      if (i > 1) await pages.mod.getByRole('button', { name: 'Add Card' }).first().click()
      await draft.fill(`Smoke card ${i} ${RUN}`)
      await draft.press('Enter')
      await expect(pages.mod.getByText(`Smoke card ${i} ${RUN}`)).toBeVisible()
    }

    // No review phase in this retro, so the write phase has nothing to go back to.
    await expect(pages.mod.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)

    await confirmPhaseMove(pages.mod, 'Next Phase')
    await expect(pages.mod.getByRole('heading', { name: 'Grouping Phase' })).toBeVisible({ timeout: 20000 })
    await expectBackBlocked(pages.mod, pages.mod.getByRole('heading', { name: 'Grouping Phase' }))

    await confirmPhaseMove(pages.mod, 'Next Phase')
    await expect(pages.mod.getByRole('heading', { name: 'Voting Phase' })).toBeVisible({ timeout: 20000 })
    await expectBackBlocked(pages.mod, pages.mod.getByRole('heading', { name: 'Voting Phase' }))

    // The moderator can step back a phase; participants follow and nothing is lost.
    await expect(pages.u2.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
    await confirmPhaseMove(pages.mod, 'Back', 'Go back')
    for (const page of Object.values(pages)) {
      await expect(page.getByRole('heading', { name: 'Grouping Phase' })).toBeVisible({ timeout: 20000 })
    }
    await expect(pages.mod.getByText(`Smoke card 1 ${RUN}`)).toBeVisible()
    await confirmPhaseMove(pages.mod, 'Next Phase')
    await expect(pages.mod.getByRole('heading', { name: 'Voting Phase' })).toBeVisible({ timeout: 20000 })

    await confirmPhaseMove(pages.mod, 'Next Phase')
    for (const page of Object.values(pages)) {
      await expect(page.getByRole('heading', { name: 'Discussion Phase' })).toBeVisible({ timeout: 20000 })
    }
    await expect(pages.mod.getByText(`Topic 1 of ${CARD_COUNT}`)).toBeVisible()
    await expectBackBlocked(pages.mod, pages.mod.getByText(`Topic 1 of ${CARD_COUNT}`))
  })

  test('only the moderator can add and delete action items', async () => {
    const input = pages.mod.getByPlaceholder('Add an action item...')
    const add = async (page: Page, content: string) => {
      await page.getByPlaceholder('Add an action item...').fill(content)
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      await expect(page.getByText(content)).toBeVisible()
    }
    await expect(input).toBeVisible()
    await add(pages.mod, ITEMS.done)
    await add(pages.mod, ITEMS.carry)
    await add(pages.mod, ITEMS.drop)
    const toDelete = `Smoke item delete ${RUN}`
    await add(pages.mod, toDelete)

    // Non-moderators see the items read-only.
    for (const page of [pages.u2, pages.u3]) {
      await expect(page.getByText(toDelete)).toBeVisible({ timeout: 10000 })
      await expect(page.getByPlaceholder('Add an action item...')).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Delete action item' })).toHaveCount(0)
    }

    // Going around the UI must fail at the database too.
    const { data: rows } = await clients.mod.from('action_items').select('id, content').eq('retro_id', retroA)
    const target = rows!.find(r => r.content === toDelete)!
    const forged = await clients.u2.from('action_items').insert({ retro_id: retroA, content: 'forged' }).select()
    expect(forged.error?.code).toBe('42501')
    const forgedDelete = await clients.u2.from('action_items').delete().eq('id', target.id).select()
    expect(forgedDelete.data ?? []).toHaveLength(0)
    const stillThere = await clients.mod.from('action_items').select('id').eq('id', target.id)
    expect(stillThere.data).toHaveLength(1)

    await pages.mod
      .locator('div.bg-muted\\/50', { hasText: toDelete })
      .getByRole('button', { name: 'Delete action item' })
      .click()
    await expect(pages.mod.getByText(toDelete)).toHaveCount(0)
    await expect(pages.u2.getByText(toDelete)).toHaveCount(0, { timeout: 10000 })
    const gone = await clients.mod.from('action_items').select('id').eq('id', target.id)
    expect(gone.data).toHaveLength(0)

    // Permissions follow a moderator transfer, in both the UI and the database.
    const { data: order } = await clients.mod
      .from('retro_participants')
      .select('id, user_id, joined_at')
      .eq('retro_id', retroA)
    // As the sidebar sorts them: a page knows milliseconds, the database microseconds.
    // Two people who joined within the same millisecond can stand the other way round there.
    order!.sort((a, b) => Date.parse(a.joined_at!) - Date.parse(b.joined_at!) || a.id.localeCompare(b.id))
    const transferTo = async (from: Page, to: UserKey) => {
      const row = sidebar(from).locator('.group').nth(order!.findIndex(p => p.user_id === userIds[to]))
      await row.hover()
      await row.getByRole('button', { name: /moderator$/ }).click()
    }
    await transferTo(pages.mod, 'u2')
    await expect(pages.u2.getByPlaceholder('Add an action item...')).toBeVisible({ timeout: 10000 })
    await expect(pages.mod.getByPlaceholder('Add an action item...')).toHaveCount(0, { timeout: 10000 })

    const allowed = await clients.u2.from('action_items').insert({ retro_id: retroA, content: 'allowed' }).select().single()
    expect(allowed.error).toBeNull()
    const allowedDelete = await clients.u2.from('action_items').delete().eq('id', allowed.data.id).select()
    expect(allowedDelete.data).toHaveLength(1)
    const oldMod = await clients.mod.from('action_items').insert({ retro_id: retroA, content: 'forged' }).select()
    expect(oldMod.error?.code).toBe('42501')

    await transferTo(pages.u2, 'mod')
    await expect(input).toBeVisible({ timeout: 10000 })
    await expect(pages.mod.getByRole('button', { name: 'Next', exact: true })).toBeVisible({ timeout: 10000 })
  })

  test('moving between discussion cards never shows the old card again', async () => {
    const everyone = Object.values(pages)
    await Promise.all(everyone.map(recordTopics))
    const holds = {
      mod: await holdRetroReads(pages.mod, STALE_READ_HOLD_MS),
      u2: await holdRetroReads(pages.u2, STALE_READ_HOLD_MS),
      u3: await holdRetroReads(pages.u3, STALE_READ_HOLD_MS),
    }
    const next = pages.mod.getByRole('button', { name: 'Next', exact: true })
    const waitForTopic = async (n: number) => {
      for (const page of everyone) {
        await expect(page.getByText(`Topic ${n} of ${CARD_COUNT}`)).toBeVisible({ timeout: 10000 })
      }
    }

    // Stale read in flight on the moderator's page.
    await holds.mod.nextRead()
    await next.click()
    await waitForTopic(2)
    await sleep(STALE_READ_HOLD_MS + 800)

    // Stale read in flight on a participant's page.
    await holds.u2.nextRead()
    await next.click()
    await waitForTopic(3)
    await sleep(STALE_READ_HOLD_MS + 800)

    // Rapid moves: late realtime echoes of the earlier move land on the newer card.
    await next.click()
    await expect(pages.mod.getByText(`Topic 4 of ${CARD_COUNT}`)).toBeVisible()
    await expect(next).toBeEnabled()
    await next.click()
    await waitForTopic(5)
    await sleep(STALE_READ_HOLD_MS + 800)

    const expected = [1, 2, 3, 4, 5]
    for (const [i, page] of everyone.entries()) {
      const seen = await readTopics(page)
      console.warn(`[smoke] discussion timeline #${i}:`, seen.map(topicOf).join(' -> '))
      const topics = seen.map(topicOf)
      // Participants may skip a frame on rapid moves; nobody may ever go backwards.
      expect(topics.every((t, j) => j === 0 || t > topics[j - 1]), `went backwards: ${topics}`).toBe(true)
      expect(topics[topics.length - 1]).toBe(5)
      if (page === pages.mod) expect(topics).toEqual(expected)

      // A topic number must never be shown together with a different topic's card.
      const cardByTopic = new Map<number, string>()
      for (const entry of seen) {
        const card = entry.slice(entry.indexOf(':') + 1)
        const known = cardByTopic.get(topicOf(entry))
        if (known) expect(card, `topic ${topicOf(entry)} showed two cards`).toBe(known)
        cardByTopic.set(topicOf(entry), card)
      }
    }

    // Diagnostic only: a read held past the 3s guard shows what the recorder would catch.
    if (env.SMOKE_SENSITIVITY) {
      await holds.mod.release()
      const longHold = await holdRetroReads(pages.mod, 4500)
      await longHold.nextRead()
      await pages.mod.getByRole('button', { name: 'Previous' }).click()
      await sleep(4500 + 500)
      const seen = (await readTopics(pages.mod)).map(topicOf)
      console.warn('[smoke] sensitivity (read held past the guard):', seen.join(' -> '))
      await longHold.release()
      await expect(pages.mod.getByText(`Topic 4 of ${CARD_COUNT}`)).toBeVisible({ timeout: 12000 })
      await holds.u2.release()
      await holds.u3.release()
    } else {
      await holds.mod.release()
      await holds.u2.release()
      await holds.u3.release()
    }
  })

  test('finishing moves everyone to the summary, where Back works again', async () => {
    const next = pages.mod.getByRole('button', { name: 'Next', exact: true })
    while (await next.isVisible()) {
      await expect(next).toBeEnabled()
      await next.click()
      await sleep(300)
    }
    await confirmPhaseMove(pages.mod, 'Finish')
    for (const page of Object.values(pages)) {
      await expect(page).toHaveURL(/\/summary/, { timeout: 20000 })
    }

    const left = async () => {
      for (let i = 0; i < 3 && pages.mod.url().includes(retroA); i++) await pressBack(pages.mod)
      return !pages.mod.url().includes(retroA)
    }
    expect(await left(), 'Back should leave a finished retro').toBe(true)
  })

  test('participant list converges through polling alone', async () => {
    await createRetro(pages.mod, `E2E Smoke Retro B ${RUN}`)
    retroB = retroIdOf(pages.mod)

    // Back is not blocked in the lobby.
    await pressBack(pages.mod)
    await expect(pages.mod).toHaveURL(/\/dashboard/)
    await pages.mod.goForward()
    await expect(pages.mod).toHaveURL(/\/lobby/)

    // No realtime at all for this client: only the poll can reveal who joins next.
    const offlinePage = await contexts[1].newPage()
    trackErrors(offlinePage, 'u2-no-realtime')
    await offlinePage.routeWebSocket(/realtime/, ws => ws.close())
    await openRetro(offlinePage, retroB)
    await expect(sidebarTitle(offlinePage)).toHaveText('Participants (2) Reconnecting…', { timeout: 15000 })

    await openRetro(pages.u3, retroB)
    await expect(sidebarTitle(offlinePage)).toHaveText('Participants (3) Reconnecting…', { timeout: 12000 })
    await offlinePage.close()

    await openRetro(pages.u2, retroB)
    for (const page of Object.values(pages)) {
      await expect(sidebarTitle(page)).toHaveText('Participants (3/3 online)', { timeout: 15000 })
    }
    const lists = await Promise.all(Object.values(pages).map(sidebarNames))
    expect(lists[1]).toEqual(lists[0])
    expect(lists[2]).toEqual(lists[0])
    // Presence decides online status once everyone is connected.
    await expect(sidebar(pages.mod).getByText('Online', { exact: true })).toHaveCount(3, { timeout: 15000 })
  })

  test('open action items become a review phase that gates the retro', async () => {
    await expect(pages.mod.getByRole('button', { name: 'Start Retro' })).toBeVisible({ timeout: 15000 })
    await confirmPhaseMove(pages.mod, 'Start Retro')

    const reviewHint = (page: Page) => page.getByText('Review what the team committed to')
    const rowOf = (page: Page, item: string) => page.locator('div.rounded-md.border', { hasText: item })
    const resolvedRow = (page: Page, status: string) => page.getByText(`· ${status}`)
    const everyone = Object.values(pages)

    for (const page of everyone) {
      await expect(reviewHint(page)).toBeVisible({ timeout: 20000 })
      await expect(page).toHaveURL(/\/board/)
      for (const item of Object.values(ITEMS)) await expect(rowOf(page, item)).toBeVisible()
    }

    await expectBackBlocked(pages.mod, reviewHint(pages.mod))
    await expectBackBlocked(pages.u2, reviewHint(pages.u2))

    // Participants only watch.
    for (const page of [pages.u2, pages.u3]) {
      await expect(page.getByRole('button', { name: 'Done' })).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Continue to Writing' })).toHaveCount(0)
      await expect(page.getByText('Waiting for moderator to review')).toBeVisible()
    }

    const proceed = pages.mod.getByRole('button', { name: 'Continue to Writing' })
    await expect(proceed).toBeDisabled()
    await expect(pages.mod.getByText('0 of 3 reviewed')).toBeVisible()

    // The server enforces the same rules when the UI is bypassed.
    expect(await replayAction(pages.mod, advanceActionId, [retroB, 'review'])).toContain('Review all action items')
    expect(await replayAction(pages.u2, advanceActionId, [retroB, 'review'])).toContain('Not authorized')

    const { data: previous } = await clients.mod.from('action_items').select('id, content, completed').eq('retro_id', retroA)
    const idOf = (content: string) => previous!.find(i => i.content === content)!.id

    const resolveActionId = await captureActionId(pages.mod, () =>
      rowOf(pages.mod, ITEMS.done).getByRole('button', { name: 'Done', exact: true }).click(),
    )
    for (const page of everyone) await expect(resolvedRow(page, 'done')).toBeVisible({ timeout: 10000 })

    expect(await replayAction(pages.u2, resolveActionId, [retroB, idOf(ITEMS.carry), 'done'])).toContain('Not authorized')

    // Repeating a decision is safe and changes nothing; a different one is refused
    // with the outcome on record.
    const stored = async () => {
      const items = await clients.mod.from('action_items').select('*').in('retro_id', [retroA, retroB]).order('id')
      const retro = await clients.mod.from('retros').select('config').eq('id', retroB).single()
      expect(items.error ?? retro.error).toBeNull()
      return { items: items.data, config: retro.data!.config }
    }
    const expectSettled = async (item: string, decision: string, other: string) => {
      const before = await stored()
      const repeated = await replayAction(pages.mod, resolveActionId, [retroB, idOf(item), decision])
      expect(repeated).toContain('"success":true')
      expect(repeated).not.toContain('"error"')
      const conflicting = await replayAction(pages.mod, resolveActionId, [retroB, idOf(item), other])
      expect(conflicting).toContain(`already marked as ${decision}`)
      expect(conflicting).not.toContain('"success":true')
      expect(await stored()).toEqual(before)
    }
    await expectSettled(ITEMS.done, 'done', 'carried')

    // Decisions survive a reload.
    await pages.u3.reload()
    await expect(resolvedRow(pages.u3, 'done')).toBeVisible({ timeout: 15000 })

    await expect(proceed).toBeDisabled()
    await rowOf(pages.mod, ITEMS.carry).getByRole('button', { name: 'Carry', exact: true }).click()
    for (const page of everyone) {
      await expect(resolvedRow(page, 'carried')).toBeVisible({ timeout: 10000 })
      // The carried copy is listed right away, so the moderator can date it in this phase.
      await expect(page.getByText('Carried over (1)')).toBeVisible({ timeout: 10000 })
    }
    await expect(proceed).toBeDisabled()

    await rowOf(pages.mod, ITEMS.drop).getByRole('button', { name: /^Drop/ }).click()
    for (const page of everyone) await expect(resolvedRow(page, 'dropped')).toBeVisible({ timeout: 10000 })
    await expectSettled(ITEMS.carry, 'carried', 'dropped')
    await expectSettled(ITEMS.drop, 'dropped', 'done')

    await expect(pages.mod.getByText('3 of 3 reviewed')).toBeVisible()
    await expect(proceed).toBeEnabled()

    const { data: after } = await clients.mod.from('action_items').select('content, completed, resolution').eq('retro_id', retroA)
    const completed = (content: string) => after!.find(i => i.content === content)!.completed
    expect(completed(ITEMS.done)).toBe(true)
    expect(completed(ITEMS.carry)).toBe(false)
    expect(completed(ITEMS.drop)).toBe(false)
    const resolution = (content: string) => after!.find(i => i.content === content)!.resolution
    expect(resolution(ITEMS.done)).toBe('done')
    expect(resolution(ITEMS.carry)).toBe('carried')
    expect(resolution(ITEMS.drop)).toBe('dropped')

    const { data: carried } = await clients.mod.from('action_items').select('content, carried_over_from').eq('retro_id', retroB)
    expect(carried).toEqual([{ content: ITEMS.carry, carried_over_from: idOf(ITEMS.carry) }])
  })

  test('a carried item without a due date can be dated during review', async () => {
    const dueDate = (await clients.mod.from('action_items').select('due_date').eq('retro_id', retroB).single()).data
    expect(dueDate?.due_date).toBeNull()

    // Participants read the date; only the moderator sets it.
    await expect(pages.u2.getByText('No due date')).toBeVisible()
    await expect(pages.u2.getByLabel(`Due date for ${ITEMS.carry}`)).toHaveCount(0)
    await expect(pages.u2.getByRole('button', { name: `Delete ${ITEMS.carry}` })).toHaveCount(0)

    await pages.mod.getByLabel(`Due date for ${ITEMS.carry}`).fill('2030-01-15')
    await expect(pages.u2.getByText('2030-01-15')).toBeVisible({ timeout: 10000 })
    await expect(pages.u3.getByText('2030-01-15')).toBeVisible({ timeout: 10000 })
    const saved = (await clients.mod.from('action_items').select('due_date').eq('retro_id', retroB).single()).data
    expect(saved?.due_date).toBe('2030-01-15')

    await confirmPhaseMove(pages.mod, 'Continue to Writing')
    for (const page of Object.values(pages)) {
      await expect(page.getByRole('heading', { name: 'Write Phase' })).toBeVisible({ timeout: 20000 })
    }
  })

  test('carried items are not listed under the discussed cards', async () => {
    const draft = pages.mod.getByPlaceholder('Type your thought...')
    await pages.mod.getByRole('button', { name: 'Add Card' }).first().click()
    await draft.fill(`Smoke card B ${RUN}`)
    await draft.press('Enter')
    await expect(pages.mod.getByText(`Smoke card B ${RUN}`)).toBeVisible()
    for (const heading of ['Grouping Phase', 'Voting Phase', 'Discussion Phase']) {
      await confirmPhaseMove(pages.mod, 'Next Phase')
      await expect(pages.mod.getByRole('heading', { name: heading })).toBeVisible({ timeout: 20000 })
    }

    for (const page of Object.values(pages)) {
      await expect(page.getByRole('heading', { name: 'Discussion Phase' })).toBeVisible({ timeout: 20000 })
      await expect(page.getByText(`Smoke card B ${RUN}`)).toBeVisible()
      await expect(page.getByText('Carried over')).toHaveCount(0)
      await expect(page.getByText(ITEMS.carry)).toHaveCount(0)
    }
  })

  test('anyone can leave the session, and a leaving moderator hands over', async () => {
    const leave = async (page: Page) => {
      await sidebar(page).getByRole('button', { name: 'Leave session' }).click()
      await page.getByRole('dialog').getByRole('button', { name: 'Leave', exact: true }).click()
      await expect(page).toHaveURL(/\/dashboard/, { timeout: 15000 })
    }

    await leave(pages.u3)
    await expect(sidebar(pages.mod).getByText('Online', { exact: true })).toHaveCount(2, { timeout: 15000 })

    await sidebar(pages.mod).getByRole('button', { name: 'Leave session' }).click()
    await expect(pages.mod.getByRole('dialog')).toContainText('moderator role will pass to')
    await pages.mod.getByRole('dialog').getByRole('button', { name: 'Leave', exact: true }).click()
    await expect(pages.mod).toHaveURL(/\/dashboard/, { timeout: 15000 })

    // The remaining participant can run the retro straight away.
    await expect(pages.u2.getByRole('button', { name: 'Finish' })).toBeVisible({ timeout: 10000 })
    const retro = (await clients.mod.from('retros').select('moderator_id').eq('id', retroB).single()).data
    expect(retro?.moderator_id).toBe(userIds.u2)

    await confirmPhaseMove(pages.u2, 'Finish')
    await expect(pages.u2).toHaveURL(/\/summary/, { timeout: 20000 })
  })

  test('carried items appear on the summary with their card, and once on the team page', async () => {
    await expect(pages.u2.getByText('Carried over')).toBeVisible({ timeout: 15000 })
    await expect(pages.u2.getByText(ITEMS.carry)).toBeVisible()
    await expect(pages.u2.getByText('Due 2030-01-15')).toBeVisible()

    // The copy has no card of its own; the summary shows the card the original was written for.
    const cardOf = async (item: string) => {
      const { data } = await clients.mod.from('action_items').select('card_id').eq('retro_id', retroA).eq('content', item).single()
      return (await clients.mod.rpc('board_cards', { p_retro_id: retroA }).eq('id', data?.card_id).single()).data as { content: string } | null
    }
    const sourceCard = (await cardOf(ITEMS.carry))?.content
    expect(sourceCard).toBeTruthy()
    await expect(pages.u2.getByTestId('carried-summary-item').filter({ hasText: ITEMS.carry })).toContainText(sourceCard!)
    await expect(pages.u2.getByRole('button', { name: 'Leave session' })).toHaveCount(0)

    await pages.mod.goto(`/teams/${teamId}`)
    await expect(pages.mod.getByText(ITEMS.done)).toBeVisible({ timeout: 15000 })
    const doneCard = (await cardOf(ITEMS.done))?.content
    expect(doneCard).toBeTruthy()
    await expect(pages.mod.getByTitle(doneCard!, { exact: true }).first()).toContainText(`From: “${doneCard}”`)
    await expect(pages.mod.getByText(ITEMS.carry)).toHaveCount(1)
    // Dropped actions are closed: not listed, and not counted as open or done.
    await expect(pages.mod.getByText(ITEMS.drop)).toHaveCount(0)
    await expect(pages.mod.getByText('1 done', { exact: true })).toHaveCount(1)
    await expect(pages.mod.getByText('1 open', { exact: true })).toHaveCount(1)

    // Retro A: 1 of 1 done, as its carried and dropped items do not count. Retro B: 0 of 1.
    await pages.mod.goto(`/teams/${teamId}/health`)
    const completion = pages.mod.locator('[data-slot="card"]', { hasText: 'Avg Action Completion' })
    await expect(completion.getByText('50%', { exact: true })).toBeVisible({ timeout: 15000 })
  })

  test('the moderator role can only be claimed once the moderator is gone', async () => {
    test.setTimeout(300_000)
    await createRetro(pages.mod, `E2E Smoke Retro C ${RUN}`)
    const retroC = retroIdOf(pages.mod)
    await openRetro(pages.u2, retroC)
    await openRetro(pages.u3, retroC)
    await expect(sidebar(pages.mod).getByText('Online', { exact: true })).toHaveCount(3, { timeout: 15000 })
    const moderatorOf = async () => {
      const { data } = await clients.mod.from('retros').select('moderator_id, created_by').eq('id', retroC).single()
      return data!.moderator_id ?? data!.created_by
    }

    // A new retro has no moderator_id yet, which must not let anyone take over.
    const claim = await clients.u2.rpc('claim_moderator', { p_retro_id: retroC })
    expect(claim.error?.message).toBe('A moderator is already active')
    // Nor may the role be written directly.
    const forged = await clients.u2.from('retros').update({ moderator_id: userIds.u2 }).eq('id', retroC).select()
    expect(forged.error?.code).toBe('42501')
    expect(await moderatorOf()).toBe(userIds.mod)

    // Closing the page hands over within seconds, without waiting for the heartbeat to expire.
    await pages.mod.goto('/dashboard')
    await expect.poll(moderatorOf, { timeout: 30000 }).toBe(userIds.u2)
    await expect(pages.u2.getByRole('button', { name: 'Start Retro' })).toBeVisible({ timeout: 10000 })

    // A moderator who took the role over hands it on the same way.
    await pages.u2.goto('/dashboard')
    await expect.poll(moderatorOf, { timeout: 30000 }).toBe(userIds.u3)

    // A crash sends no close signal: the claim is refused until the heartbeat expires, then retried.
    await openRetro(pages.mod, retroC)
    await expect(sidebar(pages.u3).getByText('Online', { exact: true })).toHaveCount(2, { timeout: 15000 })
    const cdp = await pages.u3.context().newCDPSession(pages.u3)
    const crashed = pages.u3.waitForEvent('crash')
    // A crashed page never answers, so this call must not be awaited.
    void cdp.send('Page.crash').catch(() => {})
    await crashed
    const crashedAt = Date.now()
    await sleep(30000)
    expect(await moderatorOf()).toBe(userIds.u3)
    await expect.poll(moderatorOf, { timeout: 150000, intervals: [5000] }).toBe(userIds.mod)
    console.warn(`[smoke] handover after crash took ${Math.round((Date.now() - crashedAt) / 1000)}s`)
    await expect(pages.mod.getByRole('button', { name: 'Start Retro' })).toBeVisible({ timeout: 10000 })
  })

  test('no uncaught page errors during the session', async () => {
    expect(pageErrors).toEqual([])
  })
})
