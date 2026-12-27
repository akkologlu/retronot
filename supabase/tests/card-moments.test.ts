/** Migration 086: what a card carries besides its text, "Same here", and the author for one discussion. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, inChangeFeed, leaveTeam, MEMBER, MOD, OUTSIDER, PEOPLE, reset, rightsOn } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [MINE, OTHER, GROUPED, GROUP] = [id(601), id(602), id(603), id(650)]
const LOOK = { effect: 'wave', sticker: 'crown', kind: 'unpopular' }
let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
/** As the application changes it: a visit starts with its time. */
const phase = (p: string) => db.patch('retros', CUR, { phase: p, phase_started_at: new Date().toISOString() })
type Card = Record<string, unknown> & { id: string }
const call = (user: string, name: string, args: object) => api(db, user).rpc(name, args)
const save = (user: string, card: string, more: object) => call(user, 'save_card', { p_card_id: card, ...more })
const same = (user: string, card: string, on = true) => call(user, 'set_same_here', { p_card_id: card, p_on: on })
const board = async (user: string, name = 'board_cards_styled') => (await call(user, name, { p_retro_id: CUR })).data as Card[]
const card = async (user: string, cardId: string) => (await board(user)).find((c) => c.id === cardId)
const stored = async (cardId: string) => (await db.rows('retro_cards')).find((c) => c.id === cardId)!

beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await phase('write')
  await db.seed('retro_cards', [
    { id: MINE, retro_id: CUR, content: 'mine', column_name: 'x', author_id: MEMBER, ...LOOK, theme: 'on_fire' },
    { id: OTHER, retro_id: CUR, content: 'other', column_name: 'x', author_id: MOD },
  ])
})

describe('the look', () => {
  it.each(['review', 'write'])('is given to nobody but the author while the texts are closed (%s)', async (p) => {
    await phase(p)
    expect(await card(MEMBER, MINE)).toMatchObject({ content: 'mine', theme: 'on_fire', ...LOOK })
    for (const user of [MOD, PEOPLE[0]]) expect(await card(user, MINE)).toMatchObject({ content: '', theme: null, effect: null, sticker: null, kind: null, author_id: null })
    expect(await board(OUTSIDER)).toEqual([])
  })
  it.each(['group', 'vote', 'discuss', 'summary'])('opens together with the text (%s)', async (p) => {
    await phase(p)
    expect(await card(MOD, MINE)).toMatchObject({ content: 'mine', theme: 'on_fire', ...LOOK })
    expect(await card(MOD, OTHER)).toMatchObject({ effect: 'none', sticker: 'none', kind: 'normal', same_here: 0, same_mine: false, shown_author: null })
  })
  it('closes again when the retro goes back to writing', async () => {
    await phase('group')
    await phase('write')
    expect(await card(MOD, MINE)).toMatchObject({ content: '', effect: null, sticker: null, kind: null })
  })
  it('cannot be read from the table, tried out in a filter, or changed there', async () => {
    for (const p of ['write', 'discuss']) {
      await phase(p)
      for (const column of ['effect', 'sticker', 'kind', 'theme']) {
        for (const user of [MEMBER, MOD]) {
          expect((await api(db, user).from('retro_cards').select(column)).error?.code).toBe('42501')
          expect((await api(db, user).from('retro_cards').select('id').eq(column, 'wave')).error?.code).toBe('42501')
          expect((await api(db, user).from('retro_cards').update({ [column]: 'none' }).eq('id', MINE)).error?.code).toBe('42501')
        }
      }
    }
  })
  it('comes with a new card, in the same request', async () => {
    const { error } = await api(db, MEMBER).from('retro_cards').insert({ id: id(610), retro_id: CUR, content: 'new', column_name: 'x', author_id: MEMBER, author_revealed: false, theme: 'default_x', ...LOOK })
    expect(error?.message).toMatch(/theme/) // the list of designs is checked as before
    expect((await api(db, MEMBER).from('retro_cards').insert({ id: id(610), retro_id: CUR, content: 'new', column_name: 'x', author_id: MEMBER, author_revealed: false, ...LOOK })).error).toBeNull()
    expect(await stored(id(610))).toMatchObject(LOOK)
  })
  it.each([['effect', 'spin'], ['sticker', 'poop'], ['kind', 'secret'], ['sticker', 'flame,crown']])('takes only what is known: %s %s', async (column, value) => {
    expect((await api(db, MEMBER).from('retro_cards').insert({ id: id(610), retro_id: CUR, content: 'new', column_name: 'x', author_id: MEMBER, [column]: value })).error?.code).toBe('23514')
    expect((await save(MEMBER, MINE, { [`p_${column}`]: value })).error?.code).toBe('23514')
    expect(await stored(MINE)).toMatchObject(LOOK)
  })
  it('a new card says nothing about totals or names', async () => {
    for (const more of [{ same_here: 9 }, { same_rev: 9 }, { shown_author: MOD }])
      expect((await api(db, MEMBER).from('retro_cards').insert({ id: id(611), retro_id: CUR, content: 'n', column_name: 'x', author_id: MEMBER, ...more })).error?.code).toBe('42501')
  })
})

