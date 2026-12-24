/** Review round 1: decisions known only from JSON, card deletion, how a review starts, stale timer writes. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { adjustPhaseTimer, advancePhase } from '@/app/actions/retro'
import {
  A, actionOf, api, B, C, CUR, everything, FOREIGN, MEMBER, MOD, NEXT, OPEN, pending, PREV, reset, resolver, retro, review,
  type Review, settings, statusOf, successorsOf, TEAM, OTHER_TEAM, OUTSIDER, UNFINISHED, X,
} from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

let db: PgReviewDb
let before061: PgReviewDb
const resolve = resolver(() => db)
beforeAll(async () => {
  h.db = db = await createReviewDb('review_062')
  before061 = await createReviewDb('review_060')
})
beforeEach(async () => { await reset(db); await reset(before061) })
afterAll(async () => { await db.pool.end(); await before061.pool.end() })

const id = (n: number) => `00000000-0000-4000-8000-000000000${n}`
const DECISIONS = ['done', 'carried', 'dropped'] as const
const setConfig = (retroId: string, config: object, on = db) => on.patch('retros', retroId, { config })
const successor = (of: string, retroId: string, on = db) => on.seed('action_items', [{ retro_id: retroId, content: of, carried_over_from: of }])

describe('CR-06: a decision known only from the review JSON resolves nothing', () => {
  /** Refused as "needs a person", whatever is asked, and nothing changes. */
  const refusesEverything = async (on = db) => {
    const before = await everything(on)
    for (const decision of DECISIONS) {
      const { data, error } = await resolver(() => on)(A, decision)
      expect(data).toBeNull()
      expect(error!.message).toMatch(/by hand/)
    }
    expect(await everything(on)).toEqual(before)
  }

  it.each(DECISIONS)('the review says "%s", the action is open and has no successor', async (recorded) => {
    await setConfig(CUR, review({ [A]: recorded, [B]: 'pending' }))
    await refusesEverything()
  })
  it.each(['done', 'dropped'])('the review says "%s", but there is a successor', async (recorded) => {
    await setConfig(CUR, review({ [A]: recorded }))
    await successor(A, CUR)
    await refusesEverything()
  })
  it.each(['carried', 'dropped'])('the review says "%s", but the action is completed', async (recorded) => {
    await setConfig(CUR, review({ [A]: recorded }))
    await db.patch('action_items', A, { completed: true })
    await refusesEverything()
  })
  it.each(DECISIONS)('still pending here, but another review says "%s" without a trace in the action', async (recorded) => {
    await setConfig(NEXT, review({ [A]: recorded }))
    await refusesEverything()
  })
  it('two reviews disagree', async () => {
    await setConfig(CUR, review({ [A]: 'done' }))
    await setConfig(NEXT, review({ [A]: 'dropped' }))
    await db.patch('action_items', A, { completed: true })
    await refusesEverything()
  })
  it('completed and carried', async () => {
    await db.patch('action_items', A, { completed: true })
    await successor(A, CUR)
    await refusesEverything()
  })
  it('a successor no review accounts for', async () => {
    await successor(A, CUR)
    await refusesEverything()
  })
  it('carried twice (before 061)', async () => {
    await setConfig(CUR, review({ [A]: 'carried' }), before061)
    await setConfig(NEXT, review({ [A]: 'carried' }), before061)
    await successor(A, CUR, before061)
    await successor(A, NEXT, before061)
    await refusesEverything(before061)
  })
  it('a successor without a retro', async () => {
    await setConfig(CUR, review({ [A]: 'carried' }))
    await db.seed('action_items', [{ retro_id: null, content: A, carried_over_from: A }])
    await refusesEverything()
  })
  it.each([
    ['the same item twice', (i: object[]) => [...i, { ...i[0], status: 'dropped' }]],
    ['an unknown status', (i: object[]) => [{ ...i[0], status: 'postponed' }]],
    ['a missing field', () => [{ id: A, content: A, status: 'pending' }]],
  ])('a malformed review: %s', async (_what, change) => {
    const config = pending()
    config.previousActionReview.items = change(config.previousActionReview.items) as never
    await setConfig(CUR, config)
    await refusesEverything()
  })
  it('a successor and the review of its own retro agree: repeating "carried" is safe', async () => {
    await setConfig(CUR, review({ [A]: 'carried' }))
    await successor(A, CUR)
    for (let i = 0; i < 2; i++)
      expect((await resolve(A, 'carried')).data).toMatchObject({ status: 'carried', applied: false, conflict: false })
    expect(await actionOf(db, A)).toMatchObject({ resolution: 'carried' })
    expect(await successorsOf(db, A)).toHaveLength(1)
  })
  it.each(DECISIONS)('a persisted "%s" is the authority, whatever the JSON says', async (persisted) => {
    await resolve(A, persisted)
    for (const lie of ['pending', ...DECISIONS]) {
      await setConfig(CUR, review({ [A]: lie }))
      const action = await actionOf(db, A)
      expect((await resolve(A, persisted)).data).toMatchObject({ status: persisted, applied: false, conflict: false })
      expect(await actionOf(db, A)).toEqual(action)
      expect(await statusOf(db, A)).toBe(persisted)
    }
  })
})

