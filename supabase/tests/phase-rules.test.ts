/**
 * PR 7B: what the database must refuse by itself, because these requests go
 * around the application. EXPECTED TO FAIL until migration 068: the tests
 * describe the wanted rules, not what the database does today.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A, api, B, C, CUR, MEMBER, MOD, PREV, reset, review } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const START = new Date('2026-01-01T10:00:00Z')
const CARD = '00000000-0000-4000-8000-000000000070'
const decided = review({ [A]: 'done', [B]: 'done', [C]: 'done' })

describe('phase rules in the database', () => {
  let db: PgReviewDb
  beforeAll(async () => { db = await createReviewDb('review_062') })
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

  // No change of the application can make these pass: the requests do not go through it.
  describe('direct requests that only a migration can refuse', () => {
    it.each([
      ['the start of the phase', { phase_started_at: '2020-01-01T00:00:00+00:00' }],
      ['the timer', { config: { ...decided, phaseTimers: { write: 1 } } }],
      ['the vote limit', { config: { ...decided, voteLimit: 99 } }],
      ['the card under discussion', { current_discussion_card_id: CARD }],
    ])('a member who does not moderate cannot change %s', async (_what, values) => {
      const { error } = await direct(MEMBER, values)
      expect(error?.code).toBe('42501')
      const now = await row()
      expect(now).toMatchObject({ config: decided, phase_started_at: START, current_discussion_card_id: null })
    })
    it.each([['write', 'vote'], ['write', 'summary'], ['vote', 'write'], ['summary', 'discuss'], ['summary', 'write']])(
      'not even the moderator goes from %s to %s', async (from, to) => {
        await db.patch('retros', CUR, { phase: from })
        const { error } = await direct(MOD, { phase: to })
        expect(error?.code).toBe('42501')
        expect((await row()).phase).toBe(from)
      })
    it.each(['write', 'group', 'discuss', 'summary'])('no vote is accepted in the phase "%s"', async (phase) => {
      const me = (await db.rows('retro_participants')).find((p) => p.retro_id === CUR && p.user_id === MEMBER)!.id
      const vote = () => api(db, MEMBER).from('retro_votes').insert({ retro_id: CUR, card_id: CARD, participant_id: me })
      await db.patch('retros', CUR, { phase: 'vote' })
      expect((await vote()).error).toBeNull()
      await db.patch('retros', CUR, { phase })
      expect((await vote()).error).not.toBeNull()
    })
    it('a timer change waiting behind a handover is refused', async () => {
      const { error } = await overlapping(MOD, handover, () => direct(MOD, { config: { ...decided, phaseTimers: { write: 9 } } }))
      expect(error).not.toBeNull()
      expect((await row()).config).toEqual(decided)
    })
    it('nobody takes over a finished retro', async () => {
      const { error } = await rpc(MEMBER, 'claim_moderator', { p_retro_id: PREV })
      expect(error).not.toBeNull() // not a participant there
      await db.patch('retros', CUR, { phase: 'summary' })
      expect((await rpc(MEMBER, 'claim_moderator')).error).not.toBeNull()
      expect((await row()).moderator_id).toBe(MOD)
    })
  })
})
