/** Migrations 076 and 079: a single answer is gone after less than 24 hours, also where a lobby or a poll was forgotten. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, MEMBER, MOD, OPEN, PEOPLE, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet, Session } from './sessions'

const POLL = '00000000-0000-4000-8000-000000000701'
let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await crowd(db, [OPEN, CUR])
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
  await db.patch('retros', CUR, { phase: 'discuss' })
  await api(db, MOD).rpc('start_poll', { p_retro_id: CUR, p_poll_id: POLL, p_question: 'q', p_options: ['a', 'b'] })
})

type Shown = { open: boolean; mine: unknown; answered: number; counts: unknown }
/** The same rules for both, so the same tests. `one` and `two` are two different answers. */
const KINDS = [
  { what: 'a check-in', table: 'retro_moods', job: 'delete-expired-moods', clean: 'delete_expired_moods', one: 'sad', two: 'happy', totals: { sad: 3 },
    call: (v: unknown) => `SELECT set_retro_mood('${OPEN}', '${v}') AS r`, take: (r: unknown) => r as Shown, read: `SELECT retro_mood('${OPEN}') AS r`, close: `UPDATE retros SET phase = 'write' WHERE id = '${OPEN}'` },
  { what: 'a poll', table: 'retro_poll_answers', job: 'delete-expired-poll-answers', clean: 'delete_expired_poll_answers', one: 1, two: 2, totals: [3, 0],
    call: (v: unknown) => `SELECT answer_poll('${POLL}', ${v}) AS r`, take: (r: unknown) => (r as Shown[])[0], read: `SELECT polls_of_retro('${CUR}') AS r`, close: `UPDATE retros SET phase = 'summary' WHERE id = '${CUR}'` },
]
describe.each(KINDS)('the answers to $what', ({ table, job, clean, one, two, totals, call, take, read, close }) => {
  const as = async (user: string, sql: string) => {
    const s = await Session.start(db, user)
    const { rows, error } = await s.run(sql)
    await s.end(error ? 'ROLLBACK' : 'COMMIT')
    if (error) throw new Error(error.message)
    return take(rows[0].r)
  }
  const answer = (user: string, v: unknown = one) => as(user, call(v))
  const get = (user: string) => as(user, read)
  const answers = () => db.sql(`SELECT user_id, expires_at::text AS e FROM ${table} ORDER BY user_id`)
  /** As if the answers of these people were given so long ago that they have just ended. */
  const end = (users: string[]) => db.sql(`UPDATE ${table} SET expires_at = date_trunc('hour', now()) WHERE user_id = ANY($1::uuid[])`, [users])
  const cleanUp = async () => Number((await db.sql(`SELECT ${clean}() AS n`))[0].n)

  it('end 22 to 23 hours later, at a full hour that says nothing about the minute, in every time zone', async () => {
    for (const zone of ['UTC', 'Asia/Kolkata', 'Asia/Kathmandu']) {
      await db.sql(`DELETE FROM ${table}`)
      const c = await db.pool.connect()
      try {
        await c.query(`BEGIN; SET LOCAL TimeZone = '${zone}'; SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true)`)
        await c.query(call(one))
        expect((await c.query(`SELECT expires_at - now() > interval '22 hours' AS a, expires_at - now() <= interval '23 hours' AS b, extract(epoch FROM expires_at)::bigint % 3600 = 0 AS c FROM ${table}`)).rows).toEqual([{ a: true, b: true, c: true }])
      } finally { await c.query('ROLLBACK'); c.release() }
    }
  })
  it('that have ended are shown to nobody and counted nowhere, also before they are deleted', async () => {
    for (const p of [MEMBER, PEOPLE[0], PEOPLE[1]]) await answer(p)
    await end([MEMBER, PEOPLE[0]])
    expect(await get(MEMBER)).toMatchObject({ open: true, mine: null, answered: 1 })
    expect(await get(PEOPLE[1])).toMatchObject({ mine: one, answered: 1 })
    await db.sql(close)
    expect(await get(PEOPLE[1])).toMatchObject({ open: false, answered: 1, counts: null })
    expect(await answers()).toEqual([])
  })
  it('of which three are left still give totals, of those three only', async () => {
    await answer(MEMBER, two)
    for (const p of PEOPLE.slice(0, 3)) await answer(p)
    await end([MEMBER])
    await db.sql(close)
    expect(await get(MEMBER)).toMatchObject({ answered: 3, counts: totals })
  })
  it('that have ended are deleted by the job, the others stay, and it can run again', async () => {
    for (const p of [MEMBER, PEOPLE[0], PEOPLE[1]]) await answer(p)
    await end([MEMBER, PEOPLE[0]])
    expect(await cleanUp()).toBe(2)
    expect((await answers()).map((a) => a.user_id)).toEqual([PEOPLE[1]])
    expect(await cleanUp()).toBe(0)
  })
  it('can be given again after their end, the same one too, before and after the deletion', async () => {
    for (const cleaned of [false, true]) {
      await answer(MEMBER)
      await end([MEMBER])
      if (cleaned) await cleanUp()
      expect(await answer(MEMBER)).toMatchObject({ mine: one, answered: 1 })
      expect(await cleanUp()).toBe(0)
      expect(await get(MEMBER)).toMatchObject({ mine: one, answered: 1 })
    }
  })
  it('keep their end when the same is sent again; another one starts anew', async () => {
    await answer(MEMBER)
    await db.sql(`UPDATE ${table} SET expires_at = date_trunc('hour', now()) + interval '2 hours'`)
    const [{ e: was }] = await answers()
    await answer(MEMBER)
    expect((await answers())[0].e).toBe(was)
    await answer(MEMBER, two)
    expect(String((await answers())[0].e) > String(was)).toBe(true)
  })
  it('that are given again at this moment are passed over, and the job does not wait', async () => {
    await answer(MEMBER); await answer(PEOPLE[0])
    await end([MEMBER, PEOPLE[0]])
    const s = await Session.start(db, MEMBER)
    await s.run(call(two))
    expect(await cleanUp()).toBe(1)
    await s.end('COMMIT')
    expect(await cleanUp()).toBe(0)
    expect(await get(MEMBER)).toMatchObject({ mine: two, answered: 1 })
  })
  it('that are given again while the job deletes them are saved', async () => {
    await answer(MEMBER)
    await end([MEMBER])
    const [job_, again] = await meet(db, [undefined, `SELECT ${clean}()`], [MEMBER, call(one)])
    expect([job_.error, again.error]).toEqual([undefined, undefined])
    expect(await get(MEMBER)).toMatchObject({ mine: one, answered: 1 })
  })
  it('are counted right when it closes while the job runs, and the other way round', async () => {
    for (const p of [MEMBER, ...PEOPLE.slice(0, 3)]) await answer(p)
    await end([MEMBER])
    const [a, b] = await meet(db, [undefined, `SELECT ${clean}()`], [undefined, close])
    expect([a.error, b.error]).toEqual([undefined, undefined])
    expect(await get(MEMBER)).toMatchObject({ open: false, answered: 3, counts: totals })
    expect(await answers()).toEqual([])
  })
  it('that are being counted do not hold up the job', async () => {
    for (const p of [MEMBER, ...PEOPLE.slice(0, 3)]) await answer(p)
    await end([MEMBER])
    const s = await Session.start(db)
    await s.run(close)
    expect(await cleanUp()).toBe(0)
    await s.end('COMMIT')
    expect(await get(MEMBER)).toMatchObject({ answered: 3, counts: totals })
  })
  it('leave totals of earlier ones alone when they are deleted', async () => {
    for (const p of PEOPLE.slice(0, 3)) await answer(p)
    await db.sql(close)
    const before = [await db.rows('retro_mood_results'), await db.rows('retro_polls'), await db.rows('retros')]
    await cleanUp()
    expect([await db.rows('retro_mood_results'), await db.rows('retro_polls'), await db.rows('retros')]).toEqual(before)
    expect(await get(MEMBER)).toMatchObject({ answered: 3, counts: totals })
  })
  it('have one job, every hour, that nobody else can start', async () => {
    expect(await db.sql('SELECT schedule, command, active FROM cron.job WHERE jobname = $1', [job])).toEqual([{ schedule: '0 * * * *', command: `SELECT public.${clean}()`, active: true }])
    expect(await db.sql(`SELECT r FROM unnest(ARRAY['anon', 'authenticated']) r WHERE has_function_privilege(r, 'public.${clean}()', 'EXECUTE')`)).toEqual([])
  })
})

