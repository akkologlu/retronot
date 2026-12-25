/** Migration 076: one answer for each person, seen by nobody else; the totals once, from three answers on. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, inChangeFeed, leaveTeam, MEMBER, MOD, OPEN, OUTSIDER, PEOPLE, reset, rightsOn, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
  await crowd(db, [OPEN])
})
const set = (user: string, mood: string | null, retro = OPEN) => api(db, user).rpc('set_retro_mood', { p_retro_id: retro, p_mood: mood })
const get = async (user: string) => (await api(db, user).rpc('retro_mood', { p_retro_id: OPEN })).data
const start = () => db.patch('retros', OPEN, { phase: 'write' })
const SET = (mood: string) => `SELECT set_retro_mood('${OPEN}', '${mood}')`
const START = `UPDATE retros SET phase = 'write' WHERE id = '${OPEN}'`

describe('in the lobby', () => {
  it('gives everybody their own answer and only the number of all', async () => {
    await set(MEMBER, 'sad')
    await set(PEOPLE[0], 'happy')
    expect(await get(MEMBER)).toEqual({ open: true, mine: 'sad', answered: 2, counts: null })
    expect(await get(PEOPLE[0])).toEqual({ open: true, mine: 'happy', answered: 2, counts: null })
    // Also not to who moderates.
    expect(await get(MOD)).toEqual({ open: true, mine: null, answered: 2, counts: null })
  })
  it('shows no distribution, however many have answered: each change would tell the last answer', async () => {
    for (const p of PEOPLE) await set(p, 'good')
    expect(await get(MOD)).toEqual({ open: true, mine: null, answered: 6, counts: null })
  })
  it('keeps one answer for each person, which can be changed, repeated and taken back', async () => {
    await set(MEMBER, 'sad')
    expect((await set(MEMBER, 'tired')).data).toEqual({ open: true, mine: 'tired', answered: 1, counts: null })
    expect((await set(MEMBER, 'tired')).data).toMatchObject({ answered: 1 })
    await Promise.all(['good', 'happy', 'neutral', 'good'].map((m) => set(MEMBER, m)))
    expect(await db.rows('retro_moods')).toHaveLength(1)
    expect((await set(MEMBER, null)).data).toEqual({ open: true, mine: null, answered: 0, counts: null })
  })
  it('takes the eight moods only', async () => {
    for (const mood of ['amazing', 'happy', 'good', 'neutral', 'tired', 'frustrated', 'overwhelmed', 'sad']) expect((await set(MEMBER, mood)).error).toBeNull()
    expect((await set(MEMBER, 'angry')).error?.code).toBe('23514')
  })
  it('does not answer or listen to people who do not take part', async () => {
    await set(MEMBER, 'sad')
    await db.sql('DELETE FROM retro_participants WHERE retro_id = $1 AND user_id = $2', [OPEN, PEOPLE[1]])
    await leaveTeam(db, PEOPLE[0])
    for (const user of [OUTSIDER, PEOPLE[0], PEOPLE[1]]) {
      expect(await get(user)).toBeNull()
      expect((await set(user, 'good')).error?.code).toBe('42501')
    }
    expect(await db.rows('retro_moods')).toHaveLength(1)
  })
})

describe('directly', () => {
  it.each(['retro_moods', 'retro_mood_results'])('%s cannot be read or written, does not say when somebody answered and is not in the change feed', async (table) => {
    expect(await rightsOn(db, table)).toEqual([])
    expect(await inChangeFeed(db, table)).toBe(false)
    expect((await db.sql(`SELECT 1 AS x FROM information_schema.columns WHERE table_name = $1 AND data_type LIKE 'time%' AND column_name <> 'expires_at'`, [table]))).toEqual([])
    for (const user of [MOD, MEMBER]) expect((await api(db, user).from(table).select('*')).error?.code).toBe('42501')
  })
  it('visitors cannot call the functions', async () => {
    expect((await db.sql(`SELECT p.proname AS f FROM pg_proc p WHERE p.proname IN ('retro_mood', 'set_retro_mood', 'close_mood_check_in') AND has_function_privilege('anon', p.oid, 'EXECUTE')`))).toEqual([])
  })
})

describe('when the lobby closes', () => {
  it.each([[0, 0], [1, 1], [2, 2]])('%i answers: only their number', async (n) => {
    for (const p of PEOPLE.slice(0, n)) await set(p, 'sad')
    await start()
    expect(await get(MOD)).toEqual({ open: false, mine: null, answered: n, counts: null })
    expect(JSON.stringify(await db.rows('retro_mood_results'))).not.toContain('sad')
  })
  it('3 answers: the totals, the same for everybody, and no single answer is left', async () => {
    await set(MOD, 'happy'); await set(PEOPLE[0], 'sad'); await set(PEOPLE[1], 'happy')
    await start()
    for (const user of [MOD, MEMBER, PEOPLE[0]]) expect(await get(user)).toEqual({ open: false, mine: null, answered: 3, counts: { happy: 2, sad: 1 } })
    expect(await db.rows('retro_moods')).toEqual([])
  })
  it('whoever was removed before does not count; whoever leaves later changes nothing', async () => {
    for (const p of PEOPLE.slice(0, 4)) await set(p, 'good')
    await leaveTeam(db, PEOPLE[0])
    await start()
    expect(await get(MOD)).toMatchObject({ answered: 3, counts: { good: 3 } })
    await leaveTeam(db, PEOPLE[1])
    expect(await get(MOD)).toMatchObject({ answered: 3, counts: { good: 3 } })
    expect(await get(PEOPLE[1])).toBeNull()
  })
  it('takes no answer any more, not even in an archived lobby', async () => {
    await db.patch('retros', OPEN, { archived_at: '2026-01-01T00:00:00Z' })
    expect(await set(MEMBER, 'good')).toMatchObject({ error: { code: '42501', hint: 'phase' } })
    await db.patch('retros', OPEN, { archived_at: null })
    await start()
    expect(await set(MEMBER, 'good')).toMatchObject({ error: { code: '42501', hint: 'phase' } })
  })
  it('an answer on its way still counts: closing waits for it', async () => {
    for (const p of PEOPLE.slice(0, 2)) await set(p, 'good')
    const [answer, close] = await meet(db, [PEOPLE[2], SET('sad')], [undefined, START])
    expect([answer.error, close.error]).toEqual([undefined, undefined])
    expect(await get(MOD)).toMatchObject({ answered: 3, counts: { good: 2, sad: 1 } })
  })
  it('an answer that comes while the lobby closes is refused and left out', async () => {
    const [close, answer] = await meet(db, [undefined, START], [PEOPLE[2], SET('sad')])
    expect(close.error).toBeUndefined()
    expect(answer.error).toMatchObject({ code: '42501', hint: 'phase' })
    expect(await db.rows('retro_moods')).toEqual([])
  })
  it('somebody who is removed while they answer leaves nothing behind that counts', async () => {
    const [removal, answer] = await meet(db, [undefined, `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${PEOPLE[2]}'`], [PEOPLE[2], SET('sad')])
    expect(removal.error).toBeUndefined()
    expect(answer.error?.code).toBe('42501')
    expect(await get(MOD)).toMatchObject({ answered: 0 })
  })
  it('a check-in that cannot be closed does not keep the retro from starting', async () => {
    await set(MEMBER, 'good')
    const c = await db.pool.connect()
    try {
      await c.query('BEGIN; DROP TABLE retro_mood_results')
      await c.query(START)
      expect((await c.query(`SELECT phase FROM retros WHERE id = '${OPEN}'`)).rows).toEqual([{ phase: 'write' }])
    } finally { await c.query('ROLLBACK'); c.release() }
  })
})
