/** resolve_previous_action_item() (059) with the 061/062 rules in place. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  A, actionOf, api, B, C, CUR, FOREIGN, MEMBER, MOD, NEXT, OPEN, OUTSIDER, pending, PREV, reset, resolver, review,
  settings, statusOf, successorsOf, UNFINISHED, X,
} from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

let db: PgReviewDb
const resolve = resolver(() => db)
beforeAll(async () => { db = await createReviewDb('review_062') })
beforeEach(() => reset(db))
afterAll(() => db.pool.end())

const waitUntilBlocked = async (n = 1) => {
  for (let i = 0; i < 100; i++) {
    const [{ blocked }] = await db.sql(`SELECT count(*)::int AS blocked FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`)
    if ((blocked as number) >= n) return
    await new Promise((r) => setTimeout(r, 20))
  }
  throw new Error('nothing waited for a lock')
}
/** A second session that holds its transaction open while `during` runs. */
const holding = async (user: string, text: string, during: () => Promise<void>) => {
  const other = await db.pool.connect()
  try {
    await other.query('BEGIN')
    await other.query(`SELECT set_config('request.jwt.claims', '{"sub":"${user}"}', true)`)
    await other.query('SET LOCAL ROLE authenticated')
    await other.query(text)
    await during()
    await other.query('COMMIT')
  } finally { await other.query('ROLLBACK'); other.release() }
}
const call = (item: string, decision: string, retroId = CUR) => `SELECT public.resolve_previous_action_item('${retroId}', '${item}', '${decision}')`

describe('outcomes', () => {
  it('carry: closes the original and creates one successor with assignee, due date and link', async () => {
    const { data, error } = await resolve(A, 'carried')
    expect(error).toBeNull()
    expect(data).toMatchObject({ status: 'carried', applied: true, conflict: false })
    expect(data!.config).toEqual(review({ [A]: 'carried', [B]: 'pending', [C]: 'pending' }))
    expect(await actionOf(db, A)).toMatchObject({ completed: false, resolution: 'carried', resolved_at: expect.any(String) })
    expect(await successorsOf(db, A)).toMatchObject([
      { retro_id: CUR, assigned_to_user_id: MEMBER, due_date: '2026-01-10', created_by: MOD, completed: false, resolution: null },
    ])
  })
  it('done and drop: no successor, and the row is kept', async () => {
    await resolve(A, 'done')
    await resolve(B, 'dropped')
    expect(await actionOf(db, A)).toMatchObject({ completed: true, resolution: 'done' })
    expect(await actionOf(db, B)).toMatchObject({ completed: false, resolution: 'dropped', content: B })
    expect([...(await successorsOf(db, A)), ...(await successorsOf(db, B))]).toEqual([])
  })
  it.each(['done', 'carried', 'dropped'])('repeating "%s" succeeds and changes nothing', async (decision) => {
    await resolve(A, decision)
    const rows = [await db.rows('action_items'), await db.rows('retros')]
    expect((await resolve(A, decision)).data).toMatchObject({ status: decision, applied: false, conflict: false })
    expect([await db.rows('action_items'), await db.rows('retros')]).toEqual(rows)
  })
  it('another decision is a conflict and changes nothing', async () => {
    await resolve(A, 'dropped')
    const rows = await db.rows('action_items')
    for (const other of ['done', 'carried']) expect((await resolve(A, other)).data).toMatchObject({ status: 'dropped', applied: false, conflict: true })
    expect(await db.rows('action_items')).toEqual(rows)
  })
  it('stays closed when the successor is deleted, and is not carried again', async () => {
    await resolve(A, 'carried')
    expect((await api(db).from('action_items').delete().eq('carried_over_from', A)).error).toBeNull()
    expect((await resolve(A, 'carried')).data).toMatchObject({ status: 'carried', applied: false })
    expect(await actionOf(db, A)).toMatchObject({ resolution: 'carried' })
    expect(await successorsOf(db, A)).toHaveLength(0)
  })
  it('an action completed on the team page counts as done, whatever is asked', async () => {
    await db.patch('action_items', A, { completed: true })
    expect((await resolve(A, 'carried')).data).toMatchObject({ status: 'done', conflict: true })
    expect(await actionOf(db, A)).toMatchObject({ completed: true, resolution: 'done' })
    expect(await successorsOf(db, A)).toHaveLength(0)
  })
  it('a deleted action can only be dropped', async () => {
    await db.remove('action_items', A)
    for (const d of ['done', 'carried']) expect((await resolve(A, d)).error!.message).toContain('no longer exists')
    expect((await resolve(A, 'dropped')).data).toMatchObject({ status: 'dropped', conflict: false })
    expect(await statusOf(db, A)).toBe('dropped')
  })
  it('a review with an unreadable status is refused, not read as pending', async () => {
    await db.patch('retros', CUR, { config: review({ [A]: 'postponed' }) })
    expect((await resolve(A, 'done')).error!.message).toMatch(/review is damaged/)
    expect(await actionOf(db, A)).toMatchObject({ resolution: null, completed: false })
  })
  it('a failure at the last step undoes everything', async () => {
    await db.sql(`CREATE FUNCTION public.boom() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'boom'; END $$`)
    await db.sql(`CREATE TRIGGER boom BEFORE UPDATE OF config ON public.retros FOR EACH ROW EXECUTE FUNCTION public.boom()`)
    try { expect((await resolve(A, 'carried')).error!.message).toBe('boom') } finally { await db.sql('DROP FUNCTION public.boom() CASCADE') }
    expect(await actionOf(db, A)).toMatchObject({ resolution: null, completed: false })
    expect(await successorsOf(db, A)).toHaveLength(0)
  })
})