it('a poll without answers stays open and can be answered and closed as always', async () => {
  const rpc = async (user: string, name: string, args: object) => (await api(db, user).rpc(name, args as never)).data
  await rpc(MEMBER, 'answer_poll', { p_poll_id: POLL, p_choice: 1 })
  await db.sql(`UPDATE retro_poll_answers SET expires_at = now(); SELECT delete_expired_poll_answers()`)
  expect(await rpc(MOD, 'polls_of_retro', { p_retro_id: CUR })).toMatchObject([{ open: true, answered: 0 }])
  for (const p of PEOPLE.slice(0, 3)) await rpc(p, 'answer_poll', { p_poll_id: POLL, p_choice: 2 })
  expect(await rpc(MOD, 'close_poll', { p_poll_id: POLL })).toMatchObject([{ open: false, answered: 3, counts: [0, 3] }])
})
it('an archived lobby does not keep answers either', async () => {
  await api(db, MEMBER).rpc('set_retro_mood', { p_retro_id: OPEN, p_mood: 'sad' })
  await db.patch('retros', OPEN, { archived_at: '2026-01-01T00:00:00Z' })
  await db.sql(`UPDATE retro_moods SET expires_at = now(); SELECT delete_expired_moods()`)
  expect(await db.rows('retro_moods')).toEqual([])
})
