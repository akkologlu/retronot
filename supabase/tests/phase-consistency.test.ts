/**
 * RN-011 and RN-012 where only the database can answer: requests that run at
 * the same time, and requests that go around the application. Only on the
 * history production has: the rules of 029 alone refuse every direct change of
 * a retro (RN-031). "guard" tests hold already and must keep holding.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { adjustPhaseTimer, advancePhase, goToPreviousPhase, setDiscussionCard } from '@/app/actions/retro'
import { A, api, B, C, CUR, MEMBER, MOD, OUTSIDER, reset, review, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const START = new Date('2026-01-01T10:00:00Z')
const CARD = '00000000-0000-4000-8000-000000000070'
const decided = review({ [A]: 'done', [B]: 'done', [C]: 'done' })

describe('participants and phases', () => {
  let db: PgReviewDb
  beforeAll(async () => { h.db = db = await createReviewDb('review_062') })
  afterAll(() => db.pool.end())
  beforeEach(async () => {
    await reset(db)
    await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, content: 'card', column_name: 'x', author_id: MOD }])
    await db.patch('retros', CUR, { phase: 'write', config: decided, phase_started_at: START })
  })
  const row = async (id = CUR) => {
    const found = (await db.rows('retros')).find((r) => r.id === id)!
    return { ...found, phase_started_at: new Date(found.phase_started_at as string) } as Record<string, unknown>
  }
  const direct = (user: string, values: object, id = CUR) => api(db, user).from('retros').update(values).eq('id', id)
  const rpc = (user: string, fn: string, args: object = {}) => api(db, user).rpc(fn, { p_retro_id: CUR, ...args })

  /** `first` holds the retro's row in an open transaction while `second` starts; then `first` commits. */
  async function overlapping<T>(user: string, first: string, second: () => PromiseLike<T>) {
    const c = await db.pool.connect()
    try {
      await c.query('BEGIN; SET LOCAL ROLE authenticated')
      await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
      await c.query(first)
      let done = false
      const answer = Promise.resolve(second()).finally(() => { done = true })
      await new Promise((r) => setTimeout(r, 200))
      expect(done).toBe(false) // it really waits for the row
      await c.query('COMMIT')
      return await answer
    } catch (e) {
      await c.query('ROLLBACK')
      throw e
    } finally { c.release() }
  }
  const handover = `SELECT public.transfer_moderator('${CUR}', '${MEMBER}')`

  describe('at the same time', () => {
    it('guard: an old moderator cannot move the phase once a handover commits', async () => {
      const { error } = await overlapping(MOD, handover, () => direct(MOD, { phase: 'group' }))
      expect(error?.message).toMatch(/Only the moderator/)
      expect(await row()).toMatchObject({ phase: 'write', moderator_id: MEMBER })
    })
    it('guard: a handover after the move keeps both', async () => {
      const { error } = await overlapping(MOD, `UPDATE retros SET phase = 'group' WHERE id = '${CUR}'`, () => rpc(MOD, 'transfer_moderator', { p_new_user_id: MEMBER }))
      expect(error).toBeNull()
      expect(await row()).toMatchObject({ phase: 'group', moderator_id: MEMBER })
    })
    it('guard: advancing twice at once, for real, moves one phase', async () => {
      db.user = MOD
      await Promise.all(Array.from({ length: 6 }, () => advancePhase(CUR, 'write')))
      expect((await row()).phase).toBe('group')
    })
    it('forward and back at once: one takes effect, and only that one reports it', async () => {
      db.user = MOD
      db.gate({ op: 'select', table: 'retros' }, 2)
      const [forward, back] = await Promise.all([advancePhase(CUR, 'write'), goToPreviousPhase(CUR, 'write')]) as Record<string, unknown>[]
      expect([forward.nextPhase, back.previousPhase].filter(Boolean)).toEqual([(await row()).phase])
    })
    it('the application: one move of six says that it moved the retro', async () => {
      db.user = MOD
      const { phase_started_at: start } = (await db.rows('retros')).find((r) => r.id === CUR)!
      db.gate({ op: 'select', table: 'retros' }, 6)
      const answers = await Promise.all(Array.from({ length: 6 }, () => advancePhase(CUR, 'write', new Date(start as string).toISOString())))
      expect(answers.filter((a) => 'nextPhase' in a)).toHaveLength(1)
      expect(answers.filter((a) => 'stale' in a)).toHaveLength(5)
    })
    it('the application: a request of an earlier visit changes nothing, also when the visit changes in between', async () => {
      db.user = MOD
      const later = '2026-01-01T10:20:00.123456+00:00'
      await db.patch('retros', CUR, { phase_started_at: later })
      expect(await advancePhase(CUR, 'write', START.toISOString())).toEqual({ success: true, stale: true })
      expect(await adjustPhaseTimer(CUR, 5, START.toISOString())).toEqual({ error: expect.any(String) })
      db.before({ op: 'update', table: 'retros' }, () => db.patch('retros', CUR, { phase_started_at: '2026-01-01T10:20:00.123457+00:00' }))
      expect(await goToPreviousPhase(CUR, 'write')).toEqual({ success: true, stale: true })
      expect((await row()).phase).toBe('write')
      // The current visit, whose start has more digits than JavaScript keeps.
      expect(await goToPreviousPhase(CUR, 'write', later)).toEqual({ success: true, previousPhase: 'review' })
    })
    it('the application: a retro without a start or a named moderator moves as before', async () => {
      db.user = MOD
      await db.patch('retros', CUR, { phase_started_at: null, moderator_id: null })
      expect(await advancePhase(CUR, 'write', null)).toEqual({ success: true, nextPhase: 'group' })
    })
    it('the application: neither timer nor discussion card after a handover in between', async () => {
      db.user = MOD
      const hand = () => rpc(MOD, 'transfer_moderator', { p_new_user_id: MEMBER }).then(() => {})
      db.before({ op: 'update', table: 'retros' }, hand)
      const timer = await adjustPhaseTimer(CUR, 5)
      await db.patch('retros', CUR, { phase: 'discuss', moderator_id: MOD })
      db.before({ op: 'update', table: 'retros' }, hand)
      expect([timer, await setDiscussionCard(CUR, CARD)]).toEqual([{ error: expect.any(String) }, { error: expect.any(String) }])
    })
  })

  describe('around the application', () => {
    it('guard: a member who does not moderate cannot change the phase, an outsider nothing at all', async () => {
      expect((await direct(MEMBER, { phase: 'group' })).error?.message).toMatch(/Only the moderator/)
      await direct(OUTSIDER, { phase: 'group', phase_started_at: null })
      expect(await row()).toMatchObject({ phase: 'write', phase_started_at: START })
    })
    it('guard: every step the application makes is allowed', async () => {
      for (const to of ['group', 'vote', 'discuss', 'vote', 'group', 'write', 'review', 'write', 'group', 'vote', 'discuss', 'summary'])
        expect([to, (await direct(MOD, { phase: to })).error]).toEqual([to, null])
    })
    it('guard: the creator archives a retro that somebody else moderates', async () => {
      await db.patch('retros', CUR, { moderator_id: MEMBER })
      expect((await direct(MOD, { archived_at: START })).error).toBeNull()
    })
  })

  describe('heartbeats and the moderator role', () => {
    it('guard: nobody takes over from a moderator who is there; anybody taking part may once they are gone', async () => {
      await rpc(MOD, 'touch_participant')
      expect((await rpc(MEMBER, 'claim_moderator')).error?.message).toMatch(/already active/)
      await rpc(MOD, 'mark_participant_away')
      expect((await rpc(OUTSIDER, 'claim_moderator')).error?.message).toMatch(/Not a participant/)
      expect((await rpc(MEMBER, 'claim_moderator')).error).toBeNull()
      expect((await row()).moderator_id).toBe(MEMBER)
    })
    it('guard: a heartbeat older than 90 seconds does not count (a crashed browser)', async () => {
      await rpc(MOD, 'touch_participant')
      await db.sql(`UPDATE retro_presence SET last_seen_at = now() - interval '91 seconds'`)
      expect((await rpc(MEMBER, 'claim_moderator')).error).toBeNull()
    })
    it('guard: of two claims at once, the second finds a moderator or changes nothing twice', async () => {
      await db.seed('team_members', [{ team_id: TEAM, user_id: OUTSIDER }])
      await db.seed('retro_participants', [{ retro_id: CUR, user_id: OUTSIDER }])
      for (const user of [MEMBER, OUTSIDER]) await rpc(user, 'touch_participant')
      const answers = await Promise.all([MEMBER, OUTSIDER].map((user) => rpc(user, 'claim_moderator')))
      expect(answers.filter((a) => a.error === null)).toHaveLength(1)
    })
  })
})
