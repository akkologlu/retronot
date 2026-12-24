/** Private live channels (073): who may listen to and send to the channel of a retro, asked the way Realtime asks. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CUR, FOREIGN, MEMBER, MOD, OPEN, OUTSIDER, reset, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const M073 = read('migrations/073_private_retro_channels.sql')
const UNDO = read('operations/rollback_073_private_channels.sql')
const PREFLIGHT = read('checks/988_private_channels_preflight.sql')
const READINESS = read('checks/995_verify_production_readiness.sql')
const withoutTransaction = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, '')
const NOTHING = { listen: false, broadcast: false, presence: false }
const EVERYTHING = { listen: true, broadcast: true, presence: true }

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(() => reset(db))

type Sql = (text: string, values?: unknown[]) => Promise<Record<string, unknown>[]>
type Ask = (user: string | null, topic: string) => Promise<typeof NOTHING>
/** In a transaction that is rolled back. `ask` does what Realtime does when somebody joins. */
async function scenario(fn: (t: { sql: Sql; ask: Ask }) => Promise<void>) {
  const c = await db.pool.connect()
  const sql: Sql = async (text, values) => (await c.query(text, values)).rows
  const ask: Ask = async (user, topic) => {
    await sql('SAVEPOINT s')
    await sql(`INSERT INTO realtime.messages (topic, extension) VALUES ($1, 'broadcast'), ($1, 'presence')`, [topic])
    await sql(`SELECT set_config('realtime.topic', $1, true), set_config('request.jwt.claims', $2, true)`, [topic, user ? JSON.stringify({ sub: user }) : ''])
    await sql(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
    const listen = (await sql('SELECT extension FROM realtime.messages WHERE topic = $1', [topic])).length === 2
    const send = async (extension: string) => {
      await sql('SAVEPOINT m')
      try {
        await sql('INSERT INTO realtime.messages (topic, extension) VALUES ($1, $2)', [topic, extension])
        return true
      } catch (e) {
        expect((e as { code: string }).code).toBe('42501')
        await sql('ROLLBACK TO SAVEPOINT m')
        return false
      }
    }
    const answer = { listen, broadcast: await send('broadcast'), presence: await send('presence') }
    await sql('RESET ROLE')
    await sql('ROLLBACK TO SAVEPOINT s')
    return answer
  }
  try {
    await sql('BEGIN')
    await fn({ sql, ask })
  } finally {
    await sql('ROLLBACK')
    c.release()
  }
}

describe('who may use the channel of a retro', () => {
  it('its participants, also when one of them moderates', () => scenario(async ({ ask }) => {
    expect(await ask(MOD, `retro:${CUR}`)).toEqual(EVERYTHING)
    expect(await ask(MEMBER, `retro:${CUR}`)).toEqual(EVERYTHING)
  }))

  it('nobody else, not even who knows the address', () => scenario(async ({ ask }) => {
    expect(await ask(OUTSIDER, `retro:${CUR}`)).toEqual(NOTHING)
    expect(await ask(null, `retro:${CUR}`)).toEqual(NOTHING)
    expect(await ask(MOD, `retro:${FOREIGN}`)).toEqual(NOTHING)
  }))

  it('a member of the team only once they have joined', () => scenario(async ({ sql, ask }) => {
    expect(await ask(MEMBER, `retro:${OPEN}`)).toEqual(NOTHING)
    await sql('INSERT INTO retro_participants (retro_id, user_id) VALUES ($1, $2)', [OPEN, MEMBER])
    expect(await ask(MEMBER, `retro:${OPEN}`)).toEqual(EVERYTHING)
  }))

  it('somebody who follows the link of a retro, once they have joined', () => scenario(async ({ sql, ask }) => {
    await sql(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: OUTSIDER })])
    await sql('SET LOCAL ROLE authenticated')
    await sql('SELECT public.join_team_via_retro($1)', [CUR])
    await sql('INSERT INTO retro_participants (retro_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [CUR, OUTSIDER])
    await sql('RESET ROLE')
    expect(await ask(OUTSIDER, `retro:${CUR}`)).toEqual(EVERYTHING)
  }))

  it('nobody who was removed from the team, or left it', () => scenario(async ({ sql, ask }) => {
    await sql('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [TEAM, MEMBER])
    expect(await ask(MEMBER, `retro:${CUR}`)).toEqual(NOTHING)
    expect(await ask(MOD, `retro:${CUR}`)).toEqual(EVERYTHING)
  }))

  it('whoever moderates: a handover changes nothing about the channel', () => scenario(async ({ sql, ask }) => {
    await sql('UPDATE retros SET moderator_id = $2 WHERE id = $1', [CUR, MEMBER])
    expect(await ask(MOD, `retro:${CUR}`)).toEqual(EVERYTHING)
    expect(await ask(MEMBER, `retro:${CUR}`)).toEqual(EVERYTHING)
  }))

  it('and only that channel: no other name lets a participant in', () => scenario(async ({ ask }) => {
    for (const topic of ['', 'retro:', CUR, `x${`retro:${CUR}`}`, `retro:${CUR}:other`, `retro:${CUR}\n`, `RETRO:${CUR}`, `retro:${CUR}'`, 'retro:%', 'retro:not-an-id'])
      expect(await ask(MOD, topic), topic).toEqual(NOTHING)
  }))

  it('guests of old retros, who have no account, give nobody access', () => scenario(async ({ sql, ask }) => {
    await sql('INSERT INTO retro_participants (retro_id, user_id) VALUES ($1, NULL)', [CUR])
    expect(await ask(null, `retro:${CUR}`)).toEqual(NOTHING)
    expect(await ask(OUTSIDER, `retro:${CUR}`)).toEqual(NOTHING)
  }))

  it('other kinds of messages are not allowed, and none can be changed or deleted', () => scenario(async ({ sql }) => {
    await sql(`INSERT INTO realtime.messages (topic, extension) VALUES ($1, 'broadcast')`, [`retro:${CUR}`])
    await sql(`SELECT set_config('realtime.topic', $1, true), set_config('request.jwt.claims', $2, true)`, [`retro:${CUR}`, JSON.stringify({ sub: MOD })])
    await sql('SET LOCAL ROLE authenticated')
    expect(await sql(`UPDATE realtime.messages SET event = 'x' RETURNING id`)).toEqual([])
    await expect(sql(`INSERT INTO realtime.messages (topic, extension) VALUES ($1, 'postgres_changes')`, [`retro:${CUR}`])).rejects.toMatchObject({ code: '42501' })
  }))
})