describe('CR-08: deleting a card', () => {
  const CARD = id(300)
  const withCard = async (...actions: string[]) => {
    const [{ id: participant }] = await db.sql(`SELECT id FROM retro_participants WHERE retro_id = '${CUR}' AND user_id = '${MEMBER}'`)
    await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, participant_id: participant, author_id: MEMBER, column_name: 'c', content: 'card' }])
    for (const action of actions) await db.patch('action_items', action, { card_id: CARD })
  }
  const deleteCard = async () => {
    const { data, error } = await api(db, MEMBER).from('retro_cards').delete().eq('id', CARD).select('id')
    expect(error).toBeNull()
    expect(data).toHaveLength(1)
  }
  const unlinked = (row: object | undefined) => ({ ...row, card_id: null })

  it.each(['open', 'completed', ...DECISIONS])('keeps an action that is %s, without its card', async (state) => {
    if (state === 'completed') await db.patch('action_items', A, { completed: true })
    else if (state !== 'open') await resolve(A, state)
    await withCard(A)
    const [action, next] = [await actionOf(db, A), await successorsOf(db, A)]
    await deleteCard()
    expect(await actionOf(db, A)).toEqual(unlinked(action))
    expect(await successorsOf(db, A)).toEqual(next)
  })
  it('keeps every generation of an action carried again and again', async () => {
    await resolve(A, 'carried')
    const [second] = await successorsOf(db, A)
    await db.patch('retros', CUR, { phase: 'summary' })
    await setConfig(NEXT, review({ [second.id as string]: 'pending' }))
    expect((await resolve(second.id as string, 'carried', NEXT, MEMBER)).error).toBeNull()
    await withCard(A, second.id as string)
    const before = await db.rows('action_items')
    await db.remove('retro_cards', CARD) // by hand: the retro is finished (075)
    expect(await db.rows('action_items')).toEqual(before.map((a) => ([A, second.id].includes(a.id as string) ? unlinked(a) : a)))
  })
  it('keeps the actions and their cards when the author of the cards leaves the team', async () => {
    await resolve(A, 'dropped')
    await withCard(A, B)
    expect((await api(db, MEMBER).from('team_members').delete().eq('user_id', MEMBER)).error).toBeNull()
    // Since 074; before, the cards went with the entry of their author.
    const cards = await db.rows('retro_cards')
    expect(cards).toHaveLength(1)
    expect(await actionOf(db, A)).toMatchObject({ resolution: 'dropped', card_id: cards[0].id })
    expect(await actionOf(db, B)).toMatchObject({ resolution: null, card_id: cards[0].id })
  })
  it('at the same time as a decision, both take effect', async () => {
    for (let i = 0; i < 15; i++) {
      await reset(db)
      await withCard(A, B)
      const [first, second] = await Promise.all([resolve(A, 'carried'), resolve(B, 'dropped'), deleteCard()])
      expect([first.error, second.error]).toEqual([null, null])
      expect(await actionOf(db, A)).toMatchObject({ resolution: 'carried', card_id: null })
      expect(await actionOf(db, B)).toMatchObject({ resolution: 'dropped', card_id: null })
    }
  })
  it('still removes its votes', async () => {
    await withCard()
    const [{ id: participant }] = await db.sql(`SELECT id FROM retro_participants WHERE retro_id = '${CUR}' LIMIT 1`)
    await db.sql(`INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${CARD}', '${participant}')`)
    await deleteCard()
    expect(await db.rows('retro_votes')).toEqual([])
  })
})

