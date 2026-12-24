/**
 * Migration 069: who may change what about a card, asked the way a browser can
 * ask it; what board_cards() tells whom; that everything the application does with
 * cards still works (this version and the one from before 059); and that applying,
 * repeating and undoing it changes no data. On the history production has.
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as cardActions from '@/app/actions/card'
import * as retroActions from '@/app/actions/retro'
import { PHASE_ORDER, type Phase } from '@/lib/phases'
import { api, CUR, FOREIGN, MEMBER, MOD, NEXT, OUTSIDER, PREV, reset, settings, TEAM, voteActions } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ cardRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const file = (name: string) => fs.readFileSync(`supabase/${name}`, 'utf8')
const M069 = file('migrations/069_cards_belong_to_their_author.sql')
const UNDO = file('operations/rollback_069_card_ownership.sql')
const PREFLIGHT = file('checks/992_card_ownership_preflight.sql')
/** The files bring their own transaction; here they run inside one that is rolled back. */
const inside = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, '')
const OLD = process.env.OLD_APP_DIR

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [MINE, THEIRS, NEW, NOBODYS, ELSEWHERE] = [id(70), id(71), id(72), id(73), id(74)]
const [GROUP, OTHER_GROUP] = [id(80), id(81)]
/** In the team, but never opened this retro. */
const TEAMMATE = id(4)
const SECRET = 'a thought nobody else should read yet'
const TIME = '2026-01-01T10:00:00+00:00'

