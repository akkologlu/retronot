// @vitest-environment node
/**
 * Action item review: decisions, their persistence, and the lists and
 * statistics that read them (RN-009, RN-010).
 *
 * PR 6. 37 of these 50 tests failed on main at 742275a.
 * The server actions and the team pages are the real ones; only the Supabase
 * client is replaced, by a test database (helpers/review-db.ts).
 * Tests assert end states, not queries, so they hold for any implementation.
 * Titles starting with "guard:" describe behaviour that already worked.
 * All data is synthetic.
 */
import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { advancePhase, goToPreviousPhase, resolvePreviousActionItem } from '@/app/actions/retro'
import { toggleActionItem } from '@/app/actions/team'
import TeamDetailPage from '@/app/(dashboard)/teams/[id]/page'
import TeamHealthPage from '@/app/(dashboard)/teams/[id]/health/page'
import type { RetroHealthPoint } from '@/components/dashboard/team-health-charts'
import { parseRetroConfig } from '@/lib/schemas'
import { createReviewDb } from '@/test/helpers/review-db'
import type { ReviewDb } from '@/test/helpers/review-db-core'

const h = vi.hoisted(() => ({ db: null as unknown, health: [] as unknown[] }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as ReviewDb).client() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({
  redirect: (to: string) => { throw new Error(`redirect ${to}`) },
  notFound: () => { throw new Error('notFound') },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({}) }))