describe('save_card', () => {
  it('saves text and look together, replaces a sticker, and leaves what is not named', async () => {
    expect((await save(MEMBER, MINE, { p_content: 'new', p_sticker: 'coffee' })).data).toEqual({ content: 'new', theme: 'on_fire', effect: 'wave', sticker: 'coffee', kind: 'unpopular' })
    expect((await save(MEMBER, MINE, { p_effect: 'none', p_sticker: 'none', p_kind: 'normal' })).data).toEqual({ content: 'new', theme: 'on_fire', effect: 'none', sticker: 'none', kind: 'normal' })
  })
  it.each(['review', 'write', 'group'])('changes the text as before in %s; the look only while writing', async (p) => {
    await phase(p)
    const { data } = await save(MEMBER, MINE, { p_content: 'later', p_effect: 'pulse', p_sticker: 'spark', p_kind: 'normal' })
    expect(data).toMatchObject({ content: 'later', ...(p === 'write' ? { effect: 'pulse', sticker: 'spark', kind: 'normal' } : LOOK) })
  })
  it.each(['lobby', 'vote', 'discuss', 'summary'])('changes nothing in %s', async (p) => {
    await phase(p)
    expect((await save(MEMBER, MINE, { p_content: 'later', p_effect: 'pulse' })).error).toMatchObject({ code: '42501', hint: 'phase' })
    expect(await stored(MINE)).toMatchObject({ content: 'mine', ...LOOK })
  })
  it('is for the author only: not the moderator, not others, and one cannot tell whether a card exists', async () => {
    const answers = [await save(MOD, MINE, { p_sticker: 'none' }), await save(PEOPLE[0], MINE, { p_content: 'x' }), await save(OUTSIDER, MINE, {}), await save(MOD, id(999), {})]
    for (const a of answers) expect(a.error).toMatchObject({ code: '42501', message: 'Card not found' })
    expect(await stored(MINE)).toMatchObject({ content: 'mine', ...LOOK })
  })
  it('is over for somebody who left the team', async () => {
    await leaveTeam(db, MEMBER)
    expect((await save(MEMBER, MINE, { p_content: 'x' })).error?.message).toBe('Card not found')
  })
  it('an edit of the application before this one keeps the look', async () => {
    expect((await api(db, MEMBER).from('retro_cards').update({ content: 'old page' }).eq('id', MINE)).error).toBeNull()
    expect((await call(MEMBER, 'set_card_theme', { p_card_id: MINE, p_theme: 'classic' })).error).toBeNull()
    expect(await stored(MINE)).toMatchObject({ content: 'old page', theme: 'classic', ...LOOK })
  })
  it('meets the end of writing: whichever is first, the look is what the board then shows', async () => {
    const [saved] = await meet(db, [MEMBER, `SELECT public.save_card('${MINE}', 'last', NULL, 'pulse')`], [undefined, `UPDATE public.retros SET phase = 'group' WHERE id = '${CUR}'`])
    expect(saved.error).toBeUndefined()
    expect(await card(MOD, MINE)).toMatchObject({ content: 'last', effect: 'pulse' })
    await phase('write')
    const [, late] = await meet(db, [undefined, `UPDATE public.retros SET phase = 'group' WHERE id = '${CUR}'`], [MEMBER, `SELECT public.save_card('${MINE}', 'later', NULL, 'wobble') AS a`])
    expect(late.rows[0].a).toMatchObject({ content: 'later', effect: 'pulse' })
  })
})