describe('the scripts', () => {
  const others = `
    SELECT 'p' AS k, schemaname || tablename || policyname || coalesce(qual, '') || coalesce(with_check, '') AS v FROM pg_policies WHERE schemaname <> 'realtime'
    UNION ALL SELECT 'f', oid::regprocedure || md5(prosrc) || coalesce(proacl::text, '') FROM pg_proc WHERE pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'c', oid::regclass || coalesce(relacl::text, '') || relrowsecurity FROM pg_class WHERE relnamespace IN ('public'::regnamespace, 'realtime'::regnamespace)
    UNION ALL SELECT 'r', schemaname || tablename FROM pg_publication_tables ORDER BY 1, 2`

  it('073 can be repeated and undone, touches nothing else, and the checks agree', () => scenario(async ({ sql, ask }) => {
    const verdict = async () => (await sql(PREFLIGHT))[0].status
    const readiness = async () => Object.fromEntries((await sql(READINESS)).map((r) => [r.check_id, r.status]))
    const [before, ready] = [await sql(others), await readiness()]
    expect([await verdict(), ready['POL-13']]).toEqual(['IN PLACE', 'PASS'])
    await sql(withoutTransaction(M073))
    expect(await verdict()).toBe('IN PLACE')

    await sql(withoutTransaction(UNDO))
    await sql(withoutTransaction(UNDO))
    expect(await verdict()).toBe('GO')
    expect(await readiness()).toEqual({ ...ready, 'POL-13': 'FAIL', 'SUM-00': 'FAIL' })
    expect(await ask(MOD, `retro:${CUR}`)).toEqual(NOTHING) // refused, not open to everybody
    expect(await sql(others)).toEqual(before)

    await sql(withoutTransaction(M073))
    expect(await verdict()).toBe('IN PLACE')
    expect(await readiness()).toEqual(ready)
    expect(await sql(others)).toEqual(before)
  }))

  it('a rule that was changed is found and repaired', () => scenario(async ({ sql, ask }) => {
    for (const change of [
      'ALTER POLICY "Participants can listen to their retro" ON realtime.messages USING (true)',
      'ALTER POLICY "Participants can send to their retro" ON realtime.messages TO public',
      'DROP POLICY "Participants can send to their retro" ON realtime.messages',
    ]) {
      await sql(change)
      expect((await sql(PREFLIGHT))[0].status, change).toBe('LOOK')
      expect((await sql(READINESS)).find((r) => r.check_id === 'POL-13')!.status).toBe('FAIL')
      await sql(withoutTransaction(M073))
      expect((await sql(PREFLIGHT))[0].status).toBe('IN PLACE')
    }
    expect(await ask(OUTSIDER, `retro:${CUR}`)).toEqual(NOTHING)
  }))

  it('stops before changing anything when another rule would let more people in', () => scenario(async ({ sql }) => {
    await sql(withoutTransaction(UNDO))
    await sql('CREATE POLICY "everybody" ON realtime.messages FOR SELECT TO authenticated USING (true)')
    expect((await sql(PREFLIGHT))[0].status).toBe('STOP')
    await sql('SAVEPOINT x')
    await expect(sql(withoutTransaction(M073))).rejects.toThrow(/Nothing was changed.*everybody/)
    await sql('ROLLBACK TO SAVEPOINT x')
    await sql('DROP POLICY "everybody" ON realtime.messages')
    await sql('ALTER TABLE realtime.messages DISABLE ROW LEVEL SECURITY')
    expect((await sql(PREFLIGHT))[0].status).toBe('STOP')
    await sql('SAVEPOINT x')
    await expect(sql(withoutTransaction(M073))).rejects.toThrow(/row level security is off/)
    await sql('ROLLBACK TO SAVEPOINT x')
  }))

  it('without 064 it stops and changes nothing', async () => {
    const old = await createReviewDb('baseline_062')
    try {
      expect((await old.sql(PREFLIGHT))[0].status).toBe('STOP')
      await expect(old.sql(M073)).rejects.toThrow(/Nothing was changed/)
      expect(await old.sql(`SELECT 1 FROM pg_policy WHERE polrelid = 'realtime.messages'::regclass`)).toEqual([])
    } finally { await old.pool.end() }
  })
})