describe('authorization', () => {
  it.each([
    ['a member who is not the moderator', MEMBER, 'Not authorized'],
    ['someone outside the team', OUTSIDER, 'Retro not found'],
    ['a request without a user', '', 'Not authenticated'],
  ])('refuses %s', async (_who, user, message) => {
    expect((await resolve(A, 'done', CUR, user)).error!.message).toBe(message)
    expect(await actionOf(db, A)).toMatchObject({ completed: false, resolution: null })
  })
  it('refuses a moderator who left the team', async () => {
    await db.patch('retros', CUR, { moderator_id: OUTSIDER })
    expect((await resolve(A, 'done', CUR, OUTSIDER)).error!.message).toBe('Retro not found')
  })
  it('accepts the creator when no moderator is set', async () => {
    await db.patch('retros', CUR, { moderator_id: null })
    expect((await resolve(A, 'done')).error).toBeNull()
  })
  it('refuses bad decisions, unknown retros, unlisted items and other phases', async () => {
    for (const bad of ['postponed', '', null]) expect((await resolve(A, bad)).error!.message).toBe('Invalid decision')
    expect((await resolve(A, 'done', X)).error!.message).toBe('Retro not found')
    expect((await resolve(X, 'done')).error!.message).toBe('Action item not found')
    for (const phase of ['lobby', 'write', 'summary']) {
      await db.patch('retros', CUR, { phase })
      expect((await resolve(A, 'done')).error!.message).toBe('Wrong phase')
    }
  })
  it('does not trust the review: listed actions of another team, an unfinished retro or this retro are out of reach', async () => {
    const own = '00000000-0000-4000-8000-000000000046'
    await db.seed('action_items', [{ id: own, retro_id: CUR, content: 'own' }])
    await db.patch('retros', CUR, { config: review({ [X]: 'pending', [UNFINISHED]: 'pending', [own]: 'pending' }) })
    const before = await db.rows('action_items')
    for (const item of [X, UNFINISHED, own]) {
      for (const d of ['done', 'carried']) expect((await resolve(item, d)).error!.message).toContain('no longer exists')
      expect((await resolve(item, 'dropped')).error).toBeNull()
    }
    expect(await db.rows('action_items')).toEqual(before)
  })
  it('only signed-in users may execute it, with a fixed search_path', async () => {
    const [f] = await db.sql(`SELECT p.prosecdef, p.proconfig, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
        has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, p.proacl::text LIKE '%{=X%' OR p.proacl::text LIKE '%,=X%' AS public_acl
      FROM pg_proc p WHERE p.proname = 'resolve_previous_action_item'`)
    expect(f).toEqual({ prosecdef: true, proconfig: ['search_path=""'], anon: false, auth: true, public_acl: false })
  })
})

