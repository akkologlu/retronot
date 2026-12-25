/** Migration 078: reactions count once for each person, and nobody sees whose they are. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, FOREIGN, inChangeFeed, leaveTeam, MEMBER, MOD, NEXT, OUTSIDER, PEOPLE, reset, rightsOn } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [CARD, OTHER, NEXTS] = [id(601), id(602), id(603)]
const FIVE = ['thumbs_up', 'heart', 'joy', 'legendary', 'crying']

let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  // The rules of the cards read a header that the API always sets.
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
const phase = (p: string, retro = CUR) => db.patch('retros', retro, { phase: p })
beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await phase('group')
  await db.seed('retro_cards', [CARD, OTHER].map((c) => ({ id: c, retro_id: CUR, content: 'c', column_name: 'x', author_id: MOD })))
  await db.seed('retro_cards', [{ id: NEXTS, retro_id: NEXT, content: 'c', column_name: 'x', author_id: MOD }])
})
type Totals = { card_id: string; counts: Record<string, number>; mine: string[]; rev: number }
const set = (user: string, reaction: string, on = true, card = CARD) =>
  api(db, user).rpc('set_card_reaction', { p_card_id: card, p_reaction: reaction, p_on: on }) as Promise<{ data: Totals; error: { code: string; hint?: string; message: string } | null }>
const read = async (user: string, retro = CUR) => (await api(db, user).rpc('card_reactions', { p_retro_id: retro })).data as Totals[]
const SET = (reaction: string) => `SELECT set_card_reaction('${CARD}', '${reaction}', true)`

it('gives everybody the totals and only their own choices', async () => {
  await set(MEMBER, 'heart'); await set(PEOPLE[0], 'heart'); await set(PEOPLE[0], 'coffee_needed')
  expect(await read(MEMBER)).toEqual([{ card_id: CARD, counts: { heart: 2, coffee_needed: 1 }, mine: ['heart'] }])
  expect(await read(PEOPLE[0])).toEqual([{ card_id: CARD, counts: { heart: 2, coffee_needed: 1 }, mine: ['coffee_needed', 'heart'] }])
  // Moderating makes no difference, and nothing names anybody.
  expect(await read(MOD)).toEqual([{ card_id: CARD, counts: { heart: 2, coffee_needed: 1 }, mine: [] }])
  expect(JSON.stringify(await read(MOD))).not.toContain(MEMBER)
})
it('says what should be: repeating it, or two tabs at once, count once', async () => {
  const answers = await Promise.all(Array.from({ length: 6 }, () => set(MEMBER, 'fire')))
  expect(answers.every((a) => a.error === null && a.data.counts.fire === 1)).toBe(true)
  await Promise.all(Array.from({ length: 3 }, () => set(MEMBER, 'fire', false)))
  expect(await read(MEMBER)).toEqual([])
})
it('eight people at once: every one is counted, and the newest answer has the final totals', async () => {
  const answers = await Promise.all([MOD, MEMBER, ...PEOPLE].map((p) => set(p, 'rocket')))
  const newest = answers.map((a) => a.data).sort((a, b) => b.rev - a.rev)[0]
  expect(newest.counts).toEqual({ rocket: 8 })
  expect(new Set(answers.map((a) => a.data.rev)).size).toBe(8)
  expect((await read(MOD))[0].counts).toEqual({ rocket: 8 })
})
it('up to five different ones for each person and card, also when they come together', async () => {
  for (const r of FIVE) expect((await set(MEMBER, r)).error).toBeNull()
  expect(await set(MEMBER, 'wow')).toMatchObject({ error: { code: '23514', hint: 'limit' } })
  expect((await set(MEMBER, 'heart')).error).toBeNull() // is there already
  expect((await set(MEMBER, 'wow', true, OTHER)).error).toBeNull()
  await set(MEMBER, 'heart', false)
  const two = await Promise.all([set(MEMBER, 'wow'), set(MEMBER, 'sad')])
  expect(two.filter((a) => a.error === null)).toHaveLength(1)
  expect((await read(MEMBER)).find((r) => r.card_id === CARD)?.mine).toHaveLength(5)
})
it('takes the approved ones only', async () => {
  for (const r of ['👍', 'https://example.test/a.gif', '<img>', '']) expect((await set(MEMBER, r)).error?.code).toBe('23514')
})
it.each([['lobby', false, false], ['review', false, false], ['write', false, false], ['group', true, true], ['vote', true, true], ['discuss', true, true], ['summary', true, false]])(
  'in %s: visible %s, open %s', async (p, visible, open) => {
    await set(MEMBER, 'heart')
    await phase(p)
    expect(await read(MEMBER)).toHaveLength(visible ? 1 : 0)
    const add = await set(MEMBER, 'joy'), remove = await set(MEMBER, 'heart', false)
    for (const a of [add, remove]) expect(a.error).toEqual(open ? null : expect.objectContaining({ code: '42501', hint: 'phase' }))
  })
it('they come back as they were after going back to writing', async () => {
  await set(MEMBER, 'heart')
  await phase('write')
  expect(await read(MEMBER)).toEqual([])
  await phase('group')
  expect((await read(MEMBER))[0].counts).toEqual({ heart: 1 })
})
it('an archived retro shows them and changes none', async () => {
  await set(MEMBER, 'heart')
  await db.patch('retros', CUR, { archived_at: '2026-01-01T00:00:00Z' })
  expect(await read(MEMBER)).toHaveLength(1)
  expect((await set(MEMBER, 'heart', false)).error?.code).toBe('42501')
})
it('not from outside, not from another retro, not after leaving', async () => {
  await set(MEMBER, 'heart')
  expect(await set(OUTSIDER, 'heart')).toMatchObject({ error: { code: '42501', message: 'Card not found' } })
  expect(await set(OUTSIDER, 'heart', true, id(999))).toMatchObject({ error: { code: '42501', message: 'Card not found' } })
  expect(await read(OUTSIDER)).toEqual([])
  expect(await read(MEMBER, FOREIGN)).toEqual([])
  await phase('group', NEXT)
  expect((await set(PEOPLE[0], 'heart', true, NEXTS)).error?.code).toBe('42501') // takes part in CUR only
  await leaveTeam(db, MEMBER)
  expect(await read(MEMBER)).toEqual([])
  expect((await set(MEMBER, 'joy')).error?.code).toBe('42501')
  expect((await read(MOD))[0].counts).toEqual({ heart: 1 }) // what was said stays, as with votes and cards
})
it('the table and the counter are closed, and not in the change feed', async () => {
  expect(await rightsOn(db, 'retro_card_reactions')).toEqual([])
  expect(await inChangeFeed(db, 'retro_card_reactions')).toBe(false)
  expect((await api(db, MOD).from('retro_card_reactions').select('*')).error?.code).toBe('42501')
  expect(await db.sql(`SELECT r AS x FROM unnest(ARRAY['anon', 'authenticated']) r WHERE has_sequence_privilege(r, 'retro_card_reactions_rev', 'USAGE') OR has_sequence_privilege(r, 'retro_card_reactions_rev', 'SELECT')`)).toEqual([])
})
it('a reaction that comes while the retro is finished is refused', async () => {
  await phase('discuss')
  const [finish, react] = await meet(db, [undefined, `UPDATE retros SET phase = 'summary' WHERE id = '${CUR}'`], [MEMBER, SET('heart')])
  expect(finish.error).toBeUndefined()
  expect(react.error).toMatchObject({ code: '42501', hint: 'phase' })
})
describe('next to everything else', () => {
  it('votes and cards stay as they are', async () => {
    const before = [await db.rows('retro_votes'), await db.rows('retro_cards')]
    for (const r of FIVE) await set(MEMBER, r)
    expect([await db.rows('retro_votes'), await db.rows('retro_cards')]).toEqual(before)
  })
  it('a card can be moved while somebody reacts to it', async () => {
    const c = await db.pool.connect()
    try {
      await c.query(`BEGIN; SET LOCAL ROLE authenticated; SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true); ${SET('heart')}`)
      await db.sql(`SET lock_timeout = '2s'`)
      expect((await api(db, MOD).from('retro_cards').update({ column_name: 'y' }).eq('id', CARD)).error).toBeNull()
    } finally { await c.query('ROLLBACK'); c.release() }
  })
  it('they go with their card', async () => {
    await set(MEMBER, 'heart')
    await db.remove('retro_cards', CARD)
    expect(await db.rows('retro_card_reactions')).toEqual([])
  })
})