describe('Same here', () => {
  beforeEach(() => phase('discuss'))
  it('counts everybody once, says so to them only, and can be taken back', async () => {
    expect((await same(MEMBER, OTHER)).data).toMatchObject({ card_id: OTHER, total: 1, mine: true })
    expect((await same(MEMBER, OTHER)).data).toMatchObject({ total: 1, mine: true })
    expect((await same(PEOPLE[0], OTHER)).data).toMatchObject({ total: 2, mine: true })
    expect(await card(PEOPLE[1], OTHER)).toMatchObject({ same_here: 2, same_mine: false })
    expect(await card(MEMBER, OTHER)).toMatchObject({ same_here: 2, same_mine: true })
    const { data } = await same(MEMBER, OTHER, false)
    expect(data).toMatchObject({ total: 1, mine: false })
    expect((await same(MEMBER, OTHER, false)).data).toMatchObject({ total: 1, mine: false })
  })
  it('its numbers grow, so an older answer can be told', async () => {
    const revs = []
    for (const on of [true, false, true]) revs.push(((await same(MEMBER, OTHER, on)).data as { rev: number }).rev)
    expect([...revs].sort((a, b) => a - b)).toEqual(revs)
    expect(new Set(revs).size).toBe(3)
  })
  it('two tabs at the same moment count once', async () => {
    const [a, b] = await meet(db, [MEMBER, `SELECT public.set_same_here('${OTHER}', true) AS a`], [MEMBER, `SELECT public.set_same_here('${OTHER}', true) AS a`])
    expect([a, b].map((x) => (x.rows[0].a as { total: number }).total)).toEqual([1, 1])
  })
  it('several people at once are all counted', async () => {
    const answers = await Promise.all(PEOPLE.map((p) => same(p, OTHER)))
    expect(answers.map((a) => (a.data as { total: number }).total).sort()).toEqual([1, 2, 3, 4, 5, 6])
  })
  it('stands on the card only once it is published, for all of them in one change', async () => {
    await Promise.all(PEOPLE.map((p) => same(p, OTHER)))
    expect((await stored(OTHER)).same_here).toBe(0)
    const before = (await stored(MINE)).same_rev
    expect((await call(MEMBER, 'publish_same_here', { p_retro_id: CUR })).data).toBe(1)
    expect(await stored(OTHER)).toMatchObject({ same_here: 6 })
    expect((await stored(MINE)).same_rev).toBe(before)
    // Whoever comes next has nothing to say.
    expect((await call(PEOPLE[0], 'publish_same_here', { p_retro_id: CUR })).data).toBe(0)
    expect((await call(OUTSIDER, 'publish_same_here', { p_retro_id: CUR })).data).toBe(0)
  })
  it.each(['lobby', 'review', 'write', 'group', 'vote', 'summary'])('is closed in %s, and an old request changes nothing', async (p) => {
    await same(MEMBER, OTHER)
    await phase(p)
    expect((await same(MEMBER, OTHER, false)).error).toMatchObject({ code: '42501', hint: 'phase' })
    expect(await db.rows('retro_card_same')).toHaveLength(1)
  })
  it('is not for strangers, people who left, or cards that are gone', async () => {
    expect((await same(OUTSIDER, OTHER)).error?.message).toBe('Card not found')
    expect((await same(MEMBER, id(999))).error?.message).toBe('Card not found')
    await leaveTeam(db, MEMBER)
    expect((await same(MEMBER, OTHER)).error?.message).toBe('Card not found')
    expect(await db.rows('retro_card_same')).toEqual([])
  })
  it('goes with its card, and does not touch votes, order or texts', async () => {
    const votes = await db.rows('retro_votes')
    await same(MEMBER, OTHER)
    expect(await db.rows('retro_votes')).toEqual(votes)
    await db.remove('retro_cards', OTHER)
    expect(await db.rows('retro_card_same')).toEqual([])
  })
  it('who said it cannot be read by anybody and is not in the change feed', async () => {
    expect(await rightsOn(db, 'retro_card_same')).toEqual([])
    expect(await inChangeFeed(db, 'retro_card_same')).toBe(false)
    await same(MEMBER, OTHER)
    expect(JSON.stringify(await card(MOD, OTHER))).not.toContain(MEMBER)
  })
})