describe('concurrency on independent connections', () => {
  it('6 simultaneous carries, 20 rounds: one successor, all succeed, one applied', async () => {
    for (let i = 0; i < 20; i++) {
      await reset(db)
      const results = await Promise.all(Array.from({ length: 6 }, () => resolve(A, 'carried')))
      expect(results.map((r) => r.error)).toEqual(Array(6).fill(null))
      expect(results.filter((r) => r.data!.applied)).toHaveLength(1)
      expect(await successorsOf(db, A)).toHaveLength(1)
    }
  })
  it('conflicting and unrelated decisions, 20 rounds: one winner, nothing lost', async () => {
    for (let i = 0; i < 20; i++) {
      await reset(db)
      const [r1, r2, r3] = await Promise.all([resolve(A, 'done'), resolve(A, 'carried'), resolve(A, 'dropped'), resolve(B, 'dropped'), resolve(C, 'carried')])
      expect([r1, r2, r3].filter((r) => r.data!.conflict)).toHaveLength(2)
      const status = await statusOf(db, A)
      expect(await actionOf(db, A)).toMatchObject({ resolution: status, completed: status === 'done' })
      expect(await successorsOf(db, A)).toHaveLength(status === 'carried' ? 1 : 0)
      expect([await statusOf(db, B), await statusOf(db, C)]).toEqual(['dropped', 'carried'])
    }
  })
  it('a second session waits for the first, then sees its outcome', async () => {
    let second!: ReturnType<typeof resolve>
    await holding(MOD, call(A, 'carried'), async () => { second = resolve(A, 'carried'); await waitUntilBlocked() })
    expect((await second).data).toMatchObject({ status: 'carried', applied: false, conflict: false })
    expect(await successorsOf(db, A)).toHaveLength(1)
  })
  it('two retros: the second waits, follows the first, and its review is corrected', async () => {
    let second!: ReturnType<typeof resolve>
    await holding(MOD, call(A, 'dropped'), async () => { second = resolve(A, 'carried', NEXT, MEMBER); await waitUntilBlocked() })
    expect((await second).data).toMatchObject({ status: 'dropped', conflict: true })
    expect([await statusOf(db, A), await statusOf(db, A, NEXT)]).toEqual(['dropped', 'dropped'])
    expect(await successorsOf(db, A)).toHaveLength(0)
  })
  it('a decision waiting for a moderator or phase change is refused after it', async () => {
    let late!: ReturnType<typeof resolve>
    await holding(MOD, `SELECT public.transfer_moderator('${CUR}', '${MEMBER}')`, async () => { late = resolve(A, 'done'); await waitUntilBlocked() })
    expect((await late).error!.message).toBe('Not authorized')
    await db.patch('retros', CUR, { moderator_id: MOD, config: review({ [A]: 'done' }) })
    await holding(MOD, `UPDATE public.retros SET phase = 'write' WHERE id = '${CUR}'`, async () => { late = resolve(A, 'done'); await waitUntilBlocked() })
    expect((await late).error!.message).toBe('Wrong phase')
  })
  it('a config change made while the decision waits is kept', async () => {
    let late!: ReturnType<typeof resolve>
    await holding(MOD, `UPDATE public.retros SET config = config || '{"voteLimit": 9}' WHERE id = '${CUR}'`, async () => { late = resolve(A, 'done'); await waitUntilBlocked() })
    expect((await late).data!.config).toMatchObject({ ...settings, voteLimit: 9 })
    expect(await statusOf(db, A)).toBe('done')
  })
  it('completing the action on the team page at the same time leaves one consistent outcome', async () => {
    let late!: ReturnType<typeof resolve>
    await db.patch('retros', NEXT, { phase: 'write' }) // MEMBER is not moderating a review of A
    await holding(MEMBER, `UPDATE public.action_items SET completed = true WHERE id = '${A}'`, async () => { late = resolve(A, 'carried'); await waitUntilBlocked() })
    expect((await late).data).toMatchObject({ status: 'done', conflict: true })
    expect(await successorsOf(db, A)).toHaveLength(0)
  })
  it('mixed load in opposite orders causes no deadlock', async () => {
    const deadlocks = async () => {
      await db.sql('SELECT pg_stat_clear_snapshot()')
      return Number((await db.sql('SELECT deadlocks FROM pg_stat_database WHERE datname = current_database()'))[0].deadlocks)
    }
    const before = await deadlocks()
    for (let i = 0; i < 25; i++) {
      await reset(db)
      const results = await Promise.all([
        ...[A, B, C].map((item) => resolve(item, 'carried')),
        ...[C, B, A].map((item) => resolve(item, i % 2 ? 'dropped' : 'carried', NEXT, MEMBER)),
        ...[B, A].map((item) => api(db, MEMBER).from('action_items').update({ completed: true }).eq('id', item)),
        api(db).rpc('transfer_moderator', { p_retro_id: CUR, p_new_user_id: MOD }),
        api(db).from('retros').update({ current_discussion_card_id: null }).eq('id', CUR),
      ])
      expect(results.filter((r) => ['40P01', '40001'].includes(r.error?.code ?? ''))).toEqual([])
      for (const item of [A, B, C]) {
        const action = (await actionOf(db, item))!
        expect((await successorsOf(db, item)).length).toBe(action.resolution === 'carried' ? 1 : 0)
        expect([await statusOf(db, item), await statusOf(db, item, NEXT)]).toEqual([action.resolution, action.resolution])
      }
    }
    expect(await deadlocks()).toBe(before)
  })
})

