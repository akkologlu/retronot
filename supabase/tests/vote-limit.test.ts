/**
 * Migration 068: the vote limit and the end of voting when requests really run
 * at the same time. Every request has a connection of its own.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, CUR, MEMBER, MOD, NEXT, reset, settings, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const LIMIT = settings.voteLimit
const [CARD, OTHER] = ['00000000-0000-4000-8000-000000000070', '00000000-0000-4000-8000-000000000071']
const person = (n: number) => `00000000-0000-4000-8000-0000000005${String(n).padStart(2, '0')}`

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_cards', [CARD, OTHER].map((id) => ({ id, retro_id: CUR, content: 'card', column_name: 'x', author_id: MOD })))
  await db.patch('retros', CUR, { phase: 'vote', config: settings })
})

const votes = () => db.rows('retro_votes')
const entry = async (user: string, retroId = CUR) => (await db.rows('retro_participants')).find((p) => p.retro_id === retroId && p.user_id === user)!.id as string
const cast = (user: string, participant: string, card = CARD) =>
  api(db, user).from('retro_votes').insert({ retro_id: CUR, card_id: card, participant_id: participant })
const takeBack = (user: string, id: unknown) => api(db, user).from('retro_votes').delete().eq('id', id)
const move = (phase: string) => api(db, MOD).from('retros').update({ phase }).eq('id', CUR)
const LIMIT_REACHED = `Vote limit exceeded (limit: ${LIMIT})`

/** A request whose transaction stays open until it is ended, at the latest by the end of the test. */
const running = new Set<() => Promise<void>>()
afterEach(async () => { for (const end of [...running]) await end() })
async function open(user: string, statement: string) {
  const c = await db.pool.connect()
  const end = (how: string) => async () => {
    if (!running.delete(rollback)) return
    await c.query(how)
    c.release()
  }
  const rollback: () => Promise<void> = end('ROLLBACK')
  running.add(rollback)
  await c.query('BEGIN; SET LOCAL ROLE authenticated')
  await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
  await c.query(statement)
  return { commit: end('COMMIT'), rollback }
}
const insert = (participant: string, n = 1) =>
  `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ${Array(n).fill(`('${CUR}', '${CARD}', '${participant}')`).join(', ')}`
/** Whether a request is still waiting after 200 ms. */
async function waiting(request: PromiseLike<unknown>) {
  let done = false
  void Promise.resolve(request).finally(() => { done = true })
  await new Promise((r) => setTimeout(r, 200))
  return !done
}

describe('one participant, several requests at once', () => {
  it('the last free vote is given once, although both requests started before the other was saved', async () => {
    const me = await entry(MEMBER)
    for (let i = 1; i < LIMIT; i++) expect((await cast(MEMBER, me)).error).toBeNull()
    const first = await open(MEMBER, insert(me))
    const second = Promise.resolve(cast(MEMBER, me))
    const waited = await waiting(second)
    await first.commit()
    const { error } = await second
    expect([(await votes()).length, waited, error?.message]).toEqual([LIMIT, true, LIMIT_REACHED])
  })
  it('if the first one is not saved after all, the second one counts', async () => {
    const me = await entry(MEMBER)
    for (let i = 1; i < LIMIT; i++) await cast(MEMBER, me)
    const first = await open(MEMBER, insert(me))
    const second = Promise.resolve(cast(MEMBER, me))
    await waiting(second)
    await first.rollback()
    expect((await second).error).toBeNull()
    expect(await votes()).toHaveLength(LIMIT)
  })
  it('several tabs clicking at once, ten times over: never more than the limit, and never fewer', async () => {
    const me = await entry(MEMBER)
    for (let round = 0; round < 10; round++) {
      await db.sql('DELETE FROM retro_votes')
      const answers = await Promise.all(Array.from({ length: 8 }, (_, i) => cast(MEMBER, me, i % 2 ? CARD : OTHER)))
      expect(answers.filter((a) => a.error === null)).toHaveLength(LIMIT)
      expect(answers.filter((a) => a.error?.message === LIMIT_REACHED)).toHaveLength(8 - LIMIT)
      expect(await votes()).toHaveLength(LIMIT)
    }
  })
  it('several votes in one request count one by one', async () => {
    const me = await entry(MEMBER)
    const all = await open(MEMBER, insert(me, LIMIT))
    await all.commit()
    expect(await votes()).toHaveLength(LIMIT)
    await db.sql('DELETE FROM retro_votes')
    await expect(open(MEMBER, insert(me, LIMIT + 1))).rejects.toThrow(LIMIT_REACHED)
  })
  it('taking back and voting at once: never above the limit, and every vote taken back is gone', async () => {
    const me = await entry(MEMBER)
    for (let round = 0; round < 10; round++) {
      await db.sql('DELETE FROM retro_votes')
      for (let i = 0; i < LIMIT; i++) await cast(MEMBER, me)
      const before = (await votes()).map((v) => v.id)
      const [back1, back2, ...added] = await Promise.all([
        takeBack(MEMBER, before[0]), takeBack(MEMBER, before[1]), cast(MEMBER, me), cast(MEMBER, me), cast(MEMBER, me), cast(MEMBER, me)])
      expect([back1.error, back2.error]).toEqual([null, null])
      const now = (await votes()).map((v) => v.id)
      expect(now.length).toBeLessThanOrEqual(LIMIT)
      expect(now).toHaveLength(LIMIT - 2 + added.filter((a) => a.error === null).length)
      expect(now).not.toContain(before[0])
      // Whoever was refused can use what became free.
      while ((await votes()).length < LIMIT) expect((await cast(MEMBER, me)).error).toBeNull()
    }
  })
  it('the same vote taken back twice at once disappears once and frees one vote', async () => {
    const me = await entry(MEMBER)
    for (let i = 0; i < LIMIT; i++) await cast(MEMBER, me)
    const [{ id }] = await votes()
    const answers = await Promise.all([takeBack(MEMBER, id), takeBack(MEMBER, id), takeBack(MEMBER, id)])
    expect(answers.map((a) => a.error)).toEqual([null, null, null])
    expect(await votes()).toHaveLength(LIMIT - 1)
  })
  it('a lower limit that is being saved counts for a vote that waits for it', async () => {
    const me = await entry(MEMBER)
    await cast(MEMBER, me)
    const change = await open(MOD, `UPDATE retros SET config = config || '{"voteLimit": 1}' WHERE id = '${CUR}'`)
    const vote = Promise.resolve(cast(MEMBER, me))
    const waited = await waiting(vote)
    await change.commit()
    expect([waited, (await vote).error?.message]).toEqual([true, 'Vote limit exceeded (limit: 1)'])
  })
})