describe('CR-09: how a review starts', () => {
  const start = (config: object | null, user = MOD) =>
    api(db, user).from('retros').update({ phase: 'review', config: config as object }).eq('id', OPEN).select('id')
  const refused = async (request: PromiseLike<{ error: { message: string } | null }>) => {
    const before = await everything(db)
    expect((await request).error?.message).toMatch(/review can only be changed|starts in the lobby|cannot (go back|return)|creation/)
    expect(await everything(db)).toEqual(before)
  }
  const one = (more: object, drop?: string) => {
    const item: Record<string, unknown> = { ...review({ [A]: 'pending' }).previousActionReview.items[0], ...more }
    if (drop) delete item[drop]
    return { ...settings, previousActionReview: { retroName: 'Previous', items: [item] } }
  }

  it('guard: with open actions of the previous retro', async () => {
    expect(await start(pending())).toMatchObject({ error: null, data: [{ id: OPEN }] })
  })
  it.each(['id', 'content', 'assignedToName', 'cardContent', 'status'])('not with an item without "%s"', (key) => refused(start(one({}, key))))
  it.each(['id', 'content', 'status'])('not with an item whose "%s" is null', (key) => refused(start(one({ [key]: null }))))
  it.each([
    ['no review', settings],
    ['no config', null],
    ['a JSON null', { ...settings, previousActionReview: null }],
    ['no items', { ...settings, previousActionReview: { retroName: 'Previous' } }],
    ['an empty list', { ...settings, previousActionReview: { retroName: 'Previous', items: [] } }],
    ['items that are not a list', { ...settings, previousActionReview: { retroName: 'Previous', items: { 0: {} } } }],
    ['items that are not objects', { ...settings, previousActionReview: { retroName: 'Previous', items: [A] } }],
    ['no retro name', { ...settings, previousActionReview: { items: pending().previousActionReview.items } }],
    ['another retro name', { ...settings, previousActionReview: { ...pending().previousActionReview, retroName: 'Other' } }],
    ['the same item twice', { ...settings, previousActionReview: { retroName: 'Previous', items: [0, 0].map((i) => pending().previousActionReview.items[i]) } }],
    ['another text', one({ content: 'Something else' })],
    ['an extra decided item', review({ [A]: 'pending', [B]: 'done' })],
  ])('not with %s', (_what, config) => refused(start(config)))
  it.each([['another team', X], ['an unfinished retro', UNFINISHED]])('not with an action of %s', async (_what, item) => {
    const content = (await actionOf(db, item))!.content
    await refused(start(one({ id: item, content })))
  })
  it('not with actions that are completed, resolved or need a person', async () => {
    await db.patch('action_items', A, { completed: true })
    await refused(start(review({ [A]: 'pending' })))
    await resolve(B, 'dropped')
    await refused(start(review({ [B]: 'pending' })))
    await setConfig(NEXT, review({ [C]: 'dropped' }))
    await refused(start(review({ [C]: 'pending' })))
  })
  it('not with an archived retro, or an older one than the last', async () => {
    await db.patch('retros', PREV, { archived_at: '2026-01-01' })
    await refused(start(pending()))
    await db.patch('retros', PREV, { archived_at: null })
    await db.seed('retros', [{ ...retro(id(301), TEAM, 'summary', MOD), created_at: '2099-01-01' }])
    await refused(start(pending()))
  })
  it.each([
    ['in its review', { phase: 'review', config: pending() }],
    ['already finished', { phase: 'summary' }],
    ['without a phase', { phase: null }],
    ['with a review in its config', { phase: 'lobby', config: pending() }],
    ['with an empty review in its config', { phase: 'lobby', config: { previousActionReview: null } }],
  ])('a retro cannot be created %s', async (_what, more) => {
    await refused(api(db).from('retros').insert({ ...retro(id(302), TEAM, 'lobby', MOD), ...more }))
  })
  it('guard: a retro is created in the lobby', async () => {
    expect((await api(db).from('retros').insert(retro(id(302), TEAM, 'lobby', MOD))).error).toBeNull()
  })
  it('only the lobby starts one, and nothing returns to the lobby', async () => {
    const to = (phase: string) => api(db).from('retros').update({ phase }).eq('id', CUR)
    await setConfig(CUR, settings)
    for (const from of ['write', 'group', 'discuss']) {
      await db.patch('retros', CUR, { phase: from })
      await refused(to('review'))
      await refused(to('lobby'))
    }
  })
  it('a review that cannot be read cannot be left', async () => {
    await setConfig(CUR, { ...settings, previousActionReview: { retroName: 'Previous', items: 'gone' } })
    expect((await api(db).from('retros').update({ phase: 'write' }).eq('id', CUR)).error?.message).toMatch(/Review all action items/)
  })
  it('the creation time, which decides the previous retro, cannot be changed', () =>
    refused(api(db, MEMBER).from('retros').update({ created_at: '2099-01-01' }).eq('id', NEXT)))
  it('the application leaves out actions that need a person, and starts with the others', async () => {
    await setConfig(NEXT, review({ [C]: 'dropped' }))
    db.user = MOD
    expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
    expect([await statusOf(db, A, OPEN), await statusOf(db, B, OPEN), await statusOf(db, C, OPEN)]).toEqual(['pending', 'pending', undefined])
  })
  it('guard: once started it stays valid: source archived, a newer finished retro, going back', async () => {
    expect((await start(pending())).error).toBeNull()
    await db.patch('retros', PREV, { archived_at: '2026-01-01' })
    await db.seed('retros', [{ ...retro(id(301), TEAM, 'summary', MOD), created_at: '2099-01-01' }])
    for (const item of [A, B, C]) expect((await resolve(item, 'carried', OPEN)).error).toBeNull()
    for (const phase of ['write', 'review', 'write'])
      expect((await api(db).from('retros').update({ phase }).eq('id', OPEN)).error).toBeNull()
    expect((await resolve(A, 'carried', FOREIGN)).error).not.toBeNull()
  })
})