describe('direct API writes (061, 062)', () => {
  const refused = async (request: PromiseLike<{ error: { message: string } | null }>, message: RegExp) =>
    expect((await request).error?.message).toMatch(message)
  const items = (user = MOD) => api(db, user).from('action_items')
  const retros = (user = MOD) => api(db, user).from('retros')

  it('cannot carry, resolve or relink an action', async () => {
    await refused(items().insert({ retro_id: CUR, content: 'x', carried_over_from: A }), /carried over through/)
    await refused(items().insert({ retro_id: CUR, content: 'x', resolution: 'dropped' }), /carried over through/)
    await refused(items(MEMBER).update({ resolution: 'dropped' }).eq('id', A), /resolved through/)
    await refused(items(MEMBER).update({ carried_over_from: B }).eq('id', A), /resolved through/)
    await refused(items(MEMBER).update({ retro_id: OPEN }).eq('id', A), /resolved through/)
  })
  it('cannot reopen, complete, edit or delete a resolved action', async () => {
    await resolve(A, 'done')
    await resolve(B, 'dropped')
    await refused(items(MEMBER).update({ completed: false }).eq('id', A), /closed in a retro review/)
    await refused(items(MEMBER).update({ completed: true }).eq('id', B), /closed in a retro review/)
    await refused(items(MEMBER).update({ resolution: null }).eq('id', B), /closed in a retro review/)
    await refused(items().delete().eq('id', B), /closed in a retro review/)
  })
  it('cannot rewrite the review, or leave it early', async () => {
    for (const user of [MOD, MEMBER]) {
      await refused(retros(user).update({ config: review({ [A]: 'done' }) }).eq('id', CUR), /review can only be changed/)
      await refused(retros(user).update({ config: settings }).eq('id', CUR), /review can only be changed/)
    }
    await refused(retros().update({ phase: 'write' }).eq('id', CUR), /Review all action items/)
    await refused(retros(MEMBER).update({ phase: 'write' }).eq('id', OPEN), /Only the moderator/)
    await refused(retros().update({ phase: 'review', config: review({ [A]: 'dropped' }) }).eq('id', OPEN), /review can only be changed/)
    await refused(retros(MEMBER).update({ phase: 'review', config: pending() }).eq('id', OPEN), /Only the moderator/)
  })
  it('cannot take over the review by changing the creator or the team', async () => {
    await db.patch('retros', CUR, { moderator_id: null })
    await refused(retros(MEMBER).update({ created_by: MEMBER }).eq('id', CUR), /creator and the team/)
    await db.sql(`INSERT INTO team_members (team_id, user_id) SELECT id, '${MOD}' FROM teams WHERE owner_id = '${OUTSIDER}'`)
    await refused(retros().update({ team_id: (await db.rows('retros')).find((r) => r.id === FOREIGN)!.team_id }).eq('id', CUR), /creator and the team/)
  })
  it('one successor per action holds even for the table owner', async () => {
    await resolve(A, 'carried')
    await expect(db.seed('action_items', [{ retro_id: NEXT, content: 'x', carried_over_from: A }])).rejects.toThrow(/action_items_one_successor/)
  })
  it('leaves the existing workflows alone', async () => {
    const ok = async (request: PromiseLike<{ data: unknown; error: unknown }>) => {
      const { data, error } = await request
      expect(error).toBeNull()
      expect(data).toHaveLength(1)
    }
    await ok(retros().update({ phase: 'review', config: pending() }).eq('id', OPEN).select('id')) // advancePhase
    await db.patch('retros', CUR, { phase: 'discuss' })
    await ok(items().insert({ retro_id: CUR, content: 'new', due_date: '2026-03-01' }).select('id')) // discussion
    await db.patch('retros', CUR, { phase: 'review' })
    await db.patch('retros', NEXT, { phase: 'write' }) // MEMBER is not moderating a review of A
    await ok(items(MEMBER).update({ completed: true }).eq('id', A).select('id')) // team page
    await ok(items(MEMBER).update({ completed: false }).eq('id', A).select('id'))
    for (const item of [A, B, C]) await resolve(item, 'carried')
    await ok(items().update({ due_date: '2026-04-01' }).eq('carried_over_from', A).select('id')) // review screen
    await ok(items().delete().eq('carried_over_from', A).select('id'))
    const config = review({ [A]: 'carried', [B]: 'carried', [C]: 'carried' })
    await ok(retros().update({ phase: 'write', phase_started_at: new Date().toISOString() }).eq('id', CUR).select('id'))
    await ok(retros().update({ config: { ...config, phaseTimers: { write: 5 } } }).eq('id', CUR).select('id')) // timer
    await ok(retros().update({ phase: 'review' }).eq('id', CUR).select('id')) // back
    expect((await api(db).rpc('transfer_moderator', { p_retro_id: CUR, p_new_user_id: MEMBER })).error).toBeNull()
    expect((await api(db).rpc('claim_moderator', { p_retro_id: CUR })).error).toBeNull()
    await ok(retros().update({ archived_at: new Date().toISOString() }).eq('id', CUR).select('id'))
  })
  it('an author can still delete a card whose action was resolved, and the action stays', async () => {
    const [{ id: participant }] = await db.sql(`SELECT id FROM retro_participants WHERE retro_id = '${CUR}' AND user_id = '${MOD}'`)
    const card = '00000000-0000-4000-8000-000000000090'
    await db.seed('retro_cards', [{ id: card, retro_id: CUR, participant_id: participant, author_id: MOD, column_name: 'c', content: 'card' }])
    await db.patch('action_items', A, { card_id: card })
    await resolve(A, 'dropped')
    const { data, error } = await api(db).from('retro_cards').delete().eq('id', card).select('id')
    expect(error).toBeNull()
    expect(data).toHaveLength(1)
    expect(await actionOf(db, A)).toMatchObject({ resolution: 'dropped', card_id: null })
  })
  it('foreign key actions still work on resolved actions', async () => {
    await resolve(A, 'carried')
    await db.sql(`UPDATE action_items SET assigned_to_user_id = NULL WHERE id = '${A}'`)
    await db.remove('retros', PREV) // cascades to A; its successor stays, unlinked
    expect(await actionOf(db, A)).toBeUndefined()
    expect((await db.rows('action_items')).find((a) => a.content === A)).toMatchObject({ retro_id: CUR, carried_over_from: null })
  })
})