vi.mock('@/lib/ratelimit', () => ({ inviteRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('@/components/dashboard/team-health-charts', () => ({
  default: ({ data }: { data: unknown[] }) => { h.health = data; return null },
}))

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const MODERATOR = id(1)
const MEMBER = id(2)
const TEAM = id(10)
const PREVIOUS = id(20)
const CURRENT = id(21)
const NEXT = id(22)
const CARD = id(30)
const [PLANNING, STANDUP, ONBOARDING, UNRELATED] = [id(41), id(42), id(43), id(44)]
type Decision = 'done' | 'carried' | 'dropped'

let db: ReviewDb
beforeAll(async () => {
  db = await createReviewDb()
  h.db = db
})

const SETTINGS = { allowGuests: false, voteLimit: 3, customColumns: ['Başla', 'Dur'] }
const retro = (retroId: string, name: string, phase: string, created_at: string) => ({
  id: retroId, team_id: TEAM, name, template_type: 'custom', phase, created_by: MODERATOR, moderator_id: MODERATOR,
  config: SETTINGS, created_at,
})
const action = (actionId: string, content: string, minute: number, more = {}) => ({
  id: actionId, retro_id: PREVIOUS, content, created_by: MODERATOR, created_at: `2026-01-01T10:0${minute}:00+00:00`, ...more,
})

beforeEach(async () => {
  await db.clear()
  db.user = MODERATOR
  await db.seed('users', [
    { id: MODERATOR, email: 'mod@example.test', full_name: 'Moderator', avatar_url: null },
    { id: MEMBER, email: 'member@example.test', full_name: 'Member', avatar_url: null },
  ])
  await db.seed('teams', [{ id: TEAM, name: 'Team', owner_id: MODERATOR }])
  await db.seed('team_members', [
    { team_id: TEAM, user_id: MODERATOR, role: 'owner' },
    { team_id: TEAM, user_id: MEMBER, role: 'member' },
  ])
  await db.seed('retros', [
    retro(PREVIOUS, 'Sprint 1', 'summary', '2026-01-01T10:00:00+00:00'),
    retro(CURRENT, 'Sprint 2', 'lobby', '2026-01-15T10:00:00+00:00'),
  ])
  await db.seed('retro_participants', [MODERATOR, MEMBER].map((user_id, i) => ({ id: id(50 + i), retro_id: CURRENT, user_id })))
  await db.seed('retro_cards', [{ id: CARD, retro_id: PREVIOUS, author_id: MEMBER, content: 'Meetings run long', column_name: 'stop' }])
  await db.seed('action_items', [
    action(PLANNING, 'Shorten planning', 1, { card_id: CARD, assigned_to_user_id: MEMBER, due_date: '2026-01-10' }),
    action(STANDUP, 'Move the standup', 2),
    action(ONBOARDING, 'Write onboarding notes', 3),
  ])
})

/** Moves the retro from the lobby to its review, like the moderator does. */
const startReview = async (retroId = CURRENT) =>
  expect(await advancePhase(retroId, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
const decide = (item: string, decision: Decision, retroId = CURRENT) => resolvePreviousActionItem(retroId, item, decision)

const retroRow = async (retroId = CURRENT) => (await db.rows('retros')).find((r) => r.id === retroId)!
const statuses = async (retroId = CURRENT) =>
  Object.fromEntries(
    (parseRetroConfig((await retroRow(retroId)).config).previousActionReview?.items ?? []).map((i) => [i.id, i.status]),
  )
const actionRow = async (actionId: string) => (await db.rows('action_items')).find((a) => a.id === actionId)
const successors = async (actionId: string) =>
  (await db.rows('action_items')).filter((a) => a.carried_over_from === actionId)
/** What the database says about one action: exactly one of these can be right. */
const outcome = async (actionId: string) => ({
  status: (await statuses())[actionId],
  completed: (await actionRow(actionId))?.completed,
  successors: (await successors(actionId)).length,
})
const EXPECTED = {
  pending: { status: 'pending', completed: false, successors: 0 },
  done: { status: 'done', completed: true, successors: 0 },
  carried: { status: 'carried', completed: false, successors: 1 },
  dropped: { status: 'dropped', completed: false, successors: 0 },
}
/** Both requests read the retro before either of them writes. */
const together = <T,>(...requests: (() => Promise<T>)[]) => {
  db.gate({ table: 'retros', op: 'select' }, requests.length)
  return Promise.all(requests.map((send) => send()))
}

const teamPage = async () =>
  renderToStaticMarkup((await TeamDetailPage({ params: Promise.resolve({ id: TEAM }) })) as ReactElement)
/** The "x of y completed across all retros" line, or null without any action. */
const teamTotals = (html: string) => html.replace(/<!-- -->/g, '').match(/(\d+) of (\d+) completed/)?.slice(1).map(Number) ?? null
const occurrences = (html: string, text: string) => html.split(text).length - 1
const healthOf = async (name: string) => {
  h.health = []
  renderToStaticMarkup((await TeamHealthPage({ params: Promise.resolve({ id: TEAM }) })) as ReactElement)
  const point = (h.health as RetroHealthPoint[]).find((p) => p.name === name)!
  return { total: point.actionsTotal, done: point.actionsDone, rate: point.completionRate }
}

describe('decisions', () => {
  it.each(['done', 'carried', 'dropped'] as const)('guard: a single "%s" decision is stored consistently', async (decision) => {
    await startReview()
    expect(await decide(PLANNING, decision)).toMatchObject({ success: true })
    expect(await outcome(PLANNING)).toEqual(EXPECTED[decision])
    expect(await outcome(STANDUP)).toEqual(EXPECTED.pending)
    expect((await retroRow()).config).toMatchObject(SETTINGS)
  })

  it('guard: carrying keeps the content, the assignee and the link to the original', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    expect((await successors(PLANNING))[0]).toMatchObject({
      retro_id: CURRENT, content: 'Shorten planning', assigned_to_user_id: MEMBER, completed: false, carried_over_from: PLANNING,
    })
  })

  it('carrying keeps the due date', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    expect((await successors(PLANNING))[0]).toMatchObject({ due_date: '2026-01-10' })
  })
})

describe('1. concurrent carry requests for the same action', () => {
  it('create exactly one successor', async () => {
    await startReview()
    await together(() => decide(PLANNING, 'carried'), () => decide(PLANNING, 'carried'))
    expect(await outcome(PLANNING)).toEqual(EXPECTED.carried)
  })
})

describe('2. concurrent decisions for different actions', () => {
  it('are both kept', async () => {
    await startReview()
    await together(() => decide(PLANNING, 'done'), () => decide(STANDUP, 'dropped'))
    expect(await statuses()).toEqual({ [PLANNING]: 'done', [STANDUP]: 'dropped', [ONBOARDING]: 'pending' })
  })

  it('do not lead to a duplicate when the moderator decides whatever still looks pending', async () => {
    await startReview()
    await together(() => decide(PLANNING, 'carried'), () => decide(STANDUP, 'carried'))
    for (const [item, status] of Object.entries(await statuses())) if (status === 'pending') await decide(item, 'carried')
    expect([(await successors(PLANNING)).length, (await successors(STANDUP)).length]).toEqual([1, 1])
  })
})

describe('3. conflicting decisions for the same action', () => {
  it.each([['done', 'carried'], ['carried', 'done'], ['done', 'dropped'], ['carried', 'dropped']] as const)(
    'leave one consistent outcome when "%s" is saved while "%s" is on its way',
    async (first, second) => {
      await startReview()
      db.before({ op: 'write' }, async () => void (await decide(PLANNING, first)))
      await decide(PLANNING, second)
      expect([EXPECTED[first], EXPECTED[second]]).toContainEqual(await outcome(PLANNING))
    },
  )

  it('guard: a later, different decision does not change the first one', async () => {
    await startReview()
    await decide(PLANNING, 'done')
    await decide(PLANNING, 'carried')
    await decide(PLANNING, 'dropped')
    expect(await outcome(PLANNING)).toEqual(EXPECTED.done)
  })

  it('an action completed on the team page after the review began is not carried', async () => {
    await startReview()
    db.user = MEMBER // the moderator decides it in the review instead
    expect(await toggleActionItem(PLANNING, true)).toEqual({ success: true })
    db.user = MODERATOR
    await decide(PLANNING, 'carried')
    expect(await successors(PLANNING)).toHaveLength(0)
  })
})

describe('4. a failure between the action change and the review update', () => {
  it.each(['done', 'carried'] as const)('leaves nothing half done for "%s"', async (decision) => {
    await startReview()
    db.failNext({ table: 'retros', op: 'update' }, 'connection lost')
    await decide(PLANNING, decision)
    expect([EXPECTED.pending, EXPECTED[decision]]).toContainEqual(await outcome(PLANNING))
  })

  it('and a retry creates one successor', async () => {
    await startReview()
    db.failNext({ table: 'retros', op: 'update' }, 'connection lost')
    await decide(PLANNING, 'carried')
    await decide(PLANNING, 'carried')
    expect(await outcome(PLANNING)).toEqual(EXPECTED.carried)
  })
})

describe('5. the same decision submitted again after its answer was lost', () => {
  it.each(['done', 'carried', 'dropped'] as const)('"%s" succeeds again and changes nothing', async (decision) => {
    await startReview()
    await decide(PLANNING, decision) // saved, but the browser never saw the answer
    const before = await db.rows('action_items')
    expect(await decide(PLANNING, decision)).toMatchObject({ success: true })
    expect(await outcome(PLANNING)).toEqual(EXPECTED[decision])
    expect(await db.rows('action_items')).toEqual(before)
  })
})

describe('6. the retro changes while a decision is being saved', () => {
  it.each(['done', 'carried', 'dropped'] as const)('"%s" is refused once the retro left the review', async (decision) => {
    await startReview()
    db.before({ op: 'write' }, () => db.patch('retros', CURRENT, { phase: 'write' }))
    expect(await decide(PLANNING, decision)).toMatchObject({ error: expect.any(String) })
    expect(await outcome(PLANNING)).toEqual(EXPECTED.pending)
  })

  it.each(['done', 'dropped'] as const)('"%s" by a moderator who was just replaced is refused', async (decision) => {
    await startReview()
    db.before({ op: 'write' }, () => db.patch('retros', CURRENT, { moderator_id: MEMBER }))
    expect(await decide(PLANNING, decision)).toMatchObject({ error: expect.any(String) })
    expect(await outcome(PLANNING)).toEqual(EXPECTED.pending)
  })

  it('a slow decision does not undo the ones made before the retro moved on', async () => {
    await startReview()
    await decide(STANDUP, 'done')
    db.before({ op: 'write' }, async () => {
      await decide(PLANNING, 'done')
      await decide(ONBOARDING, 'done')
      expect(await advancePhase(CURRENT, 'review')).toMatchObject({ success: true })
    })
    await decide(PLANNING, 'dropped')
    expect(await statuses()).toEqual({ [PLANNING]: 'done', [STANDUP]: 'done', [ONBOARDING]: 'done' })
  })

  it('guard: only the moderator decides, and only during the review', async () => {
    expect(await decide(PLANNING, 'done')).toMatchObject({ error: expect.any(String) })
    await startReview()
    db.user = MEMBER
    expect(await decide(PLANNING, 'done')).toMatchObject({ error: expect.any(String) })
    expect(await outcome(PLANNING)).toEqual(EXPECTED.pending)
  })
})

describe('7. team lists and statistics', () => {
  it('a dropped action leaves the team list and its totals, and its row is kept', async () => {
    await startReview()
    await decide(PLANNING, 'dropped')
    await decide(STANDUP, 'done')
    const html = await teamPage()
    expect(occurrences(html, 'Shorten planning')).toBe(0)
    expect(teamTotals(html)).toEqual([1, 2])
    expect(await actionRow(PLANNING)).toMatchObject({ content: 'Shorten planning', completed: false })
  })

  it('guard: a carried action is listed and counted once, as its successor', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    const html = await teamPage()
    expect(occurrences(html, 'Shorten planning')).toBe(1)
    expect(teamTotals(html)).toEqual([0, 3])
  })

  it('a carried original stays closed after its successor is deleted', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    await db.remove('action_items', (await successors(PLANNING))[0].id as string)
    expect(occurrences(await teamPage(), 'Shorten planning')).toBe(0)
  })

  it('a carried original stays closed after the retro it was carried to is archived', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    await db.patch('retros', CURRENT, { archived_at: '2026-02-01T00:00:00+00:00' })
    expect(occurrences(await teamPage(), 'Shorten planning')).toBe(0)
  })

  it('a dropped action cannot be ticked off from a team page opened earlier', async () => {
    await startReview()
    await decide(PLANNING, 'dropped')
    await toggleActionItem(PLANNING, true)
    expect(await actionRow(PLANNING)).toMatchObject({ completed: false })
  })

  it('a reviewed "done" action cannot be reopened, and is shown as closed', async () => {
    await startReview()
    await decide(PLANNING, 'done')
    expect(await toggleActionItem(PLANNING, false)).toMatchObject({ error: expect.stringContaining('closed') })
    expect(await actionRow(PLANNING)).toMatchObject({ completed: true })
    expect(await teamPage()).toMatch(/disabled=""[^>]*title="Closed in a retro review"/)
  })

  it('guard: an action not closed by a review can be completed and reopened', async () => {
    expect(await toggleActionItem(PLANNING, true)).toEqual({ success: true })
    expect(await toggleActionItem(PLANNING, false)).toEqual({ success: true })
    expect(await actionRow(PLANNING)).toMatchObject({ completed: false })
  })

  it('shows N/A when no action counts', async () => {
    await startReview()
    for (const item of [PLANNING, STANDUP, ONBOARDING]) await decide(item, 'dropped')
    const html = await teamPage()
    expect(html).toContain('N/A')
    expect(teamTotals(html)).toBeNull()
    expect(await healthOf('R1')).toEqual({ total: 0, done: 0, rate: null })
  })

  it('guard: health counts completed and open actions', async () => {
    await db.patch('action_items', STANDUP, { completed: true })
    expect(await healthOf('R1')).toEqual({ total: 3, done: 1, rate: 33 })
  })

  it('health leaves dropped actions out of the completion rate', async () => {
    await startReview()
    await decide(PLANNING, 'dropped')
    await decide(STANDUP, 'done')
    await decide(ONBOARDING, 'done')
    expect(await healthOf('R1')).toEqual({ total: 2, done: 2, rate: 100 })
  })

  it('health counts a carried action once, in the retro it was carried to', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    await decide(STANDUP, 'done')
    await decide(ONBOARDING, 'done')
    await db.patch('retros', CURRENT, { phase: 'summary' })
    expect(await healthOf('R1')).toEqual({ total: 2, done: 2, rate: 100 })
    expect(await healthOf('R2')).toEqual({ total: 1, done: 0, rate: 0 })
  })
})