describe('CR-11: a review starts with every open action, or not at all', () => {
  const lobbyTo = (phase: string, config: object = settings, user = MOD) =>
    api(db, user).from('retros').update({ phase, config }).eq('id', OPEN).select('id')
  const phase = async () => (await db.rows('retros')).find((r) => r.id === OPEN)!.phase
  const refused = async (request: PromiseLike<{ error: { message: string } | null }>, message = /review can only be changed/) => {
    const before = await everything(db)
    expect((await request).error?.message).toMatch(message)
    expect(await everything(db)).toEqual(before)
  }
  const listed = async () => ((await db.rows('retros')).find((r) => r.id === OPEN)!.config as Review).previousActionReview?.items.map((i) => i.id)
  beforeEach(() => { db.user = MOD })

  it('not with A only', () => refused(lobbyTo('review', review({ [A]: 'pending' }))))
  it('not with A and B only', () => refused(lobbyTo('review', review({ [A]: 'pending', [B]: 'pending' }))))
  it('guard: with A, B and C in any order', async () => {
    expect((await lobbyTo('review', review({ [C]: 'pending', [A]: 'pending', [B]: 'pending' }))).error).toBeNull()
  })
  it.each(['write', 'group', 'vote', 'discuss', 'summary'])('the lobby cannot be left for "%s" while there is something to review', (to) =>
    refused(lobbyTo(to), /action items to review/))
  it('guard: without open actions, a retro starts writing', async () => {
    for (const item of [A, B, C]) await resolve(item, 'dropped')
    expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'write' })
  })
  it('guard: so does the first retro of a team, and one without a team', async () => {
    await db.seed('retros', [retro(id(310), OTHER_TEAM, 'lobby', OUTSIDER)])
    await db.patch('retros', FOREIGN, { archived_at: '2026-01-01' })
    expect((await api(db, OUTSIDER).from('retros').update({ phase: 'write' }).eq('id', id(310)).select('id')).data).toHaveLength(1)
  })
  it('a moderator from outside the team cannot skip it either', async () => {
    await db.patch('retros', OPEN, { moderator_id: OUTSIDER })
    await db.seed('retro_participants', [{ retro_id: OPEN, user_id: OUTSIDER }])
    await db.sql(`DROP POLICY IF EXISTS test_moderator ON retros; CREATE POLICY test_moderator ON retros FOR UPDATE USING (moderator_id = auth.uid()); CREATE POLICY test_reader ON retros FOR SELECT USING (moderator_id = auth.uid())`)
    try {
      await refused(lobbyTo('write', settings, OUTSIDER), /action items to review/)
      db.user = OUTSIDER
      expect(await advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.any(String) })
      expect(await phase()).toBe('lobby')
    } finally { await db.sql('DROP POLICY test_moderator ON retros; DROP POLICY test_reader ON retros') }
  })
  it('the application never starts with a list the API has cut off', async () => {
    db.maxRows = 2
    const result = await advancePhase(OPEN, 'lobby')
    db.maxRows = Infinity
    expect(result).toMatchObject({ error: expect.any(String) })
    expect(await phase()).toBe('lobby')
  })
  it('more open actions than one answer can hold are all reviewed, quickly enough', async () => {
    await db.sql(`INSERT INTO action_items (retro_id, content) SELECT '${PREV}', 'n' || n FROM generate_series(1, 1200) n`)
    // Older reviews that the evidence has to look through.
    await db.sql(`INSERT INTO retros (team_id, name, template_type, phase, created_by, archived_at, config)
      SELECT '${TEAM}', 'old', 'x', 'summary', '${MOD}', now(), jsonb_build_object('previousActionReview', jsonb_build_object('retroName', 'x', 'items',
        (SELECT jsonb_agg(jsonb_build_object('id', gen_random_uuid(), 'content', 'x', 'assignedToName', null, 'cardContent', null, 'status', 'done')) FROM generate_series(1, 15))))
      FROM generate_series(1, 40)`)
    db.maxRows = 1000
    const started = Date.now()
    expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
    expect(Date.now() - started).toBeLessThan(5000)
    expect(await listed()).toHaveLength(1203)
  }, 30000)
  it.each([
    ['another one is added', () => db.seed('action_items', [{ id: id(320), retro_id: PREV, content: 'late' }])],
    ['one is reopened', () => db.patch('action_items', C, { completed: false })],
    ['one is completed', () => db.patch('action_items', B, { completed: true })],
    ['one is resolved elsewhere', () => resolve(B, 'dropped')],
    ['one gets another text', () => db.patch('action_items', B, { content: 'changed' })],
    ['a newer retro finishes', () => db.seed('retros', [{ ...retro(id(301), TEAM, 'summary', MOD), created_at: '2099-01-01' }])],
  ] as [string, () => Promise<unknown>][])('%s between reading and starting: refused, and trying again works', async (what, change) => {
    if (what === 'one is reopened') await db.patch('action_items', C, { completed: true })
    db.before({ op: 'update', table: 'retros' }, async () => void (await change()))
    expect(await advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.any(String) })
    expect(await phase()).toBe('lobby')
    expect(await advancePhase(OPEN, 'lobby')).toMatchObject({ success: true })
    const expected = { 'another one is added': 4, 'one is reopened': 3, 'one is completed': 2, 'one is resolved elsewhere': 2, 'one gets another text': 3 }[what]
    expect((await listed())?.length).toBe(expected)
  })
  it('guard: writing and reviewing again needs no new check', async () => {
    expect((await lobbyTo('review', pending())).error).toBeNull()
    for (const item of [A, B, C]) await resolve(item, 'done', OPEN)
    await db.seed('action_items', [{ id: id(320), retro_id: PREV, content: 'late' }])
    for (const to of ['write', 'review', 'write'])
      expect((await api(db).from('retros').update({ phase: to }).eq('id', OPEN)).error).toBeNull()
  })
})