type Session = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }
/** The API always sets the headers; without them the rule for updates (023) stops with an error, and a refusal would prove nothing. */
const withHeaders = (d: PgReviewDb) => {
  (d.pool as unknown as { on: (e: 'connect', f: (c: Session) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
  return d
}
let db: PgReviewDb
beforeAll(async () => { h.db = db = withHeaders(await createReviewDb('review_069')) })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('users', [{ id: TEAMMATE, email: 'u4@example.test', full_name: 'U4' }])
  await db.seed('team_members', [{ team_id: TEAM, user_id: TEAMMATE }])
  await db.seed('retro_cards', [
    { id: MINE, retro_id: CUR, content: 'my own', column_name: 'x', author_id: MOD, created_at: TIME },
    { id: THEIRS, retro_id: CUR, content: SECRET, column_name: 'x', author_id: MEMBER, created_at: TIME },
  ])
  await phase('write')
})

const phase = (p: string) => db.patch('retros', CUR, { phase: p })
type Card = { id: string; content: string; author_id: string | null; author_revealed: boolean; participant_id: string | null; retro_id: string; group_id: string | null; column_name: string; created_at: string }
const stored = async (card = THEIRS) => (await db.rows('retro_cards')).find((c) => c.id === card) as unknown as Card
const change = (user: string, card: string, values: object) => api(db, user).from('retro_cards').update(values).eq('id', card)
const remove = (user: string, card: string) => api(db, user).from('retro_cards').delete().eq('id', card)
const add = (user: string, values: object = {}) =>
  api(db, user).from('retro_cards').insert({ id: NEW, retro_id: CUR, content: 'new', column_name: 'x', author_id: user, ...values })
const entry = async (user: string, retroId = CUR) => (await db.rows('retro_participants')).find((p) => p.retro_id === retroId && p.user_id === user)!.id as string
const seedGroups = () => db.seed('retro_groups', [{ id: GROUP, retro_id: CUR, name: 'g' }, { id: OTHER_GROUP, retro_id: NEXT, name: 'other' }])

/** `run` as the API does it: with a role, claims and headers, in a transaction that is kept. */
async function request<T>(run: (c: Session) => Promise<T>, { user = '', role = 'authenticated', headers = {} }: { user?: string; role?: string; headers?: object } = {}) {
  const c = await db.pool.connect()
  try {
    await c.query(`BEGIN; SET LOCAL ROLE ${role}`)
    await c.query(`SELECT set_config('request.jwt.claims', $1, true), set_config('request.headers', $2, true)`, [user ? JSON.stringify({ sub: user }) : '', JSON.stringify(headers)])
    const answer = await run(c)
    await c.query('COMMIT')
    return answer
  } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
}
const board = (user: string, retroId = CUR, role?: string) =>
  request(async (c) => (await c.query('SELECT to_jsonb(b) AS card FROM public.board_cards($1) b ORDER BY b.id', [retroId])).rows.map((r) => r.card as Card), { user, role })

describe('changing what a card says about its author', () => {
  it.each([[MOD, 'the moderator'], [MEMBER, 'a participant']])('nobody reveals the author of somebody else\'s card (%s, %s)', async (user) => {
    const card = user === MOD ? THEIRS : MINE
    await phase('discuss')
    await change(user, card, { author_revealed: true })
    expect((await stored(card)).author_revealed).toBe(false)
  })
  it('nobody takes over somebody else\'s card and rewrites it', async () => {
    await change(MOD, THEIRS, { author_id: MOD })
    await change(MOD, THEIRS, { content: 'rewritten' })
    expect(await stored()).toMatchObject({ author_id: MEMBER, content: SECRET })
  })
  it('nobody takes over and deletes somebody else\'s card', async () => {
    await change(MOD, THEIRS, { author_id: MOD })
    await api(db, MOD).from('retro_cards').delete().eq('id', THEIRS)
    expect(await stored()).toBeDefined()
  })
  it('nobody hands a card of their own to somebody else', async () => {
    await change(MOD, MINE, { author_id: MEMBER })
    expect((await stored(MINE)).author_id).toBe(MOD)
  })
  it('nobody writes a card in somebody else\'s name', async () => {
    await add(MOD, { author_id: MEMBER, author_revealed: true })
    expect(await stored(NEW)).toBeUndefined()
  })
  it('a card does not move to another retro', async () => {
    await change(MOD, THEIRS, { retro_id: NEXT })
    expect((await stored()).retro_id).toBe(CUR)
  })
  it('text of others cannot be overwritten or deleted directly', async () => {
    expect((await change(MOD, THEIRS, { content: 'x' })).error).not.toBeNull()
    await api(db, MOD).from('retro_cards').delete().eq('id', THEIRS)
    expect((await stored()).content).toBe(SECRET)
  })
  it('everybody groups every card, in every column', async () => {
    await phase('group')
    const { data } = await api(db, MOD).from('retro_groups').insert({ retro_id: CUR, name: 'g' }).select('*')
    const group = (data as { id: string }[])[0].id
    for (const user of [MOD, MEMBER]) for (const card of [MINE, THEIRS])
      expect((await change(user, card, { group_id: group, column_name: 'y' })).error).toBeNull()
    expect((await stored()).group_id).toBe(group)
  })
  it('one adds a card of one\'s own only while writing', async () => {
    expect((await add(MOD)).error).toBeNull()
    await api(db, MOD).from('retro_cards').delete().eq('id', NEW)
    await phase('group')
    expect((await add(MOD)).error).not.toBeNull()
  })
  it('the author reads and changes the own card', async () => {
    expect((await change(MEMBER, THEIRS, { content: 'better' })).error).toBeNull()
    expect((await stored()).content).toBe('better')
  })
  it('revealing cannot be undone', async () => {
    await change(MEMBER, THEIRS, { author_revealed: true })
    expect((await change(MEMBER, THEIRS, { author_revealed: false })).error).not.toBeNull()
    expect((await stored()).author_revealed).toBe(true)
  })
})

describe('who may change what: every column, every kind of person', () => {
  // Card THEIRS was written by MEMBER; MOD moderates and is not its author.
  const WHO = { author: MEMBER, moderator: MOD, participant: OUTSIDER, teammate: TEAMMATE, 'signed out': '' }
  const COLUMNS: Record<string, { to: () => Promise<unknown> | unknown; may: (keyof typeof WHO)[] }> = {
    id: { to: () => NEW, may: [] },
    retro_id: { to: () => NEXT, may: [] },
    author_id: { to: () => MOD, may: [] },
    participant_id: { to: () => entry(MOD), may: [] },
    created_at: { to: () => '2020-01-01T00:00:00+00:00', may: [] },
    content: { to: () => 'other text', may: ['author'] },
    author_revealed: { to: () => true, may: ['author'] },
    group_id: { to: () => GROUP, may: ['author', 'moderator', 'participant'] },
    column_name: { to: () => 'y', may: ['author', 'moderator', 'participant'] },
  }
  beforeEach(async () => {
    await seedGroups()
    // A group with fewer than two cards is dissolved.
    await db.seed('retro_cards', [1, 2].map(() => ({ retro_id: CUR, content: 'grouped', column_name: 'x', author_id: MOD, group_id: GROUP })))
    await db.seed('retro_participants', [{ retro_id: CUR, user_id: OUTSIDER }]) // takes part without being in the team
  })

  it('knows every column, so a new one has to be thought about', async () => {
    expect(Object.keys(await stored()).sort()).toEqual(Object.keys(COLUMNS).sort())
  })
  it.each(Object.keys(COLUMNS).flatMap((column) => ['write', 'discuss'].map((p) => [column, p])))('"%s" in the phase "%s"', async (column, p) => {
    await phase(p)
    const { to, may } = COLUMNS[column]
    const value = await to()
    for (const [who, user] of Object.entries(WHO)) {
      const before = await stored()
      const { error } = await change(user, THEIRS, { [column]: value })
      const allowed = (may as string[]).includes(who)
      expect([who, await stored()]).toEqual([who, allowed ? { ...before, [column]: value } : before])
      if (allowed) expect([who, error]).toEqual([who, null])
      else if (!['teammate', 'signed out'].includes(who)) expect([who, error?.message]).toEqual([who, expect.stringMatching(/belongs to its author|Cannot edit another participant's card content/)])
      await db.remove('retro_cards', THEIRS)
      await db.seed('retro_cards', [before as never])
    }
  })
  it('a forbidden change does not slip through together with an allowed one', async () => {
    for (const values of [{ group_id: GROUP, author_revealed: true }, { column_name: 'y', author_id: MOD }, { group_id: GROUP, content: 'x' }])
      expect((await change(MOD, THEIRS, values)).error?.code).toMatch(/42501|P0001/)
    expect(await stored()).toMatchObject({ group_id: null, column_name: 'x', author_revealed: false, author_id: MEMBER, content: SECRET })
    // Sending values that are already there changes nothing and is no reason to refuse.
    expect((await change(MOD, THEIRS, { group_id: GROUP, author_id: MEMBER, content: SECRET, author_revealed: false })).error).toBeNull()
  })
  it('a change of many cards at once is refused as a whole when one belongs to somebody else', async () => {
    expect((await api(db, MOD).from('retro_cards').update({ author_revealed: true }).eq('retro_id', CUR)).error?.code).toBe('42501')
    expect([(await stored(MINE)).author_revealed, (await stored()).author_revealed]).toEqual([false, false])
  })
  it.each(Object.entries(WHO))('deleting: the %s', async (who, user) => {
    await phase('discuss')
    await remove(user, THEIRS)
    expect((await stored()) === undefined).toBe(who === 'author')
  })
  it('the role is not a way around it: whoever takes over moderating gets no more rights', async () => {
    await db.patch('retros', CUR, { moderator_id: OUTSIDER, phase: 'discuss' })
    for (const values of [{ author_revealed: true }, { content: 'x' }, { author_id: OUTSIDER }]) expect((await change(OUTSIDER, THEIRS, values)).error).not.toBeNull()
    expect(await stored()).toMatchObject({ author_id: MEMBER, content: SECRET, author_revealed: false })
  })
})

describe('adding a card', () => {
  it('in one\'s own name, with or without one\'s own entry', async () => {
    expect((await add(MEMBER)).error).toBeNull()
    await db.remove('retro_cards', NEW)
    expect((await add(MEMBER, { participant_id: await entry(MEMBER) })).error).toBeNull()
  })
  it.each([
    ['somebody else as author', async () => ({ author_id: MOD })],
    ['no author', async () => ({ author_id: null })],
    ['the entry of somebody else', async () => ({ participant_id: await entry(MOD) })],
    ['one\'s own entry of another retro', async () => ({ participant_id: await entry(MEMBER, NEXT) })],
    ['a group of another retro', async () => ({ group_id: OTHER_GROUP })],
  ])('not with %s', async (_what, values) => {
    await seedGroups()
    expect((await add(MEMBER, await values())).error?.code).toBe('42501')
    expect(await stored(NEW)).toBeUndefined()
  })
  it('not by somebody who does not take part, nor signed out', async () => {
    for (const user of [TEAMMATE, OUTSIDER]) expect((await add(user)).error?.code).toBe('42501')
    expect((await add('', { author_id: null })).error?.code).toBe('42501')
  })
  it('an existing card is not replaced by adding one with its id', async () => {
    const upsert = (c: Session) => c.query(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id) VALUES ('${THEIRS}', '${CUR}', 'mine now', 'x', '${MOD}')
      ON CONFLICT (id) DO UPDATE SET content = excluded.content, author_id = excluded.author_id`)
    await expect(request(upsert, { user: MOD })).rejects.toThrow(/Cannot edit another|belongs to its author/)
    expect(await stored()).toMatchObject({ author_id: MEMBER, content: SECRET })
  })
})

describe('groups', () => {
  beforeEach(async () => { await seedGroups(); await phase('group') })
  it('a card does not go into a group of another retro, even if one takes part in both', async () => {
    for (const card of [MINE, THEIRS]) expect((await change(MOD, card, { group_id: OTHER_GROUP })).error?.code).toBe('42501')
    expect((await stored()).group_id).toBeNull()
  })
  it('a card that is already in one can be taken out, moved, and changed otherwise', async () => {
    await db.patch('retro_cards', THEIRS, { group_id: OTHER_GROUP })
    expect((await change(MEMBER, THEIRS, { content: 'still mine' })).error).toBeNull()
    expect((await change(MOD, THEIRS, { column_name: 'y' })).error).toBeNull()
    expect((await change(MOD, THEIRS, { group_id: null })).error).toBeNull()
    expect((await change(MOD, THEIRS, { group_id: GROUP })).error).toBeNull()
  })
  it.each(['asked for by a participant', 'because an author deletes a card'])('dissolving a group reaches the cards of others: %s', async (how) => {
    for (const card of [MINE, THEIRS]) await change(MOD, card, { group_id: GROUP })
    if (how.startsWith('asked')) {
      await change(MOD, MINE, { group_id: null })
      expect((await api(db, MOD).rpc('dissolve_group_if_empty', { p_group_id: GROUP })).error).toBeNull()
    } else expect((await remove(MOD, MINE)).error).toBeNull()
    expect((await stored()).group_id).toBeNull()
    expect((await db.rows('retro_groups')).map((g) => g.id)).toEqual([OTHER_GROUP])
  })
  it('deleting a group directly frees its cards, whoever wrote them', async () => {
    for (const card of [MINE, THEIRS]) await change(MOD, card, { group_id: GROUP })
    expect((await api(db, MOD).from('retro_groups').delete().eq('id', GROUP)).error).toBeNull()
    expect([(await stored()).group_id, (await stored()).content]).toEqual([null, SECRET])
  })
  it('two people move the same card at the same moment: both are saved, the later one stays', async () => {
    await db.patch('retro_cards', MINE, { group_id: GROUP }) // a group of one is dissolved
    const answers = await Promise.all([change(MOD, THEIRS, { group_id: GROUP }), change(MEMBER, THEIRS, { column_name: 'y' })])
    expect(answers.map((a) => a.error)).toEqual([null, null])
    expect(await stored()).toMatchObject({ group_id: GROUP, column_name: 'y', author_id: MEMBER })
  })
})

describe('cards without an author, from before accounts were required', () => {
  const GUEST = id(90)
  beforeEach(async () => {
    await db.seed('retro_cards', [{ id: NOBODYS, retro_id: CUR, content: 'old', column_name: 'x', author_id: null }])
    await db.seed('retro_participants', [{ retro_id: CUR, guest_id: GUEST }])
    await seedGroups()
  })
  it('nobody becomes their author, reveals or rewrites them; they can still be grouped', async () => {
    for (const values of [{ author_id: MOD }, { author_revealed: true }, { content: 'x' }]) expect((await change(MOD, NOBODYS, values)).error).not.toBeNull()
    expect((await change(MOD, NOBODYS, { group_id: GROUP })).error).toBeNull()
    expect(await stored(NOBODYS)).toMatchObject({ author_id: null, author_revealed: false, content: 'old', group_id: GROUP })
  })
  it('a visitor who is not signed in does not count as the author of a card without one', async () => {
    const guest = { role: 'anon', headers: { 'x-guest-id': GUEST } }
    const TRIES = [`content = 'x'`, 'author_revealed = true', `author_id = '${MOD}'`]
    // Visitors have not reached any card since 041: the rules read the participants, whom they cannot see.
    for (const set of [...TRIES, `column_name = 'y'`]) await request((c) => c.query(`UPDATE retro_cards SET ${set}`), guest)
    expect((await db.rows('retro_cards')).map((c) => [c.column_name, c.author_revealed])).toEqual([['x', false], ['x', false], ['x', false]])
    // Even if a rule let them in: "no author" and "nobody signed in" are not the same person.
    for (const set of TRIES) {
      const c = await db.pool.connect()
      try {
        await c.query(`BEGIN; CREATE POLICY open ON retro_cards USING (true); SET LOCAL ROLE anon`)
        await expect(c.query(`UPDATE retro_cards SET ${set} WHERE id = '${NOBODYS}'`)).rejects.toThrow(/belongs to its author/)
      } finally { await c.query('ROLLBACK'); c.release() }
    }
    expect(await stored(NOBODYS)).toMatchObject({ content: 'old', author_id: null, author_revealed: false })
  })
})

describe('board_cards(): what it tells whom', () => {
  const HIDDEN = ['lobby', 'review', 'write']
  beforeEach(async () => {
    await db.patch('retro_cards', THEIRS, { participant_id: await entry(MEMBER) })
    await db.seed('retro_cards', [{ id: ELSEWHERE, retro_id: NEXT, content: 'other retro', column_name: 'x', author_id: MEMBER }])
    // Taking part in another retro must not count for this one.
    await db.seed('retro_participants', [{ retro_id: NEXT, user_id: TEAMMATE }, { retro_id: FOREIGN, user_id: OUTSIDER }])
  })
  it.each(PHASE_ORDER)('in the phase "%s"', async (p) => {
    await phase(p)
    const hidden = HIDDEN.includes(p)
    const all = [await stored(MINE), await stored()]
    const masked = (c: Card) => ({ ...c, content: hidden ? '' : c.content, author_id: null, participant_id: null })
    expect(await board(MOD)).toEqual([all[0], masked(all[1])]) // moderating makes no difference
    expect(await board(MEMBER)).toEqual([masked(all[0]), all[1]])
    expect(await board(TEAMMATE)).toEqual(hidden ? [] : all.map(masked))
    expect(await board(OUTSIDER)).toEqual([])
    expect(await board('')).toEqual([])
    await expect(board('', CUR, 'anon')).rejects.toThrow(/permission denied/)
  })
  it('a phase it does not know hides the texts', async () => {
    const c = await db.pool.connect()
    try {
      await c.query(`BEGIN; ALTER TABLE retros DROP CONSTRAINT IF EXISTS retros_phase_check; UPDATE retros SET phase = 'something new' WHERE id = '${CUR}'`)
      for (const [user, texts] of [[MOD, ['my own', '']], [TEAMMATE, []]]) {
        await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
        expect((await c.query(`SELECT content FROM board_cards('${CUR}') ORDER BY id`)).rows.map((r) => r.content)).toEqual(texts)
      }
    } finally { await c.query('ROLLBACK'); c.release() }
  })
  it('going back to writing hides the texts again', async () => {
    await phase('group')
    expect((await board(MOD))[1].content).toBe(SECRET)
    await phase('write')
    expect((await board(MOD))[1].content).toBe('')
  })
  it('a revealed author is told to everybody who reads the card; the text stays hidden while writing', async () => {
    await change(MEMBER, THEIRS, { author_revealed: true })
    expect((await board(MOD))[1]).toMatchObject({ author_id: MEMBER, author_revealed: true, content: '' })
    await phase('discuss')
    for (const user of [MOD, TEAMMATE]) expect((await board(user))[1]).toMatchObject({ author_id: MEMBER, participant_id: await entry(MEMBER), content: SECRET })
  })
  it('somebody who takes part without being in the team reads like every participant', async () => {
    await db.seed('retro_participants', [{ retro_id: CUR, user_id: OUTSIDER }])
    expect((await board(OUTSIDER)).map((c) => [c.content, c.author_id])).toEqual([['', null], ['', null]])
    await phase('vote')
    expect((await board(OUTSIDER)).map((c) => c.content)).toEqual(['my own', SECRET])
  })
  it('a card without an author is nobody\'s own, and its text is not given away', async () => {
    await db.seed('retro_cards', [{ id: NOBODYS, retro_id: CUR, content: 'old', column_name: 'x', author_id: null }])
    for (const user of [MOD, MEMBER]) expect((await board(user)).find((c) => c.id === NOBODYS)).toMatchObject({ content: '', author_id: null })
  })
  it('only cards of the retro asked for; nothing for a retro that does not exist', async () => {
    expect((await board(MEMBER, NEXT)).map((c) => c.id)).toEqual([ELSEWHERE])
    expect(await board(MOD, NEW)).toEqual([])
  })
  it('returns every column of the table, so a new one has to be thought about', async () => {
    expect(Object.keys((await board(MOD))[0]).sort()).toEqual(Object.keys(await stored()).sort())
  })
  it('changes nothing about reading the table: 069 does not close it', async () => {
    const { data } = await api(db, TEAMMATE).from('retro_cards').select('*').eq('retro_id', CUR)
    expect((data as Card[]).map((c) => c.content).sort()).toEqual([SECRET, 'my own'].sort())
  })
})

describe('everything the application does with cards still works', () => {
  // The version that is live has the same server actions as this one; the other is from before 059.
  const versions = OLD ? ['this version', 'the version from before 059'] : ['this version']
  it.each(versions)('a whole retro: %s', async (version) => {
    const from = async (name: string) => (await import(/* @vite-ignore */ `${OLD}/src/app/actions/${name}.ts`)) as object
    const app = (version === 'this version' ? { ...retroActions, ...voteActions(() => db), ...cardActions }
      : { ...(await from('retro')), ...(await from('vote')), ...(await from('card')) }) as typeof retroActions & ReturnType<typeof voteActions> & typeof cardActions
    const as = (user: string) => { db.user = user; return app }
    const now = async () => (await db.rows('retros')).find((r) => r.id === CUR)!.phase as Phase
    const forward = async () => expect(await as(MOD).advancePhase(CUR, await now())).toMatchObject({ success: true })
    const back = async () => expect(await as(MOD).goToPreviousPhase(CUR, await now())).toMatchObject({ success: true })
    await db.sql(`UPDATE action_items SET completed = true WHERE retro_id = '${PREV}'`)
    await db.patch('retros', CUR, { phase: 'write', config: settings })

    // Writing: add, edit, delete one's own; nobody else's.
    const added = await as(MEMBER).createCard(CUR, 'first', 'x')
    expect(added.error).toBeUndefined()
    const card = (added.card as Card).id
    expect((await as(MOD).createCard(CUR, 'second', 'y')).error).toBeUndefined()
    expect(await as(MEMBER).updateCardContent(card, 'first, edited')).toEqual({ success: true })
    expect(await as(MOD).updateCardContent(card, 'x')).not.toHaveProperty('success', true)
    expect(await stored(card)).toMatchObject({ content: 'first, edited', author_id: MEMBER, author_revealed: false })
    expect(await as(MEMBER).deleteCard(THEIRS)).toEqual({ success: true })
    await as(MEMBER).deleteCard(MINE)
    expect(await stored(MINE)).toBeDefined()

    // Grouping, the way the page does it: a group, both cards, one out again, dissolve; then back to writing and forward.
    await forward()
    const { data } = await api(db, MEMBER).from('retro_groups').insert({ retro_id: CUR, name: 'Group' }).select('*')
    const group = (data as { id: string }[])[0].id
    for (const c of [card, MINE]) expect((await change(MEMBER, c, { group_id: group, column_name: 'x' })).error).toBeNull()
    await back()
    expect(await as(MEMBER).updateCardContent(card, 'edited again')).toEqual({ success: true })
    await forward()
    expect((await change(MOD, card, { group_id: null, column_name: 'y' })).error).toBeNull()
    expect((await api(db, MOD).rpc('dissolve_group_if_empty', { p_group_id: group })).error).toBeNull()
    expect((await db.rows('retro_cards')).map((c) => c.group_id)).toEqual([null, null, null])

    // Voting, discussing, revealing.
    await forward()
    expect((await as(MEMBER).createVote(CUR, card)).error).toBeUndefined()
    await forward()
    expect(await as(MOD).setDiscussionCard(CUR, card)).toEqual({ success: true })
    expect(await as(MOD).revealCardAuthor(card)).toEqual({ error: 'Not your card' })
    expect(await as(MEMBER).revealCardAuthor(card)).toEqual({ success: true })
    expect(await as(MEMBER).revealCardAuthor(card)).toEqual({ success: true }) // a double click
    await forward()
    expect(await now()).toBe('summary')
    expect(await stored(card)).toMatchObject({ content: 'edited again', author_id: MEMBER, author_revealed: true })
    expect(await as(MOD).archiveRetro(CUR)).toEqual({})
  })
  it('saving the same card twice after a lost answer succeeds once, and does not touch the card of somebody else', async () => {
    db.user = MOD
    expect((await cardActions.createCard(CUR, 'again', 'x', NEW)).error).toBeUndefined()
    expect(await cardActions.createCard(CUR, 'again', 'x', NEW)).toMatchObject({ card: { id: NEW, content: 'again' } })
    expect(await cardActions.createCard(CUR, 'x', 'x', THEIRS)).toEqual({ error: 'Could not save card' })
    expect(await stored()).toMatchObject({ author_id: MEMBER, content: SECRET })
  })
  it('the cards of somebody who left the team stay as they are, and nobody else gets them', async () => {
    await db.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
    expect((await db.rows('retro_participants')).some((p) => p.user_id === MEMBER)).toBe(false)
    for (const user of [MEMBER, MOD]) for (const values of [{ content: 'x' }, { author_revealed: true }]) await change(user, THEIRS, values)
    expect(await stored()).toMatchObject({ author_id: MEMBER, content: SECRET, author_revealed: false })
  })
  it('what the database does by itself is not a request: retros and entries that go take their cards along', async () => {
    await db.patch('retro_cards', THEIRS, { participant_id: await entry(MEMBER) })
    expect((await api(db, MEMBER).from('team_members').delete().eq('user_id', MEMBER)).error).toBeNull()
    expect([await stored(), (await stored(MINE)).id]).toEqual([undefined, MINE])
    await db.remove('retros', CUR)
    expect(await stored(MINE)).toBeUndefined()
  })
  it('an administrator can still correct anything by hand', async () => {
    await db.patch('retro_cards', THEIRS, { author_id: MOD, author_revealed: true, retro_id: NEXT })
    expect(await stored()).toMatchObject({ author_id: MOD, author_revealed: true, retro_id: NEXT })
    await db.sql(`INSERT INTO retro_cards (retro_id, content, column_name) VALUES ('${CUR}', 'by hand', 'x')`)
  })
})

describe('applying, repeating and undoing it', () => {
  async function inTransaction(fn: (c: Session) => Promise<void>, name = 'review_069') {
    const other = name === 'review_069' ? db : await createReviewDb(name)
    const c = await other.pool.connect()
    try { await c.query('BEGIN'); await fn(c) } finally {
      await c.query('ROLLBACK'); c.release()
      if (other !== db) await other.pool.end()
    }
  }
  /** Every row of every table, and every definition that the files could touch. */
  const data = async (c: Session) => (await c.query(`
    SELECT x.t, x.rows FROM (VALUES ('retros'), ('retro_votes'), ('retro_cards'), ('retro_groups'), ('retro_participants'), ('retro_presence'),
      ('action_items'), ('teams'), ('team_members'), ('users'), ('invite_links'), ('retro_templates')) AS n(t)
    CROSS JOIN LATERAL (SELECT n.t, query_to_xml(format('SELECT * FROM public.%I ORDER BY 1, 2', n.t), true, true, '')::text AS rows) x`)).rows
  const catalog = async (c: Session) => (await c.query(`
    SELECT 'function ' || p.oid::regprocedure AS what, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy ' || tablename || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies
    UNION ALL SELECT 'table ' || oid::regclass, coalesce(relacl::text, '') || relrowsecurity::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
    ORDER BY 1`)).rows
  /** What was possible before 069 and stays as it is. */
  const seedHistory = async () => {
    await seedGroups()
    await db.patch('retro_cards', MINE, { group_id: OTHER_GROUP })
    await db.patch('retro_cards', THEIRS, { participant_id: await entry(MOD), author_revealed: true })
    await db.seed('retro_cards', [
      { id: NOBODYS, retro_id: CUR, content: 'old', column_name: 'x', author_id: null },
      { id: ELSEWHERE, retro_id: CUR, content: 'of somebody who left', column_name: 'x', author_id: OUTSIDER },
    ])
    // A guest from before accounts were required: nothing unusual.
    await db.seed('retro_participants', [{ id: id(91), retro_id: CUR, guest_id: id(90) }])
    await db.patch('retro_cards', NOBODYS, { participant_id: id(91) })
  }
  const preflight = async (c: Session) =>
    Object.fromEntries((await c.query(PREFLIGHT)).rows.filter((r) => r.status !== 'ok').map((r) => [r.check_id, r.status]))

  it.each(['review_069', 'baseline_062'])('undo restores exactly what was there, repeating changes nothing, and no row is touched by any of it (%s)', async (name) => {
    if (name === 'review_069') await seedHistory()
    await inTransaction(async (c) => {
      const [rows, applied] = [await data(c), await catalog(c)]
      if (name === 'review_069') expect(JSON.stringify(rows).length).toBeGreaterThan(2000)
      await c.query(inside(UNDO))
      const without = await catalog(c)
      const names = (from: typeof without, other: typeof without) =>
        from.filter((x) => other.find((y) => y.what === x.what)?.is !== x.is).map((x) => x.what)
      expect(names(applied, without)).toEqual(['function board_cards(uuid)', 'function protect_card_owner()', 'trigger retro_cards.protect_card_owner'])
      expect(names(without, applied)).toEqual([])
      await c.query(inside(UNDO))
      expect(await catalog(c)).toEqual(without)
      await c.query(inside(M069))
      expect(await catalog(c)).toEqual(applied)
      await c.query(inside(M069))
      expect(await catalog(c)).toEqual(applied)
      expect(await data(c)).toEqual(rows)
    }, name)
  })
  it('undone, everything that 069 refuses is possible again', () => inTransaction(async (c) => {
    await c.query(inside(UNDO))
    await c.query(`SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true)`)
    await c.query('SET LOCAL ROLE authenticated')
    await c.query(`UPDATE retro_cards SET author_revealed = true WHERE id = '${THEIRS}'`)
    await c.query(`UPDATE retro_cards SET author_id = '${MOD}' WHERE id = '${THEIRS}'`)
    await c.query(`UPDATE retro_cards SET content = 'taken' WHERE id = '${THEIRS}'`)
    expect((await c.query(`SELECT author_id, content FROM retro_cards WHERE id = '${THEIRS}'`)).rows).toEqual([{ author_id: MOD, content: 'taken' }])
  }))
  it.each([
    ['a trigger of 051 is switched off', 'ALTER TABLE retro_cards DISABLE TRIGGER no_content_overwrite'],
    ['a trigger of 051 is missing', 'DROP TRIGGER no_unreveal ON retro_cards'],
    ['a trigger of 051 has another function', 'DROP TRIGGER no_unreveal ON retro_cards; CREATE TRIGGER no_unreveal BEFORE UPDATE ON retro_cards FOR EACH ROW EXECUTE FUNCTION prevent_card_content_overwrite()'],
    ['the rule for deleting is missing', 'DROP POLICY "Authors can delete own cards" ON retro_cards'],
  ])('stops without changing anything when %s', (_what, change) => inTransaction(async (c) => {
    await c.query(inside(UNDO)); await c.query(change)
    const before = await catalog(c)
    await c.query('SAVEPOINT s')
    await expect(c.query(inside(M069))).rejects.toThrow(/Nothing was changed/)
    await c.query('ROLLBACK TO s')
    expect(await catalog(c)).toEqual(before)
  }))
  it.each([['069', M069], ['the undo', UNDO]])('%s gives up after 5 seconds behind an open change, and changes nothing', async (_what, sql) => {
    const [c, other] = [await db.pool.connect(), await db.pool.connect()]
    try {
      const before = await catalog(c)
      await other.query(`BEGIN; UPDATE retro_cards SET column_name = 'busy' WHERE id = '${MINE}'`)
      await expect(c.query(sql)).rejects.toThrow(/lock timeout/)
      await c.query('ROLLBACK')
      await other.query('ROLLBACK')
      expect(await catalog(c)).toEqual(before)
    } finally { c.release(); other.release() }
  })

  describe('the preflight', () => {
    it.each(['review_069', 'baseline_062'])('says GO before 069, IN PLACE after it, and GO again after undoing it (%s)', (name) => inTransaction(async (c) => {
      expect(await preflight(c)).toEqual({ 'Q-00': 'IN PLACE', 'Q-05': 'complete' })
      await c.query(inside(UNDO))
      expect(await preflight(c)).toEqual({ 'Q-00': 'GO', 'Q-05': 'not there' })
    }, name))
    it('changes nothing: it runs in a read-only transaction, and returns no texts', async () => {
      await seedHistory()
      await inTransaction(async (c) => {
        await c.query('SET TRANSACTION READ ONLY')
        const { rows } = await c.query(PREFLIGHT)
        expect(rows).toHaveLength(15)
        expect(JSON.stringify(rows)).not.toContain(SECRET)
      })
    })
    it('counts old cards that do not fit and says LOOK; those without an author are only mentioned', async () => {
      await seedHistory()
      await inTransaction(async (c) => {
        await c.query(inside(UNDO))
        expect(await preflight(c)).toEqual({ 'Q-00': 'LOOK', 'Q-05': 'not there', 'Q-10': 'unexpected', 'Q-11': 'unexpected' })
        const found = Object.fromEntries((await c.query(PREFLIGHT)).rows.map((r) => [r.check_id, r.details]))
        expect([found['Q-10'], found['Q-11'], found['Q-12'], found['Q-13']]).toEqual([[MINE], [THEIRS], [NOBODYS], [ELSEWHERE]])
      })
    })
    // Production got this function without the comment line that 051 has inside it.
    const M051 = file('migrations/051_prod_fixes.sql').replace(/\r/g, '')
    const DISSOLVE = M051.slice(M051.indexOf('CREATE OR REPLACE FUNCTION public.dissolve_group_if_empty'), M051.indexOf('GRANT EXECUTE ON FUNCTION public.dissolve_group_if_empty'))
    const LIVE = DISSOLVE.replace(/^ *--.*\n/gm, '')
    it('accepts the function for dissolving groups as production has it, but no other change of it', async () => {
      expect(LIVE).not.toBe(DISSOLVE)
      await inTransaction(async (c) => {
        await c.query(inside(UNDO)); await c.query(LIVE)
        expect(await preflight(c)).toEqual({ 'Q-00': 'GO', 'Q-05': 'not there' })
        await c.query(inside(M069))
        expect(await preflight(c)).toEqual({ 'Q-00': 'IN PLACE', 'Q-05': 'complete' })
        await c.query(inside(UNDO))
        for (const other of [LIVE.replace('<= 1', '<= 2'), LIVE.replace('auth.uid()', 'user_id'), LIVE.replace('SECURITY DEFINER', 'SECURITY INVOKER')]) {
          expect(other).not.toBe(LIVE)
          await c.query(other)
          expect(await preflight(c)).toMatchObject({ 'Q-00': 'STOP', 'Q-03': 'unexpected' })
        }
      })
    })
    it.each([
      ['a table is missing', 'DROP TABLE retro_groups CASCADE', { 'Q-02': 'missing', 'Q-10': 'unknown' }],
      ['a column is missing', 'ALTER TABLE retro_cards DROP COLUMN author_revealed CASCADE', { 'Q-02': 'missing' }],
      ['row level security is off', 'ALTER TABLE retro_cards DISABLE ROW LEVEL SECURITY', { 'Q-02': 'unexpected' }],
      ['a function of 051 has another body', 'CREATE OR REPLACE FUNCTION prevent_unrevealing_card() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$', { 'Q-03': 'unexpected' }],
      ['a trigger of 051 is switched off', 'ALTER TABLE retro_cards DISABLE TRIGGER no_unreveal', { 'Q-04': 'switched off' }],
      ['a trigger of 051 is missing', 'DROP TRIGGER no_content_overwrite ON retro_cards', { 'Q-04': 'missing' }],
      ['something else has a name of 069', 'CREATE FUNCTION board_cards(p_retro_id uuid) RETURNS SETOF retro_cards LANGUAGE sql AS $$ SELECT * FROM retro_cards $$', { 'Q-05': 'unexpected' }],
      ['one part of 069 is there', M069.slice(M069.indexOf('CREATE OR REPLACE FUNCTION public.board_cards'), M069.indexOf('REVOKE ALL')), { 'Q-05': 'partial' }],
      ['a rule for cards is missing', 'DROP POLICY "Participants can update any card" ON retro_cards', { 'Q-08': 'unexpected' }],
      ['there is another rule for cards', 'CREATE POLICY more ON retro_cards FOR DELETE USING (true)', { 'Q-08': 'unexpected' }],
      ['the rule for deleting lets others delete', 'ALTER POLICY "Authors can delete own cards" ON retro_cards USING (true)', { 'Q-08': 'unexpected' }],
    ])('says STOP when %s', (_what, change, found) => inTransaction(async (c) => {
      await c.query(inside(UNDO)); await c.query(change)
      expect(await preflight(c)).toMatchObject({ 'Q-00': 'STOP', ...found })
    }))
    it.each([
      ['the trigger is gone', 'DROP TRIGGER protect_card_owner ON retro_cards', 'partial'],
      ['the trigger is switched off', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_card_owner', 'unexpected'],
      ['the trigger does not see new cards', 'DROP TRIGGER protect_card_owner ON retro_cards; CREATE TRIGGER protect_card_owner BEFORE UPDATE ON retro_cards FOR EACH ROW EXECUTE FUNCTION protect_card_owner()', 'unexpected'],
      ['the reading function was changed by hand', 'CREATE OR REPLACE FUNCTION board_cards(p_retro_id uuid) RETURNS TABLE (id uuid, retro_id uuid, content text, column_name text, group_id uuid, participant_id uuid, author_id uuid, author_revealed boolean, created_at timestamptz) LANGUAGE sql SECURITY DEFINER AS $$ SELECT id, retro_id, content, column_name, group_id, participant_id, author_id, author_revealed, created_at FROM retro_cards $$', 'unexpected'],
    ])('says STOP, not IN PLACE, when after 069 %s, and lists the parts', (_what, change, status) => inTransaction(async (c) => {
      await c.query(change)
      expect(await preflight(c)).toMatchObject({ 'Q-00': 'STOP', 'Q-05': status })
      expect((await c.query(PREFLIGHT)).rows.find((r) => r.check_id === 'Q-05')!.details).toHaveLength(3)
    }))
    it('says LOOK when there is an unknown trigger', () => inTransaction(async (c) => {
      await c.query(inside(UNDO))
      await c.query('CREATE TRIGGER mine BEFORE UPDATE ON retro_cards FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()')
      expect(await preflight(c)).toEqual({ 'Q-00': 'LOOK', 'Q-05': 'not there', 'Q-07': 'unexpected' })
    }))
    it('line ends of the pasted files do not matter', () => inTransaction(async (c) => {
      await c.query(inside(UNDO).replace(/\r?\n/g, '\r\n'))
      expect((await preflight(c))['Q-00']).toBe('GO')
      await c.query(inside(M069).replace(/\r?\n/g, '\r\n'))
      expect((await preflight(c))['Q-00']).toBe('IN PLACE')
    }))
  })
})
