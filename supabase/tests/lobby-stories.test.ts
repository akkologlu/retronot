/** Migration 090: what the team did last time, for whoever may open that retro. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, FOREIGN, leaveTeam, MEMBER, MOD, OPEN, OTHER_TEAM, OUTSIDER, PEOPLE, PREV, reset, retro, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
  await crowd(db, [OPEN])
})
const start = () => db.patch('retros', OPEN, { phase: 'write', phase_started_at: new Date().toISOString() })

describe('last time', () => {
  type Recap = { topics?: string[]; done?: string; open?: { text: string; carried: boolean } } | null
  const recap = async (user = MOD, r = OPEN) => (await api(db, user).rpc('team_recap', { p_retro_id: r })).data as Recap
  const [ONE, TWO, THREE] = [id(601), id(602), id(603)]
  const cards = (list: Record<string, unknown>[]) => db.seed('retro_cards', list.map((c, i) => ({ retro_id: PREV, column_name: 'x', author_id: MOD, created_at: `2026-01-01T00:00:0${i}Z`, ...c })))
  const vote = async (card: string, n: number) => {
    const people = [MOD, MEMBER, ...PEOPLE].slice(0, n)
    for (const user_id of people) await db.sql(`INSERT INTO retro_participants (retro_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [PREV, user_id])
    await db.sql(`SET session_replication_role = replica; INSERT INTO retro_votes (retro_id, card_id, participant_id) SELECT '${PREV}', '${card}', p.id FROM retro_participants p WHERE p.retro_id = '${PREV}' AND p.user_id = ANY ('{${people.join()}}'); SET session_replication_role = origin`)
  }
  beforeEach(async () => { await db.sql(`DELETE FROM action_items WHERE retro_id = '${PREV}'`) })

  it('is the leading topic, one action that was done and one that is open', async () => {
    await cards([{ id: ONE, content: 'Slow   reviews\nevery week' }, { id: TWO, content: 'Good lunch' }])
    await vote(ONE, 3)
    await vote(TWO, 1)
    await db.seed('action_items', [
      { id: id(61), retro_id: PREV, content: 'Try a morning review slot', completed: true, resolution: 'done', created_at: '2026-01-01T00:00:01Z' },
      { id: id(62), retro_id: PREV, content: 'Write the runbook', created_at: '2026-01-01T00:00:02Z' },
      { id: id(63), retro_id: PREV, content: 'Something else', created_at: '2026-01-01T00:00:03Z' },
    ])
    expect(await recap()).toEqual({ topics: ['Slow reviews every week'], done: 'Try a morning review slot', open: { text: 'Write the runbook', carried: false } })
    expect(await recap(MEMBER)).toEqual(await recap())
  })
  it('is nothing at all for a team without an earlier retro, or with an empty one', async () => {
    expect(await recap()).toBeNull()
    await db.sql(`UPDATE retros SET phase = 'discuss' WHERE id = '${PREV}'`)
    expect(await recap()).toBeNull()
  })
  it('names both topics that share the first place, and none when there are more', async () => {
    await cards([{ id: ONE, content: 'a' }, { id: TWO, content: 'b' }, { id: THREE, content: 'c' }])
    expect(await recap()).toBeNull() // no votes, no leading topic
    await vote(ONE, 2)
    await vote(TWO, 2)
    expect(await recap()).toEqual({ topics: ['a', 'b'] })
    await vote(THREE, 2)
    expect(await recap()).toBeNull()
  })
  it('a group counts together and is called by its name, or by its oldest card', async () => {
    await db.seed('retro_groups', [{ id: id(650), retro_id: PREV, name: 'Group' }])
    await cards([{ id: ONE, content: 'oldest', group_id: id(650) }, { id: TWO, content: 'younger', group_id: id(650) }, { id: THREE, content: 'alone' }])
    await vote(ONE, 2)
    await vote(TWO, 2)
    await vote(THREE, 3)
    expect(await recap()).toEqual({ topics: ['oldest'] })
    await db.sql(`UPDATE retro_groups SET name = 'Reviews'`)
    expect(await recap()).toEqual({ topics: ['Reviews'] })
  })
  it('does not call something open that was carried on, dropped or done', async () => {
    await db.seed('action_items', [
      { id: id(61), retro_id: PREV, content: 'carried', resolution: 'carried' }, { id: id(62), retro_id: PREV, content: 'dropped', resolution: 'dropped' },
    ])
    expect(await recap()).toBeNull()
    await db.seed('action_items', [{ id: id(63), retro_id: PREV, content: 'again', carried_over_from: id(61) }])
    expect(await recap()).toEqual({ open: { text: 'again', carried: true } })
  })
  it('cuts long texts, also between emoji', async () => {
    await cards([{ id: ONE, content: '🚀'.repeat(500) }])
    await vote(ONE, 1)
    const { topics } = (await recap())!
    expect([...topics![0]]).toHaveLength(120)
    expect(topics![0].endsWith('🚀…')).toBe(true)
  })
  it('is the last finished one: not an archived, a running or a later-finished older one', async () => {
    await db.seed('retros', [
      { ...retro(id(31), TEAM, 'summary', MOD), created_at: '2026-06-01T00:00:00Z' }, { ...retro(id(32), TEAM, 'summary', MOD), created_at: '2026-07-01T00:00:00Z', archived_at: '2026-07-02T00:00:00Z' },
      { ...retro(id(33), TEAM, 'summary', MOD), created_at: '2026-05-01T00:00:00Z' },
    ])
    await db.sql(`UPDATE retros SET created_at = '2026-01-01' WHERE id = '${PREV}'; UPDATE retros SET phase = 'write' WHERE phase = 'review'`)
    await db.seed('action_items', [31, 32, 33].map((n) => ({ id: id(100 + n), retro_id: id(n), content: `of ${n}` })))
    expect(await recap()).toEqual({ open: { text: 'of 31', carried: false } })
  })
  it('goes to nobody who may not open that retro, and says nothing about another team', async () => {
    await cards([{ id: ONE, content: 'secret of the team' }])
    await vote(ONE, 1)
    expect(await recap()).not.toBeNull()
    await leaveTeam(db, MEMBER)
    for (const user of [OUTSIDER, MEMBER]) {
      expect(await recap(user)).toBeNull()
      expect((await api(db, user).rpc('playful_state', { p_retro_id: OPEN })).data).toBeNull()
    }
    // A retro of another team, whose earlier one is not ours.
    await db.seed('retros', [retro(id(34), OTHER_TEAM, 'lobby', OUTSIDER)])
    await db.seed('retro_participants', [{ retro_id: id(34), user_id: OUTSIDER }])
    await db.seed('action_items', [{ id: id(66), retro_id: FOREIGN, content: 'theirs' }])
    expect(JSON.stringify(await recap(OUTSIDER, id(34)))).not.toContain('secret of the team')
    expect(await recap(MOD, id(34))).toBeNull()
  })
  it('asks again whether the earlier retro may be opened: being in this lobby is not enough', async () => {
    await cards([{ id: ONE, content: 'closed to them' }])
    await vote(ONE, 1)
    const c = await db.pool.connect()
    try {
      await c.query(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true)`)
      await c.query(`CREATE OR REPLACE FUNCTION may_see_retro(p_retro_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$ SELECT p_retro_id = '${OPEN}' $f$`)
      expect((await c.query(`SELECT team_recap('${OPEN}') AS r, playful_state('${OPEN}', '{recap}') -> 'recap' AS s`)).rows[0]).toEqual({ r: null, s: null })
    } finally { await c.query('ROLLBACK'); c.release() }
  })
  it('comes with everything else of the lobby, and says nothing about the check-in', async () => {
    await cards([{ id: ONE, content: 'a' }])
    await vote(ONE, 1)
    for (const p of [MOD, MEMBER, PEOPLE[0]]) await api(db, p).rpc('set_retro_mood', { p_retro_id: OPEN, p_mood: 'sad' })
    const { data } = await api(db, MOD).rpc('playful_state', { p_retro_id: OPEN })
    expect(data).toMatchObject({ mood: { open: true, mine: 'sad', answered: 3, counts: null }, recap: { topics: ['a'] } })
  })
  it('keeps nothing: no table, no column, no job', async () => {
    expect(await db.sql(`SELECT c.oid::regclass::text AS x FROM pg_class c WHERE relnamespace = 'public'::regnamespace AND relname ~ 'word|recap'`)).toEqual([])
    expect(await db.sql(`SELECT column_name AS x FROM information_schema.columns WHERE table_schema = 'public' AND column_name ~ 'word|recap'`)).toEqual([])
    expect((await db.sql('SELECT jobname AS x FROM cron.job ORDER BY 1')).map((r) => r.x).filter((x) => String(x).startsWith('delete-expired'))).toEqual(['delete-expired-moods', 'delete-expired-poll-answers'])
  })
  it('is for the lobby only', async () => {
    await cards([{ id: ONE, content: 'a' }])
    await vote(ONE, 1)
    await start()
    expect(await recap()).toBeNull()
  })
})
it('visitors may call none of it', async () => {
  const all = ['team_recap(uuid)', 'recap_text(text)']
  const may = async (role: string) => (await db.sql(`SELECT f AS x FROM unnest($1::text[]) f WHERE has_function_privilege('${role}', f, 'EXECUTE')`, [all])).map((r) => r.x)
  expect(await may('anon')).toEqual([])
  expect(await may('authenticated')).toEqual(all.slice(0, 1))
})
