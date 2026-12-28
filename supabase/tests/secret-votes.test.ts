/** Migration 087: votes of others stay secret until voting ends, and the end decides the first topic. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, leaveTeam, MEMBER, MOD, OUTSIDER, PEOPLE, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet, Session } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, C, D] = [id(601), id(602), id(603), id(604)]
const T = (s: number) => `2027-01-01T10:00:${String(s).padStart(2, '0')}Z`
let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
/** As the application changes it: a visit starts with its time. */
const phase = (p: string) => db.patch('retros', CUR, { phase: p, phase_started_at: new Date().toISOString() })
const entry = async (user: string) => (await db.rows('retro_participants')).find((p) => p.retro_id === CUR && p.user_id === user)!.id as string
const vote = async (user: string, card: string) => api(db, user).from('retro_votes').insert({ id: crypto.randomUUID(), retro_id: CUR, card_id: card, participant_id: await entry(user) })
const seen = async (user: string) => ((await api(db, user).from('retro_votes').select('id,card_id,participant_id').eq('retro_id', CUR)).data as { card_id: string }[]).map((v) => v.card_id).sort()
const topic = async () => (await db.rows('retros')).find((r) => r.id === CUR)!.current_discussion_card_id
/** What the "Next phase" button sends. */
const next = async (user = MOD) => {
  const [r] = await db.sql(`SELECT phase, phase_started_at::text AS at FROM retros WHERE id = $1`, [CUR])
  return `UPDATE public.retros SET phase = 'discuss', phase_started_at = now() WHERE id = '${CUR}' AND phase = '${r.phase}' AND phase_started_at = '${r.at}' AND moderator_id = '${user}' RETURNING current_discussion_card_id AS topic`
}

beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await phase('vote')
  await db.patch('retros', CUR, { config: { voteLimit: 5 } })
  await db.seed('retro_cards', [A, B, C, D].map((c, i) => ({ id: c, retro_id: CUR, content: c, column_name: 'x', author_id: MOD, created_at: T(i) })))
})

describe('who reads which votes', () => {
  beforeEach(async () => {
    for (const [user, card] of [[MEMBER, A], [MOD, B], [PEOPLE[0], B]]) expect((await vote(user, card)).error).toBeNull()
  })
  it('while voting everybody reads their own, the moderator too', async () => {
    expect([await seen(MEMBER), await seen(MOD), await seen(PEOPLE[1]), await seen(OUTSIDER)]).toEqual([[A], [B], [], []])
    // Nor by trying it out.
    expect((await api(db, MOD).from('retro_votes').select('id').eq('participant_id', await entry(MEMBER))).data).toEqual([])
  })
  it.each(['discuss', 'summary'])('in %s everybody reads all of them', async (p) => {
    await phase(p)
    expect([await seen(MEMBER), await seen(MOD)]).toEqual([[A, B, B], [A, B, B]])
    expect(await seen(OUTSIDER)).toEqual([])
  })
  it.each(['vote', 'group'])('they close again when the retro goes back to %s', async (p) => {
    await phase('discuss')
    await phase(p)
    expect(await seen(MOD)).toEqual([B])
  })
  it('the change feed asks the same rule: a vote reaches the person who gave it, and nobody else', async () => {
    const [v] = (await db.rows('retro_votes')).filter((x) => x.card_id === A)
    for (const [user, there] of [[MEMBER, 1], [MOD, 0], [PEOPLE[0], 0]] as const) {
      const s = await Session.start(db, user)
      try {
        // No header is set, as in the feed.
        expect((await s.run(`SELECT 1 AS x FROM public.retro_votes WHERE id = '${v.id}'`)).rows).toHaveLength(there)
      } finally { await s.end() }
    }
  })
  it('people who left the team read nothing', async () => {
    await leaveTeam(db, MEMBER)
    expect(await seen(MEMBER)).toEqual([])
    await phase('discuss')
    expect(await seen(MEMBER)).toEqual([])
  })
  it('somebody can still take back their own vote, and nobody else’s', async () => {
    const votes = await db.rows('retro_votes')
    const mine = votes.find((v) => v.card_id === A)!, foreign = votes.find((v) => v.card_id === B)!
    await api(db, MEMBER).from('retro_votes').delete().eq('id', foreign.id)
    await api(db, MEMBER).from('retro_votes').delete().eq('id', mine.id)
    expect((await db.rows('retro_votes')).map((v) => v.card_id)).toEqual([B, B])
  })
  it('no function gives out totals before the end', async () => {
    const names = (await db.sql(`SELECT p.proname AS n FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prosrc ILIKE '%retro_votes%'
      AND (has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE')) AND p.prorettype <> 'trigger'::regtype`)).map((r) => r.n)
    // team_recap() (090) names the leading topic of the last finished retro, whose votes are open; see lobby-stories.test.ts.
    expect(names).toEqual(['team_recap'])
  })
})