describe('8. going back and reviewing again', () => {
  it('guard: going back to the review keeps the decisions and creates nothing', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    await decide(STANDUP, 'dropped')
    await decide(ONBOARDING, 'done')
    expect(await advancePhase(CURRENT, 'review')).toMatchObject({ nextPhase: 'write' })
    expect(await goToPreviousPhase(CURRENT, 'write')).toMatchObject({ previousPhase: 'review' })
    await decide(PLANNING, 'carried')
    expect(await statuses()).toEqual({ [PLANNING]: 'carried', [STANDUP]: 'dropped', [ONBOARDING]: 'done' })
    expect(await successors(PLANNING)).toHaveLength(1)
    expect(await advancePhase(CURRENT, 'review')).toMatchObject({ nextPhase: 'write' })
  })

  it('a retro started before the reviewing one ends is not offered decided actions', async () => {
    await startReview()
    await decide(PLANNING, 'carried')
    await decide(STANDUP, 'dropped')
    await db.seed('retros', [retro(NEXT, 'Sprint 3', 'lobby', '2026-01-29T10:00:00+00:00')])
    await startReview(NEXT)
    expect(await statuses(NEXT)).toEqual({ [ONBOARDING]: 'pending' })
  })

  it('two retros that disagree: the first decision stands, and the second review shows it', async () => {
    await db.seed('retros', [retro(NEXT, 'Sprint 3', 'lobby', '2026-01-29T10:00:00+00:00')])
    await startReview()
    await startReview(NEXT)
    await decide(PLANNING, 'dropped')
    expect(await decide(PLANNING, 'carried', NEXT)).toMatchObject({ error: 'This action item was already marked as dropped' })
    expect(await successors(PLANNING)).toHaveLength(0)
    expect((await statuses(NEXT))[PLANNING]).toBe('dropped')
  })

  it('a successor can be carried on, with its assignee and due date', async () => {
    await startReview()
    for (const item of [PLANNING, STANDUP, ONBOARDING]) await decide(item, item === PLANNING ? 'carried' : 'done')
    await db.patch('retros', CURRENT, { phase: 'summary' })
    await db.seed('retros', [retro(NEXT, 'Sprint 3', 'lobby', '2026-01-29T10:00:00+00:00')])
    await startReview(NEXT)
    const [successor] = await successors(PLANNING)
    expect(await decide(successor.id as string, 'carried', NEXT)).toMatchObject({ success: true })
    expect((await successors(successor.id as string))[0]).toMatchObject({
      retro_id: NEXT, assigned_to_user_id: MEMBER, due_date: '2026-01-10',
    })
    expect(occurrences(await teamPage(), 'Shorten planning')).toBe(1)
  })

  it('two retros reviewing the same action carry it once, and both can go on', async () => {
    await db.seed('retros', [retro(NEXT, 'Sprint 3', 'lobby', '2026-01-29T10:00:00+00:00')])
    await startReview()
    await startReview(NEXT)
    await decide(PLANNING, 'carried')
    await decide(PLANNING, 'carried', NEXT)
    expect(await successors(PLANNING)).toHaveLength(1)
    expect((await statuses(NEXT))[PLANNING]).toBe('carried')
  })
})

