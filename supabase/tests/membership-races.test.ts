/**
 * Migration 074 while a membership ends: requests that are already running, or that wait for
 * a lock, when somebody is removed. Every test holds real transactions open and asks the
 * server who is waiting, so nothing here depends on how fast the machine is.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, CUR, MEMBER, MOD, NEXT, OUTSIDER, reset, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CARD = id(601)
type Outcome = { rows: Record<string, unknown>[]; error?: { code: string; message: string } }

let db: PgReviewDb
let open: Session[] = []
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
afterEach(async () => { for (const s of open) await s.end(); open = [] })
beforeEach(async () => {
  await reset(db)
  // CUR: moderated by MOD, who is not there. NEXT: moderated by MEMBER.
  await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, content: 'c', column_name: 'x', author_id: MOD }])
  await db.patch('retros', CUR, { phase: 'vote' })
  await db.patch('retros', NEXT, { phase: 'vote' })
})

/** One connection with one open transaction. */
class Session {
  private constructor(private c: Awaited<ReturnType<PgReviewDb['pool']['connect']>>, readonly pid: number) {}
  static async start(user?: string) {
    const c = await db.pool.connect()
    const s = new Session(c, (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number)
    open.push(s)
    await c.query(user ? 'BEGIN; SET LOCAL ROLE authenticated' : 'BEGIN')
    if (user) await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
    return s
  }
  run = (sql: string): Promise<Outcome> => this.c.query(sql).then(({ rows }) => ({ rows }), (e) => ({ rows: [], error: { code: e.code, message: e.message } }))
  commit = () => this.run('COMMIT')
  async end() { if (!this.c) return; await this.run('ROLLBACK'); this.c.release(); this.c = undefined as never }
  /** Until the server says that this session waits for a lock. */
  async waits() {
    for (let i = 0; i < 200; i++) {
      if ((await db.sql(`SELECT 1 AS x FROM pg_stat_activity WHERE pid = ${this.pid} AND wait_event_type = 'Lock'`)).length) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('it does not wait')
  }
}
/** A request that sends one statement and commits, as the API does. */
async function request(user: string, sql: string) {
  const s = await Session.start(user)
  return { s, done: s.run(sql).then(async (r) => { await s.run(r.error ? 'ROLLBACK' : 'COMMIT'); return r }) }
}
const REMOVE = `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${MEMBER}'`
const CLAIM = (r = CUR) => `SELECT claim_moderator('${r}')`
const HAND = (r: string, to: string) => `SELECT transfer_moderator('${r}', '${to}')`
const TOUCH = (r = CUR) => `SELECT touch_participant('${r}')`
const invitation = (by: string, n: number) => `INSERT INTO invite_links (team_id, token, created_by, expires_at) VALUES ('${TEAM}', '${String(n).padStart(64, '0')}', '${by}', clock_timestamp() + interval '24 hours')`
const JOIN = (n: number) => `SELECT join_team_via_invite('${String(n).padStart(64, '0')}')`
const vote = async (user = MEMBER) => `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${CARD}', '${(await db.rows('retro_participants')).find((p) => p.retro_id === CUR && p.user_id === user)!.id}')`

const isMember = async (user = MEMBER) => (await db.rows('team_members')).some((m) => m.team_id === TEAM && m.user_id === user)
const moderator = async (r = CUR) => (await db.rows('retros')).find((x) => x.id === r)!.moderator_id
const present = async () => (await db.rows('retro_presence')).map((p) => p.user_id)
const claims = async (user: string, r: string) => (await api(db, user).rpc('claim_moderator', { p_retro_id: r })).error

describe('CR-01: a request that is running while a membership ends', () => {
  it('claim: the removal is complete while the claim waits for the retro', async () => {
    const other = await Session.start()
    await other.run(`UPDATE retros SET name = 'busy' WHERE id = '${CUR}'`)
    const claim = await request(MEMBER, CLAIM())
    await claim.s.waits()
    expect((await (await request(MOD, REMOVE)).done).error).toBeUndefined() // does not wait for the claim
    await other.commit()
    expect((await claim.done).error?.message).toBe('Not a participant')
    expect([await isMember(), await moderator()]).toEqual([false, MOD])
  })
  it('claim: the removal is being saved', async () => {
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const claim = await request(MEMBER, CLAIM())
    await claim.s.waits()
    await removal.commit()
    expect((await claim.done).error?.message).toBe('Not a participant')
    expect(await moderator()).toBe(MOD)
  })
  it('claim first: the removal waits for it, and somebody else can take over at once', async () => {
    const claim = await Session.start(MEMBER)
    expect((await claim.run(`${TOUCH()}; ${CLAIM()}`)).error).toBeUndefined()
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    await claim.commit()
    expect((await removal.done).error).toBeUndefined()
    expect([await isMember(), await moderator(), await present()]).toEqual([false, MEMBER, []])
    expect((await api(db, MEMBER).rpc('transfer_moderator', { p_retro_id: CUR, p_new_user_id: MOD })).error?.message).toBe('Not authorized')
    expect(await claims(MOD, CUR)).toBeNull()
    expect(await moderator()).toBe(MOD)
  })

  it('transfer to somebody whose removal is being saved', async () => {
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const transfer = await request(MOD, HAND(CUR, MEMBER))
    await transfer.s.waits()
    await removal.commit()
    expect((await transfer.done).error?.message).toBe('User is not a retro participant')
    expect(await moderator()).toBe(MOD)
  })
  it('transfer by a moderator whose removal is being saved', async () => {
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const transfer = await request(MEMBER, HAND(NEXT, MOD))
    await transfer.s.waits()
    await removal.commit()
    expect((await transfer.done).error?.message).toBe('Not authorized')
    expect(await moderator(NEXT)).toBe(MEMBER)
    expect(await claims(MOD, NEXT)).toBeNull()
  })
  it.each([['by', MEMBER, NEXT, MOD, 'Not authorized'], ['to', MOD, CUR, MEMBER, 'User is not a retro participant']])('transfer %s somebody whose removal is complete while it waits for the retro', async (_how, by, r, to, message) => {
    const other = await Session.start()
    await other.run(`UPDATE retros SET name = 'busy' WHERE id = '${r}'`)
    const transfer = await request(by, HAND(r, to))
    await transfer.s.waits()
    expect((await (await request(MOD, REMOVE)).done).error).toBeUndefined()
    await other.commit()
    expect((await transfer.done).error?.message).toBe(message)
  })
  it('transfer first: the removal waits, and somebody else can take over at once', async () => {
    await api(db, MEMBER).rpc('touch_participant', { p_retro_id: CUR })
    const transfer = await Session.start(MOD)
    expect((await transfer.run(HAND(CUR, MEMBER))).error).toBeUndefined()
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    await transfer.commit()
    expect((await removal.done).error).toBeUndefined()
    expect(await claims(MOD, CUR)).toBeNull()
    expect(await moderator()).toBe(MOD)
  })

  it.each([['had reported before', true], ['had not', false]])('heartbeat of a moderator whose removal is being saved, and who %s: nobody is kept out', async (_how, before) => {
    if (before) await api(db, MEMBER).rpc('touch_participant', { p_retro_id: NEXT })
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const beat = await request(MEMBER, TOUCH(NEXT))
    await beat.s.waits()
    await removal.commit()
    expect((await beat.done).error).toBeUndefined()
    expect(await present()).toEqual([])
    expect(await claims(MOD, NEXT)).toBeNull()
  })
  it('heartbeat first: the removal waits and takes it back', async () => {
    const beat = await Session.start(MEMBER)
    await beat.run(TOUCH(NEXT))
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    await beat.commit()
    await removal.done
    expect(await present()).toEqual([])
    expect(await claims(MOD, NEXT)).toBeNull()
  })

  it('vote: the removal is complete while the vote waits for the retro', async () => {
    const other = await Session.start()
    await other.run(`UPDATE retros SET name = 'busy' WHERE id = '${CUR}'`)
    const cast = await request(MEMBER, await vote())
    await cast.s.waits()
    expect((await (await request(MOD, REMOVE)).done).error).toBeUndefined()
    await other.commit()
    expect((await cast.done).error?.code).toBe('42501')
    expect(await db.rows('retro_votes')).toEqual([])
  })
  it.each(['cast', 'taken back'])('vote: the removal is being saved while it is %s', async (what) => {
    if (what === 'taken back') await db.sql(await vote())
    const before = await db.rows('retro_votes')
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const request_ = await request(MEMBER, what === 'cast' ? await vote() : 'DELETE FROM retro_votes')
    await request_.s.waits()
    await removal.commit()
    expect((await request_.done).error?.code).toBe('42501')
    expect(await db.rows('retro_votes')).toEqual(before)
  })
  it('vote first: it counts, and the removal follows', async () => {
    const cast = await Session.start(MEMBER)
    expect((await cast.run(await vote())).error).toBeUndefined()
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    await cast.commit()
    await removal.done
    expect([(await db.rows('retro_votes')).length, await isMember()]).toEqual([1, false])
  })

  it('a removal that waits blocks nobody else, and does not end in a deadlock', async () => {
    // Not their first report: that one also holds the retro, through the foreign key.
    await api(db, MEMBER).rpc('touch_participant', { p_retro_id: CUR })
    const beat = await Session.start(MEMBER)
    await beat.run(TOUCH())
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    // Both ask for the membership the removal is waiting for, one of them while it holds the retro.
    const transfer = await Session.start(MOD)
    expect((await transfer.run(HAND(CUR, MEMBER))).error).toBeUndefined()
    expect((await (await request(MEMBER, TOUCH(NEXT))).done).error).toBeUndefined()
    await transfer.commit()
    await beat.commit()
    expect((await removal.done).error).toBeUndefined()
    expect(await present()).toEqual([])
    expect(await claims(MOD, CUR)).toBeNull()
  })
  it('all of them at once, 25 times: no deadlock, and never a moderator nobody can replace', async () => {
    for (let i = 0; i < 25; i++) {
      await db.sql(`DELETE FROM retro_presence; DELETE FROM retro_votes; UPDATE retros SET moderator_id = CASE WHEN id = '${CUR}' THEN '${MOD}' ELSE '${MEMBER}' END::uuid WHERE id IN ('${CUR}', '${NEXT}');
        DELETE FROM team_departures; INSERT INTO team_members (team_id, user_id) VALUES ('${TEAM}', '${MEMBER}') ON CONFLICT DO NOTHING`)
      const all = await Promise.all([
        request(MEMBER, CLAIM()), request(MEMBER, TOUCH(NEXT)), request(MOD, HAND(CUR, MEMBER)), i % 2 ? request(MOD, REMOVE) : request(MEMBER, REMOVE),
        request(MEMBER, await vote()), request(MEMBER, HAND(NEXT, MOD)), request(MEMBER, TOUCH()),
      ])
      const results = await Promise.all(all.map((r) => r.done))
      for (const s of open) await s.end()
      open = []
      expect(results.map((r) => r.error?.code).filter((c) => c && !['P0001', '42501'].includes(c))).toEqual([])
      expect([await isMember(), await present()]).toEqual([false, []])
      for (const r of [CUR, NEXT]) { expect(await claims(MOD, r)).toBeNull(); expect(await moderator(r)).toBe(MOD) }
    }
  })
})

describe('CR-02: the time of an invitation and of a removal', () => {
  it('somebody whose removal is being saved cannot invite themselves back', async () => {
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const own = await request(MEMBER, invitation(MEMBER, 1))
    await own.s.waits()
    await removal.commit()
    expect((await own.done).error?.code).toBe('42501')
    expect((await (await request(MEMBER, JOIN(1))).done).error?.message).toBe('Invalid or expired invite token')
    expect(await isMember()).toBe(false)
  })
  it('an invitation they created just before does not work either: the removal waits for it', async () => {
    const own = await Session.start(MEMBER)
    expect((await own.run(invitation(MEMBER, 1))).error).toBeUndefined()
    const removal = await request(MOD, REMOVE)
    await removal.s.waits()
    await own.commit()
    await removal.done
    expect((await (await request(MEMBER, JOIN(1))).done).error?.message).toBe('Invalid or expired invite token')
    expect((await (await request(OUTSIDER, JOIN(1))).done).error).toBeUndefined() // for others it is valid
  })
  it('an invitation made after the removal works, also when its transaction started before', async () => {
    const owner = await Session.start(MOD)
    await owner.run('SELECT 1')
    expect((await (await request(MOD, REMOVE)).done).error).toBeUndefined()
    expect((await owner.run(invitation(MOD, 1))).error).toBeUndefined()
    await owner.commit()
    expect((await (await request(MEMBER, JOIN(1))).done).error).toBeUndefined()
    expect(await isMember()).toBe(true)
  })
  it('an invitation made before the removal does not, also when the removal started first or it is saved last', async () => {
    const removal = await Session.start(MOD)
    await removal.run('SELECT 1')
    expect((await (await request(MOD, invitation(MOD, 1))).done).error).toBeUndefined()
    const late = await Session.start(MOD)
    await late.run(invitation(MOD, 2))
    await removal.run(REMOVE)
    await removal.commit()
    await late.commit()
    for (const n of [1, 2]) expect((await (await request(MEMBER, JOIN(n))).done).error?.message).toBe('Invalid or expired invite token')
    expect(await isMember()).toBe(false)
  })
  it('accepting works when the invitation is newer than the transaction that accepts it', async () => {
    await (await request(MOD, REMOVE)).done
    const accept = await Session.start(MEMBER)
    await accept.run('SELECT 1')
    await (await request(MOD, invitation(MOD, 1))).done
    expect((await accept.run(`SELECT invite_team_name('${'1'.padStart(64, '0')}') AS name`)).rows).toEqual([{ name: 'T' }])
    expect((await accept.run(JOIN(1))).error).toBeUndefined()
    await accept.commit()
    expect(await isMember()).toBe(true)
  })
  it('accepting an older invitation while the removal is being saved: it waits and is refused', async () => {
    await (await request(MOD, invitation(MOD, 1))).done
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const accept = await request(MEMBER, JOIN(1))
    await accept.s.waits()
    await removal.commit()
    expect((await accept.done).error?.message).toBe('Invalid or expired invite token')
    expect(await isMember()).toBe(false)
  })
  it('an invitation that ends while accepting it waits is refused', async () => {
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    await db.sql(`INSERT INTO invite_links (team_id, token, created_by, created_at, expires_at) VALUES ('${TEAM}', 'short', '${MOD}', clock_timestamp(), clock_timestamp() + interval '1500 milliseconds')`)
    const accept = await request(MEMBER, `SELECT join_team_via_invite('short')`)
    await accept.s.waits()
    await db.sql('SELECT pg_sleep(1.6)')
    await removal.commit()
    expect((await accept.done).error?.message).toBe('Invalid or expired invite token')
    expect(await isMember()).toBe(false)
  })
  it('removed, invited, back and removed again, with the second removal being saved: the invitation is used up', async () => {
    await (await request(MOD, REMOVE)).done
    await (await request(MOD, invitation(MOD, 1))).done
    expect((await (await request(MEMBER, JOIN(1))).done).error).toBeUndefined()
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const again = await request(MEMBER, JOIN(1))
    await again.s.waits()
    await removal.commit()
    expect((await again.done).error?.message).toBe('Invalid or expired invite token')
    await (await request(MOD, invitation(MOD, 2))).done
    expect((await (await request(MEMBER, JOIN(2))).done).error).toBeUndefined()
  })
})

describe('after rollback_074', () => {
  const file = (path: string) => db.pool.query(readFileSync(resolve(import.meta.dirname, '..', path), 'utf8'))
  beforeAll(() => file('operations/rollback_074_membership.sql'))
  afterAll(async () => {
    await file('migrations/074_membership_decides.sql')
    // Each brings back its version of what a later one replaced, so the later ones follow.
    await file('migrations/075_closed_retros_stay_closed.sql')
    await file('migrations/083_looking_back_leaves_no_trace.sql')
    await file('migrations/090_lobby_stories.sql')
  })

  it.each([
    ['claim', CLAIM(), 'Not a participant'], ['transfer', HAND(NEXT, MOD), 'Not authorized'], ['heartbeat', TOUCH(NEXT), undefined], ['vote', '', 'Voting is not open right now'],
  ])('%s still waits for a removal, and nobody is kept out', async (what, sql, message) => {
    const statement = what === 'vote' ? await vote() : sql
    const removal = await Session.start(MOD)
    await removal.run(REMOVE)
    const late = await request(MEMBER, statement)
    await late.s.waits()
    await removal.commit()
    expect((await late.done).error?.message).toBe(message)
    expect([await present(), await db.rows('retro_votes')]).toEqual([[], []])
    for (const r of [CUR, NEXT]) expect(await claims(MOD, r)).toBeNull()
  })
})
