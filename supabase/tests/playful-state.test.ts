/** Migration 080: one request says what three said, to nobody more, and only about what was asked. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, leaveTeam, MEMBER, MOD, OUTSIDER, PEOPLE, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [A, B, POLL] = [id(601), id(602), id(701)]
let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
const phase = (p: string) => db.patch('retros', CUR, { phase: p })
const call = async (user: string, name: string, args: object) => {
  const { data, error } = await api(db, user).rpc(name, args as never)
  if (error) throw Object.assign(new Error(error.message), error)
  return data as never
}
type State = { offers: string[]; mood?: object; polls?: object[]; reactions?: { card_id: string }[] | null }
const state = (user: string, more = {}): Promise<State | null> => call(user, 'playful_state', { p_retro_id: CUR, ...more })
beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await phase('group')
  await db.seed('retro_cards', [A, B].map((c) => ({ id: c, retro_id: CUR, content: 'c', column_name: 'x', author_id: MOD })))
  await call(MEMBER, 'set_card_reaction', { p_card_id: A, p_reaction: 'heart', p_on: true })
  await call(PEOPLE[0], 'set_card_reaction', { p_card_id: B, p_reaction: 'legendary', p_on: true })
  await call(MOD, 'start_poll', { p_retro_id: CUR, p_poll_id: POLL, p_question: 'q', p_options: ['a', 'b'] })
  await call(MEMBER, 'answer_poll', { p_poll_id: POLL, p_choice: 2 })
})
const byCard = (rows: { card_id: string }[] | null | undefined) => [...(rows ?? [])].sort((a, b) => a.card_id.localeCompare(b.card_id))

it('is the same as asking three times, for everybody', async () => {
  for (const user of [MEMBER, MOD, PEOPLE[0]]) {
    const all = (await state(user))!
    expect(all.offers).toEqual(['blind_votes', 'looks', 'mood', 'own_name', 'polls', 'reactions', 'same_here', 'themes', 'volunteer'])
    expect(all.mood).toEqual(await call(user, 'retro_mood', { p_retro_id: CUR }))
    expect(all.polls).toEqual(await call(user, 'polls_of_retro', { p_retro_id: CUR }))
    expect(byCard(all.reactions)).toEqual(byCard(await call(user, 'card_reactions', { p_retro_id: CUR })))
  }
})
it('brings only the parts and cards that were asked for', async () => {
  expect(await state(MOD, { p_parts: ['reactions'], p_card_ids: [B] })).toEqual({ offers: expect.any(Array), reactions: [{ card_id: B, counts: { legendary: 1 }, mine: [] }] })
  expect(Object.keys((await state(MOD, { p_parts: ['polls'] }))!).sort()).toEqual(['offers', 'polls'])
  expect(Object.keys((await state(MOD, { p_parts: ['nothing'] }))!)).toEqual(['offers'])
  expect((await state(MOD, { p_parts: ['reactions'], p_card_ids: [] }))!.reactions).toEqual([])
  // A card of another retro is not answered here.
  expect((await state(MOD, { p_parts: ['reactions'], p_card_ids: [id(999)] }))!.reactions).toEqual([])
})
it('while people write it says that there are reactions from before, not which', async () => {
  await phase('write')
  expect((await state(MOD))!.reactions).toBeNull()
  await db.sql('DELETE FROM retro_card_reactions')
  expect((await state(MOD))!.reactions).toEqual([])
})
it('says nothing to strangers, visitors and people who have left', async () => {
  expect(await state(OUTSIDER)).toBeNull()
  await leaveTeam(db, MEMBER)
  expect(await state(MEMBER)).toBeNull()
  expect(await db.sql(`SELECT f AS x FROM unnest(ARRAY['playful_offers()', 'playful_state(uuid,text[],uuid[])']) f WHERE has_function_privilege('anon', f, 'EXECUTE')`)).toEqual([])
})
describe('a part that is not there', () => {
  it.each([['mood', 'retro_mood(uuid)'], ['polls', 'polls_of_retro(uuid)'], ['reactions', 'card_reactions(uuid, uuid[])'], ['themes', 'board_cards_themed(uuid)']])('%s is not offered, and the others work', async (part, needs) => {
    const c = await db.pool.connect()
    try {
      await c.query(`BEGIN; DROP FUNCTION ${needs} CASCADE; SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true)`)
      const s = (await c.query(`SELECT playful_state('${CUR}') AS s, playful_offers() AS o`)).rows[0] as { s: State; o: string[] }
      const left = ['blind_votes', 'looks', 'mood', 'own_name', 'polls', 'reactions', 'same_here', 'themes', 'volunteer'].filter((p) => p !== part)
      expect(s.o).toEqual(left)
      expect(Object.keys(s.s).sort()).toEqual([...left.filter((p) => ['mood', 'polls', 'reactions'].includes(p)), 'offers'].sort())
    } finally { await c.query('ROLLBACK'); c.release() }
  })
})
