/** Migration 077: the design of a card is seen and changed by whoever may see and change its text. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, leaveTeam, MEMBER, MOD, OUTSIDER, PEOPLE, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [FIRE, PLAIN, MODS] = [id(601), id(602), id(603)]
const THEMES = ['classic', 'on_fire', 'heartbroken', 'celebration', 'finally', 'frustrated', 'im_dead', 'love_it']

let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  // The rules of the cards read a header that the API always sets.
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
const phase = (p: string) => db.patch('retros', CUR, { phase: p, phase_started_at: '2026-01-01T00:00:00Z' })
beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR], PEOPLE.slice(0, 2))
  await phase('write')
  await db.seed('retro_cards', [
    { id: FIRE, retro_id: CUR, content: 'burning', column_name: 'x', author_id: MEMBER, theme: 'on_fire' },
    { id: PLAIN, retro_id: CUR, content: 'plain', column_name: 'x', author_id: MEMBER },
    { id: MODS, retro_id: CUR, content: 'mod', column_name: 'x', author_id: MOD, theme: 'love_it' },
  ])
})
type Card = { id: string; theme: string | null; content: string }
const board = async (user: string) => ((await api(db, user).rpc('board_cards_themed', { p_retro_id: CUR })).data as Card[])
const themes = async (user: string) => Object.fromEntries((await board(user)).map((c) => [c.id, c.theme]))
const set = (user: string, card: string, theme: string) => api(db, user).rpc('set_card_theme', { p_card_id: card, p_theme: theme })
const stored = async (card: string) => (await db.rows('retro_cards')).find((c) => c.id === card)?.theme

describe('while people write', () => {
  it('only the author gets the design; a plain card of somebody else looks the same as a designed one', async () => {
    expect(await themes(MEMBER)).toEqual({ [FIRE]: 'on_fire', [PLAIN]: 'classic', [MODS]: null })
    expect(await themes(MOD)).toEqual({ [FIRE]: null, [PLAIN]: null, [MODS]: 'love_it' })
    const [a, b] = (await board(PEOPLE[0])).filter((c) => c.id !== MODS)
    const same = (c: Card) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'id' && k !== 'created_at'))
    expect(same(a)).toEqual(same(b))
  })
  it('it is the board of 074 with one column more, for everybody and in every phase', async () => {
    for (const p of ['write', 'group', 'discuss', 'summary']) {
      await phase(p)
      for (const user of [MEMBER, MOD, PEOPLE[0], OUTSIDER]) {
        const plain = (await api(db, user).rpc('board_cards', { p_retro_id: CUR })).data as Card[]
        expect((await board(user)).map((c) => Object.fromEntries(Object.entries(c).filter(([k]) => k !== 'theme')))).toEqual(plain)
        expect(Object.keys(plain[0] ?? {})).not.toContain('theme')
      }
    }
  })
  it('going back to writing hides the designs of others again', async () => {
    await phase('group')
    expect(await themes(MOD)).toEqual({ [FIRE]: 'on_fire', [PLAIN]: 'classic', [MODS]: 'love_it' })
    await phase('write')
    expect(await themes(MOD)).toEqual({ [FIRE]: null, [PLAIN]: null, [MODS]: 'love_it' })
  })
  it('an author learns nothing about others by sending the same request for their card', async () => {
    for (const theme of THEMES) expect(await set(MOD, FIRE, theme)).toMatchObject({ error: { code: '42501', message: 'Card not found' } })
    expect(await set(MOD, id(999), 'on_fire')).toMatchObject({ error: { code: '42501', message: 'Card not found' } })
  })
})

describe('directly', () => {
  it('the column can be read, filtered, changed and guessed by nobody, in every phase', async () => {
    for (const p of ['write', 'group', 'summary']) {
      await phase(p)
      for (const user of [MEMBER, MOD]) {
        expect((await api(db, user).from('retro_cards').select('id,theme')).error?.code).toBe('42501')
        expect((await api(db, user).from('retro_cards').select('id').eq('theme', 'on_fire')).error?.code).toBe('42501')
        expect((await api(db, user).from('retro_cards').update({ theme: 'on_fire' }).eq('id', FIRE)).error?.code).toBe('42501')
        expect((await api(db, user).from('retro_cards').update({ theme: 'finally' }).eq('id', FIRE)).error?.code).toBe('42501')
      }
    }
    // The change feed sends the columns that the reader may select, and nothing else.
    expect(await db.sql(`SELECT r AS x FROM unnest(ARRAY['anon', 'authenticated']) r WHERE has_column_privilege(r, 'retro_cards', 'theme', 'SELECT') OR has_column_privilege(r, 'retro_cards', 'theme', 'UPDATE')`)).toEqual([])
  })
})

describe('choosing', () => {
  const add = (user: string, card: object) => api(db, user).from('retro_cards').insert({ retro_id: CUR, content: 'new', column_name: 'x', author_id: user, ...card })
  it('a new card brings its design along; without one it is classic', async () => {
    expect((await add(MEMBER, { id: id(700), theme: 'finally' })).error).toBeNull()
    expect((await add(MEMBER, { id: id(701) })).error).toBeNull()
    expect([await stored(id(700)), await stored(id(701))]).toEqual(['finally', 'classic'])
    expect((await add(MEMBER, { id: id(702), theme: '<b>' })).error?.code).toBe('23514')
  })
  it('the author changes it until voting starts; nothing else of the card changes', async () => {
    const before = (await db.rows('retro_cards')).find((c) => c.id === FIRE)
    expect(await set(MEMBER, FIRE, 'im_dead')).toEqual(expect.objectContaining({ data: 'im_dead', error: null }))
    expect((await db.rows('retro_cards')).find((c) => c.id === FIRE)).toEqual({ ...before, theme: 'im_dead' })
    await phase('group')
    expect((await set(MEMBER, FIRE, 'classic')).error).toBeNull()
    for (const p of ['vote', 'discuss', 'summary']) {
      await phase(p)
      expect(await set(MEMBER, FIRE, 'finally')).toMatchObject({ error: { code: '42501', hint: 'phase' } })
    }
    expect(await stored(FIRE)).toBe('classic')
  })
  it('takes the eight designs only', async () => {
    for (const t of THEMES) expect((await set(MEMBER, FIRE, t)).error).toBeNull()
    for (const t of ['On_fire', '', 'url(x)']) expect((await set(MEMBER, FIRE, t)).error?.code).toBe('23514')
    expect((await set(MEMBER, FIRE, null as never)).error).not.toBeNull()
    expect(await stored(FIRE)).toBe('love_it')
  })
  it('not in an archived retro, not after leaving, not from outside', async () => {
    expect((await set(OUTSIDER, FIRE, 'finally')).error?.code).toBe('42501')
    await db.patch('retros', CUR, { archived_at: '2026-01-01T00:00:00Z' })
    expect((await set(MEMBER, FIRE, 'finally')).error?.code).toBe('42501')
    await db.patch('retros', CUR, { archived_at: null })
    await leaveTeam(db, MEMBER)
    expect(await set(MEMBER, FIRE, 'finally')).toMatchObject({ error: { code: '42501', message: 'Card not found' } })
    expect(await stored(FIRE)).toBe('on_fire')
  })
  it('a change that comes while voting starts is refused', async () => {
    await phase('group')
    const [move, change] = await meet(db, [undefined, `UPDATE retros SET phase = 'vote' WHERE id = '${CUR}'`], [MEMBER, `SELECT set_card_theme('${FIRE}', 'finally')`])
    expect(move.error).toBeUndefined()
    expect(change.error).toMatchObject({ code: '42501', hint: 'phase' })
  })
  it('moving a card into a group leaves its design', async () => {
    await phase('group')
    const G = id(800)
    await db.seed('retro_groups', [{ id: G, retro_id: CUR, name: 'g' }])
    expect((await api(db, MOD).from('retro_cards').update({ group_id: G }).eq('id', FIRE)).error).toBeNull()
    expect(await stored(FIRE)).toBe('on_fire')
  })
})
