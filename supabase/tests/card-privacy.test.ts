/**
 * PR 8 (RN-013, RN-014): what the database lets a signed-in person read and
 * change about somebody else's card, asked the way a browser can ask it.
 * GAP: failed before the migration. GUARD: held before it, too, and has to keep holding.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, CUR, MEMBER, MOD, OUTSIDER, reset, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [MINE, THEIRS] = [id(70), id(71)]
/** In the team, but never opened this retro. */
const TEAMMATE = id(4)
const SECRET = 'a thought nobody else should read yet'
const AFTER_WRITE = ['group', 'vote', 'discuss', 'summary']

let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  // The API always sets this; without it the rule for updates (023) stops with an error, and a refusal would prove nothing.
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('users', [{ id: TEAMMATE, email: 'u4@example.test', full_name: 'U4' }])
  await db.seed('team_members', [{ team_id: TEAM, user_id: TEAMMATE }])
  await db.seed('retro_cards', [
    { id: MINE, retro_id: CUR, content: 'my own', column_name: 'x', author_id: MOD },
    { id: THEIRS, retro_id: CUR, content: SECRET, column_name: 'x', author_id: MEMBER },
  ])
  await phase('write')
})

const phase = (p: string) => db.patch('retros', CUR, { phase: p })
type Card = { id: string; content?: string | null; author_id?: string | null; author_revealed: boolean; retro_id: string; group_id: string | null }
// Since 070 the table refuses "every column"; the browser, like the application, asks board_cards(). What the table still answers: card-reading.test.ts.
const read = async (user: string) => ((await api(db, user).rpc('board_cards', { p_retro_id: CUR })).data ?? []) as Card[]
const seen = async (user: string, card = THEIRS) => (await read(user)).find((c) => c.id === card)
const stored = async (card = THEIRS) => (await db.rows('retro_cards')).find((c) => c.id === card) as unknown as Card
const change = (user: string, card: string, values: object) => api(db, user).from('retro_cards').update(values).eq('id', card)

describe('RN-013: the text of a card while people write', () => {
  it('GAP another participant does not get it, the moderator included', async () => {
    await phase('write')
    expect((await seen(MOD))?.content ?? '').not.toContain(SECRET)
  })
  it('GAP a team member who does not take part does not get it', async () => {
    expect((await seen(TEAMMATE))?.content ?? '').not.toContain(SECRET)
  })
  it('GAP a filter on the text does not answer either', async () => {
    const { data } = await api(db, MOD).from('retro_cards').select('id').eq('content', SECRET)
    expect(data ?? []).toEqual([])
  })
  it('GAP the same holds after going back from grouping to writing', async () => {
    await phase('group'); await phase('write')
    expect((await seen(MOD))?.content ?? '').not.toContain(SECRET)
  })
  it('GUARD the author reads and changes the own card', async () => {
    expect((await seen(MEMBER))?.content).toBe(SECRET)
    expect((await change(MEMBER, THEIRS, { content: 'better' })).error).toBeNull()
    expect((await stored()).content).toBe('better')
  })
  it.each(AFTER_WRITE)('GUARD everybody in the team reads it in "%s"', async (p) => {
    await phase(p)
    for (const user of [MOD, MEMBER, TEAMMATE]) expect((await seen(user))?.content).toBe(SECRET)
  })
  it('GUARD people outside the team and signed-out visitors get nothing', async () => {
    for (const user of [OUTSIDER, '']) expect(await read(user)).toEqual([])
  })
})

describe('RN-014: who wrote a card', () => {
  it.each(['write', ...AFTER_WRITE])('GAP others do not learn it in "%s" before it is revealed', async (p) => {
    await phase(p)
    for (const user of [MOD, TEAMMATE]) expect((await seen(user))?.author_id ?? null).toBeNull()
  })
  it('GAP a filter on the author does not answer either', async () => {
    await phase('discuss')
    const { data } = await api(db, MOD).from('retro_cards').select('id').eq('author_id', MEMBER)
    expect(data ?? []).toEqual([])
  })
  it('GUARD the author recognises the own card, and everybody a revealed one', async () => {
    await phase('discuss')
    expect((await seen(MEMBER))?.author_id).toBe(MEMBER)
    expect((await change(MEMBER, THEIRS, { author_revealed: true })).error).toBeNull()
    expect(await seen(MOD)).toMatchObject({ author_id: MEMBER, author_revealed: true })
  })
  it('GUARD revealing cannot be undone', async () => {
    await change(MEMBER, THEIRS, { author_revealed: true })
    expect((await change(MEMBER, THEIRS, { author_revealed: false })).error).not.toBeNull()
  })
})

// Added with the product decisions for phase 2; stricter than the test above, which allows an empty placeholder.
describe('decision: members of the team who have not joined', () => {
  it('GAP get no cards at all while others write, not even placeholders', async () => {
    expect(await read(TEAMMATE)).toEqual([])
  })
  it('GAP nor after going back from grouping to writing', async () => {
    await phase('group'); await phase('write')
    expect(await read(TEAMMATE)).toEqual([])
  })
})