describe('CR-14: someone who left the team moderates', () => {
  const ids = async (user: string) => (await api(db, user).rpc('reviewable_action_items', { p_retro_id: OPEN })).data
  const leaveLobby = (user: string, phase: string, config: object = settings) =>
    api(db, user).from('retros').update({ phase, config }).eq('id', OPEN).select('id')
  const phase = async () => (await db.rows('retros')).find((r) => r.id === OPEN)!.phase
  // Row level security may stop this request already; the guard must not depend on it.
  beforeAll(() => db.sql('CREATE POLICY test_moderator ON retros USING (COALESCE(moderator_id, created_by) = auth.uid())'))
  afterAll(() => db.sql('DROP POLICY test_moderator ON retros'))
  beforeEach(async () => {
    await db.patch('retros', OPEN, { moderator_id: MEMBER })
    await db.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
  })

  it('does not get the ids, nor does any other outsider', async () => {
    for (const user of [MEMBER, OUTSIDER, '']) expect((await ids(user)) ?? []).toEqual([])
  })
  it('gets them from no other function', async () => {
    for (const [name, args] of [['required_action_items', { p_retro_id: OPEN }], ['action_review_evidence', { p_action_id: A }]] as const)
      expect((await api(db, MEMBER).rpc(name, args)).error?.message).toMatch(/permission denied/)
  })
  it('cannot skip the review, nor start it, even with the right list', async () => {
    const before = await everything(db)
    for (const to of ['write', 'group', 'summary']) expect((await leaveLobby(MEMBER, to)).error?.message).toMatch(/action items to review/)
    expect((await leaveLobby(MEMBER, 'review', pending())).error?.message).toMatch(/review can only be changed/)
    db.user = MEMBER
    expect(await advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/member of the team/) })
    expect(await everything(db)).toEqual(before)
  })
  it('learns that there is something to review only as the moderator', async () => {
    const required = async (user: string) => (await api(db, user).rpc('action_review_is_required', { p_retro_id: OPEN })).data
    expect([await required(MEMBER), await required(OUTSIDER)]).toEqual([true, true])
    for (const item of [A, B, C]) await resolve(item, 'dropped')
    expect([await required(MEMBER), await required(OUTSIDER)]).toEqual([false, true]) // the outsider cannot tell
  })
  it('can start a retro that has nothing to review', async () => {
    for (const item of [A, B, C]) await resolve(item, 'dropped')
    db.user = MEMBER
    expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'write' })
  })
  it.each([
    ['a member', () => db.seed('team_members', [{ team_id: TEAM, user_id: MEMBER }])],
    // Not possible in the application; row level security then hides the texts, so not through advancePhase().
    ['the owner, without a membership', () => db.patch('teams', TEAM, { owner_id: MEMBER })],
  ])('guard: %s gets the ids and starts the review', async (who, join) => {
    await join()
    expect([...((await ids(MEMBER)) as string[])].sort()).toEqual([A, B, C])
    db.user = MEMBER
    if (who === 'a member') expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
    else expect((await leaveLobby(MEMBER, 'review', pending())).error).toBeNull()
    expect(await phase()).toBe('review')
  })
  it('waits as well while reviews are paused', async () => {
    const ops = await createReviewDb('review_ops')
    const script = (name: string) => fs.readFileSync(`supabase/operations/${name}_action_review.sql`, 'utf8')
    await ops.sql('CREATE POLICY test_moderator ON retros USING (COALESCE(moderator_id, created_by) = auth.uid())')
    try {
      await ops.sql(script('resume')); await reset(ops)
      await ops.patch('retros', OPEN, { moderator_id: MEMBER })
      await ops.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
      await ops.sql(script('pause'))
      expect((await api(ops, MEMBER).from('retros').update({ phase: 'write' }).eq('id', OPEN)).error?.message).toMatch(/waits in the lobby/)
    } finally {
      await ops.sql(script('resume')); await ops.sql('DROP POLICY test_moderator ON retros'); await ops.pool.end()
    }
  })
})