describe('the author for one discussion', () => {
  let visit: string
  const reveal = (user: string, cardId: string, at = visit) => call(user, 'reveal_myself', { p_card_id: cardId, p_visit: at })
  const topic = (cardId: string | null) => db.patch('retros', CUR, { current_discussion_card_id: cardId })
  beforeEach(async () => {
    await phase('discuss')
    await topic(MINE)
    visit = (await db.sql(`SELECT phase_started_at::text AS v FROM retros WHERE id = $1`, [CUR]))[0].v as string
  })
  it('shows the author to everybody, also in the change feed, and leaves the permanent one alone', async () => {
    expect((await reveal(MEMBER, MINE)).data).toBe(MEMBER)
    expect(await card(MOD, MINE)).toMatchObject({ shown_author: MEMBER, author_revealed: false, author_id: null })
    const { data } = await api(db, MOD).from('retro_cards').select('id,shown_author').eq('id', MINE)
    expect(data).toEqual([{ id: MINE, shown_author: MEMBER }])
  })
  it('only oneself, only the topic', async () => {
    expect((await reveal(MOD, MINE)).error?.message).toBe('Card not found')
    expect((await reveal(OUTSIDER, MINE)).error?.message).toBe('Card not found')
    expect((await reveal(MOD, OTHER)).error).toMatchObject({ hint: 'phase' })
    expect(JSON.stringify([(await reveal(MOD, MINE)).error, (await reveal(MOD, OTHER)).error])).not.toContain(MEMBER)
    expect((await db.rows('retro_cards')).map((c) => c.shown_author)).toEqual([null, null])
  })
  it('a card in the group of the topic is part of it', async () => {
    await db.seed('retro_groups', [{ id: GROUP, retro_id: CUR, name: 'g' }])
    await db.seed('retro_cards', [{ id: GROUPED, retro_id: CUR, content: 'g', column_name: 'x', author_id: MOD, group_id: GROUP }])
    await db.patch('retro_cards', MINE, { group_id: GROUP })
    expect((await reveal(MOD, GROUPED)).data).toBe(MOD)
  })
  it.each(['summary', 'vote'])('ends with the visit (%s), also when the retro comes back', async (p) => {
    await reveal(MEMBER, MINE)
    await phase(p)
    expect((await stored(MINE)).shown_author).toBeNull()
    await phase('discuss')
    expect((await stored(MINE)).shown_author).toBeNull()
    expect((await reveal(MEMBER, MINE)).error).toMatchObject({ code: '42501' })
  })
  it('ends with the archive, and stays when only the topic changes', async () => {
    await reveal(MEMBER, MINE)
    await topic(OTHER)
    expect((await stored(MINE)).shown_author).toBe(MEMBER)
    await db.patch('retros', CUR, { archived_at: '2027-01-01' })
    expect((await stored(MINE)).shown_author).toBeNull()
  })
  it('is not for a visit that is over, a closed phase, or somebody who left', async () => {
    expect((await reveal(MEMBER, MINE, '2020-01-01')).error).toMatchObject({ hint: 'phase' })
    await leaveTeam(db, MEMBER)
    expect((await reveal(MEMBER, MINE)).error?.message).toBe('Card not found')
  })
  it('meets the end of the discussion: no name is left behind', async () => {
    const [, second] = await meet(db, [MEMBER, `SELECT public.reveal_myself('${MINE}', '${visit}')`], [undefined, `UPDATE public.retros SET phase = 'summary' WHERE id = '${CUR}'`])
    expect(second.error).toBeUndefined()
    expect((await stored(MINE)).shown_author).toBeNull()
  })
  it('nobody sets or clears it in the table', async () => {
    for (const user of [MEMBER, MOD]) expect((await api(db, user).from('retro_cards').update({ shown_author: MOD }).eq('id', MINE)).error?.code).toBe('42501')
  })
})

it('playful_state() names what is there', async () => {
  const { offers } = (await call(MEMBER, 'playful_state', { p_retro_id: CUR })).data as { offers: string[] }
  expect(offers).toEqual(['blind_votes', 'build', 'looks', 'mood', 'own_name', 'polls', 'reactions', 'recap', 'same_here', 'themes', 'volunteer', 'words'])
})
it('what the application before this reads has not changed', async () => {
  const columns = async (name: string) => Object.keys((await board(MEMBER, name))[0]).sort()
  expect(await columns('board_cards_themed')).toEqual([...await columns('board_cards'), 'theme'].sort())

})