describe('9. invalid requests', () => {
  it('an unknown decision is refused and leaves the retro settings intact', async () => {
    await startReview()
    expect(await decide(PLANNING, 'postponed' as Decision)).toMatchObject({ error: expect.any(String) })
    expect(await outcome(PLANNING)).toEqual(EXPECTED.pending)
    expect(parseRetroConfig((await retroRow()).config)).toMatchObject(SETTINGS)
  })

  it.each(['done', 'carried', 'dropped'] as const)('guard: "%s" for an action outside this review is refused', async (decision) => {
    await db.seed('retros', [retro(NEXT, 'Other', 'summary', '2025-12-01T10:00:00+00:00')])
    await db.seed('action_items', [action(UNRELATED, 'Unrelated', 4, { retro_id: NEXT })])
    await startReview()
    expect(await decide(UNRELATED, decision)).toMatchObject({ error: expect.any(String) })
    expect(await actionRow(UNRELATED)).toMatchObject({ completed: false })
    expect(await successors(UNRELATED)).toHaveLength(0)
  })

  it('an action deleted after the review began can only be dropped', async () => {
    await startReview()
    await db.remove('action_items', PLANNING)
    expect(await decide(PLANNING, 'done')).toMatchObject({ error: expect.stringContaining('no longer exists') })
    expect(await decide(PLANNING, 'carried')).toMatchObject({ error: expect.stringContaining('no longer exists') })
    expect(await decide(PLANNING, 'dropped')).toMatchObject({ success: true })
    expect((await statuses())[PLANNING]).toBe('dropped')
  })

  it('without migration 059 nothing is written', async () => {
    await startReview()
    const client = db.client() as { rpc: unknown }
    client.rpc = async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } })
    const spy = vi.spyOn(db, 'client').mockReturnValue(client)
    expect(await decide(PLANNING, 'carried')).toEqual({ error: 'Action item review is not available right now' })
    spy.mockRestore()
    expect(await outcome(PLANNING)).toEqual(EXPECTED.pending)
  })

  it('guard: malformed ids are refused', async () => {
    expect(await decide('not-a-uuid', 'done')).toEqual({ error: 'Invalid ID' })
    expect(await decide(PLANNING, 'done', 'not-a-uuid')).toEqual({ error: 'Invalid ID' })
  })
})