describe('several participants', () => {
  it('nobody waits for the vote of somebody else, nor for their own vote in another retro', async () => {
    const [me, other] = [await entry(MEMBER), await entry(MOD)]
    const first = await open(MEMBER, insert(me))
    const second = Promise.resolve(cast(MOD, other))
    expect(await waiting(second)).toBe(false)
    expect((await second).error).toBeNull()
    await db.seed('retro_cards', [{ id: person(99), retro_id: NEXT, content: 'card', column_name: 'x', author_id: MOD }])
    await db.sql(`UPDATE retros SET phase = 'vote' WHERE id = '${NEXT}'`)
    const elsewhere = Promise.resolve(api(db, MEMBER).from('retro_votes').insert({ retro_id: NEXT, card_id: person(99), participant_id: await entry(MEMBER, NEXT) }))
    expect(await waiting(elsewhere)).toBe(false)
    await first.commit()
    expect((await elsewhere).error).toBeNull()
  })
  it('voting ends in the middle of a burst: what is saved then stays as it is, and no limit is passed', async () => {
    const people = Array.from({ length: 8 }, (_, i) => person(i))
    await db.seed('users', people.map((id, i) => ({ id, email: `p${i}@example.test`, full_name: `P${i}` })))
    await db.seed('team_members', people.map((user_id) => ({ team_id: TEAM, user_id })))
    await db.seed('retro_participants', people.map((user_id) => ({ retro_id: CUR, user_id })))
    const entries = await Promise.all(people.map((p) => entry(p)))
    let refusedByPhase = 0
    const moderator = await db.pool.connect() // a connection of its own: it must not queue behind the votes
    try {
      for (let round = 0; round < 6; round++) {
        await db.sql('DELETE FROM retro_votes')
        await db.patch('retros', CUR, { phase: 'vote' })
        const burst = people.flatMap((p, i) => Array.from({ length: LIMIT + 1 }, () => Promise.resolve(cast(p, entries[i]))))
        await burst[round]
        await moderator.query(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true); UPDATE retros SET phase = 'discuss' WHERE id = '${CUR}'; COMMIT`)
        const atTheEnd = Number((await moderator.query('SELECT count(*) AS n FROM retro_votes')).rows[0].n)
        const answers = await Promise.all(burst)
        const saved = await votes()
        expect(saved).toHaveLength(atTheEnd)
        expect(answers.filter((a) => a.error === null)).toHaveLength(saved.length)
        for (const e of entries) expect(saved.filter((v) => v.participant_id === e).length).toBeLessThanOrEqual(LIMIT)
        const others = answers.map((a) => a.error?.message).filter((m) => m && m !== LIMIT_REACHED && m !== 'Voting is not open right now')
        expect(others).toEqual([])
        refusedByPhase += answers.filter((a) => a.error?.message === 'Voting is not open right now').length
      }
    } finally { moderator.release() }
    expect(refusedByPhase).toBeGreaterThan(0) // the end really came in the middle
  })
  it('votes of one person that are still being saved: voting ends after them, and nothing is added later', async () => {
    const me = await entry(MEMBER)
    const first = await open(MEMBER, insert(me))
    const second = Promise.resolve(cast(MEMBER, me))
    const end = Promise.resolve(move('discuss'))
    const waited = await waiting(end)
    await first.commit()
    expect([waited, (await end).error]).toEqual([true, null])
    // Whether it still came in before the end is up to the order; afterwards nothing does.
    const { error } = await second
    expect(await votes()).toHaveLength(error ? 1 : 2)
    expect((await cast(MEMBER, me)).error?.message).toBe('Voting is not open right now')
  })
  it('deleting the retro while votes arrive ends without a deadlock', async () => {
    const [me, other] = [await entry(MEMBER), await entry(MOD)]
    const burst = Array.from({ length: 6 }, (_, i) => cast(i % 2 ? MEMBER : MOD, i % 2 ? me : other))
    const removal = db.sql(`DELETE FROM retros WHERE id = '${CUR}'`)
    const answers = await Promise.all(burst)
    await removal
    expect(answers.map((a) => a.error?.code).filter((c) => c === '40P01')).toEqual([])
    expect(await votes()).toEqual([])
  })
})