describe('timer changes based on an old read', () => {
  it('do not overwrite a decision made after going back to the review', async () => {
    db.user = MOD
    // The database guard is off: the application has to hold on its own.
    await db.sql('ALTER TABLE retros DISABLE TRIGGER guard_action_review')
    try {
      await db.patch('retros', CUR, { phase: 'write', phase_started_at: '2026-01-01T10:00:00Z' })
      db.before({ op: 'update', table: 'retros' }, async () => {
        await db.patch('retros', CUR, { phase: 'review' })
        await resolve(A, 'dropped')
        await db.patch('retros', CUR, { phase: 'write', phase_started_at: '2026-01-01T10:05:00Z' })
      })
      expect(await adjustPhaseTimer(CUR, 5)).toMatchObject({ error: expect.any(String) })
      expect(await statusOf(db, A)).toBe('dropped')
    } finally { await db.sql('ALTER TABLE retros ENABLE TRIGGER guard_action_review') }
  })
  it('guard: the database refuses it as well', async () => {
    await db.patch('retros', CUR, { phase: 'write', config: review({ [A]: 'dropped' }) })
    const stale = { ...pending(), phaseTimers: { write: 9 } }
    expect((await api(db).from('retros').update({ config: stale }).eq('id', CUR)).error?.message).toMatch(/review can only be changed/)
    expect(await statusOf(db, A)).toBe('dropped')
  })
  it('guard: a normal change is saved', async () => {
    db.user = MOD
    await db.patch('retros', CUR, { phase: 'write', phase_started_at: new Date().toISOString() })
    expect(await adjustPhaseTimer(CUR, 5)).toEqual({ success: true })
    expect((await db.rows('retros')).find((r) => r.id === CUR)!.config).toMatchObject({ ...settings, phaseTimers: { write: 5 } })
  })
})