describe('the first topic', () => {
  it('is the card with the most votes; equal ones keep the order of voting', async () => {
    for (const [card, n] of [[A, 2], [B, 5], [C, 5]] as const) for (const user of [MEMBER, MOD, ...PEOPLE].slice(0, n)) expect((await vote(user, card)).error, card).toBeNull()
    const s = await Session.start(db, MOD)
    const { rows, error } = await s.run(await next())
    await s.end('COMMIT')
    expect([rows, error]).toEqual([[{ topic: B }], undefined])
    expect(await topic()).toBe(B)
  })
  it('a group counts all of its cards, stands for them with its oldest one, and goes before a card with as many', async () => {
    await db.seed('retro_groups', [{ id: id(650), retro_id: CUR, name: 'g', created_at: T(30) }])
    for (const c of [C, D]) await db.patch('retro_cards', c, { group_id: id(650) })
    await vote(MEMBER, D); await vote(MOD, D); await vote(MEMBER, A); await vote(MOD, A)
    await phase('discuss')
    expect(await topic()).toBe(C)
  })
  it('without votes it is the first one, without cards none', async () => {
    await phase('discuss')
    expect(await topic()).toBe(A)
    await phase('vote')
    await db.sql('DELETE FROM retro_cards')
    await phase('discuss')
    expect(await topic()).toBeNull()
  })
  it('counts a vote that is being saved while the moderator ends voting', async () => {
    await vote(MOD, B)
    const mine = await entry(MEMBER)
    const cast = `INSERT INTO public.retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${D}', '${mine}'), ('${CUR}', '${D}', '${mine}')`
    const [given, moved] = await meet(db, [MEMBER, cast], [MOD, await next()])
    expect([given.error, moved.error]).toEqual([undefined, undefined])
    expect(moved.rows).toEqual([{ topic: D }])
  })
  it('refuses a vote that comes after the end began, and does not count it', async () => {
    await vote(MOD, B)
    const [moved, late] = await meet(db, [MOD, await next()], [MEMBER, `INSERT INTO public.retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${D}', '${await entry(MEMBER)}')`])
    expect(moved.rows).toEqual([{ topic: B }])
    expect(late.error).toBeDefined()
    expect(await seen(MOD)).toEqual([B])
  })
  it('two clicks on "Next phase" end voting once', async () => {
    const sql = await next()
    const [one, two] = await meet(db, [MOD, sql], [MOD, sql])
    expect([one.rows.length, two.rows.length, two.error]).toEqual([1, 0, undefined])
  })
  it('only the moderator ends it; the others are refused, and nothing changes', async () => {
    const s = await Session.start(db, MEMBER)
    const { rows } = await s.run(await next(MEMBER))
    await s.end('COMMIT')
    expect(rows).toEqual([])
    expect((await db.rows('retros')).find((r) => r.id === CUR)!.phase).toBe('vote')
  })
  it('a topic the moderator chooses in the discussion stays', async () => {
    await phase('discuss')
    await api(db, MOD).from('retros').update({ current_discussion_card_id: C }).eq('id', CUR)
    expect(await topic()).toBe(C)
  })
})
