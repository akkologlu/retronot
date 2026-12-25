/** Migration 079: the moderator asks, everybody answers once, the totals come at the end and from three answers on. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, inChangeFeed, leaveTeam, MEMBER, MOD, NEXT, OUTSIDER, PEOPLE, reset, rightsOn, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [P1, P2] = [id(701), id(702)]
type Poll = { id: string; question: string; options: string[]; open: boolean; answered: number; mine: number | null; counts: number[] | null }
type Answer = Promise<{ data: Poll[]; error: { code: string; hint?: string; message: string } | null }>

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await db.patch('retros', CUR, { phase: 'discuss' })
})
const start = (user: string, poll = P1, options: unknown = ['Yes', 'No'], question = 'Ready to move on?', retro = CUR) =>
  api(db, user).rpc('start_poll', { p_retro_id: retro, p_poll_id: poll, p_question: question, p_options: options }) as Answer
const close = (user: string, poll = P1) => api(db, user).rpc('close_poll', { p_poll_id: poll }) as Answer
const answer = (user: string, choice: number, poll = P1) => api(db, user).rpc('answer_poll', { p_poll_id: poll, p_choice: choice }) as Answer
const read = async (user: string, retro = CUR) => (await api(db, user).rpc('polls_of_retro', { p_retro_id: retro })).data as Poll[]
const START = (poll: string) => `SELECT start_poll('${CUR}', '${poll}', 'Q', '{a,b}')`
const ANSWER = (n: number) => `SELECT answer_poll('${P1}', ${n})`
const FINISH = `UPDATE retros SET phase = 'summary' WHERE id = '${CUR}'`

describe('starting and closing', () => {
  it('is for who moderates now', async () => {
    for (const user of [MEMBER, PEOPLE[0], OUTSIDER]) expect((await start(user)).error?.code).toBe('42501')
    expect((await start(MOD)).data).toEqual([{ id: P1, question: 'Ready to move on?', options: ['Yes', 'No'], open: true, answered: 0, mine: null, counts: null }])
    expect((await close(MEMBER)).error).toMatchObject({ code: '42501', hint: 'moderator' })
    // The role moves on, and with it the poll.
    await db.patch('retros', CUR, { moderator_id: MEMBER })
    expect((await close(MOD)).error).toMatchObject({ code: '42501', hint: 'moderator' })
    expect((await close(MEMBER)).data[0]).toMatchObject({ open: false })
    expect((await start(MEMBER, P2)).error).toBeNull()
  })
  it('one open poll, however many requests come together; the same request twice starts one', async () => {
    const answers = await Promise.all([start(MOD, P1), start(MOD, P2), start(MOD, id(703)), start(MOD, id(704))])
    expect(answers.filter((a) => a.error === null)).toHaveLength(1)
    for (const a of answers.filter((x) => x.error)) expect(a.error).toMatchObject({ code: '23505', hint: 'open' })
    const [{ id: started }] = await read(MOD)
    expect((await start(MOD, started)).error).toBeNull()
    expect(await db.rows('retro_polls')).toHaveLength(1)
  })
  it('two starts that meet: the second waits and is told', async () => {
    const [one, two] = await meet(db, [MOD, START(P1)], [MOD, START(P2)])
    expect(one.error).toBeUndefined()
    expect(two.error).toMatchObject({ code: '23505', hint: 'open' })
    await close(MOD)
    const [three, four] = await meet(db, [MOD, START(P2)], [MOD, START(P2)])
    expect([three.error, four.error]).toEqual([undefined, undefined])
  })
  it('an id that belongs to another retro tells nothing and starts nothing', async () => {
    await db.patch('retros', NEXT, { phase: 'discuss' })
    await start(MEMBER, P1, ['a', 'b'], 'Secret?', NEXT)
    const a = await start(MOD, P1)
    expect(a.error?.code).toBe('23505')
    expect(JSON.stringify(a)).not.toContain('Secret')
    expect(await read(MOD)).toEqual([])
  })
  it('closing twice is closing once', async () => {
    await start(MOD)
    expect((await Promise.all([close(MOD), close(MOD)])).every((a) => a.error === null)).toBe(true)
  })
  it.each([
    ['one option', ['a']], ['seven options', ['a', 'b', 'c', 'd', 'e', 'f', 'g']], ['an empty option', ['a', ' ']], ['the same option twice', ['a', 'A ']],
    ['a long option', ['a', 'x'.repeat(81)]], ['no options', []], ['a missing option', ['a', null]], ['nothing', null],
  ])('refuses %s', async (_what, options) => expect((await start(MOD, P1, options)).error?.code).toMatch(/^23(514|502)$/))
  it('refuses a question that is empty or too long, and takes one of 200 characters and six options', async () => {
    for (const q of ['', '  ', 'x'.repeat(201)]) expect((await start(MOD, P1, ['a', 'b'], q)).error?.code).toBe('23514')
    expect((await start(MOD, P1, ['1', '2', '3', '4', '5', '6'], ` ${'x'.repeat(200)} `)).error).toBeNull()
  })
  it('twenty polls in a retro at most', async () => {
    await db.sql(`INSERT INTO retro_polls (id, retro_id, question, options, closed_at, answered) SELECT gen_random_uuid(), $1, 'q', '{a,b}', now(), 0 FROM generate_series(1, 20)`, [CUR])
    expect((await start(MOD)).error).toMatchObject({ code: '23514', hint: 'limit' })
  })
  it.each([['lobby', false], ['review', true], ['write', true], ['group', true], ['vote', true], ['discuss', true], ['summary', false]])('in %s: %s', async (phase, open) => {
    await db.patch('retros', CUR, { phase })
    expect((await start(MOD)).error).toEqual(open ? null : expect.objectContaining({ code: '42501', hint: 'phase' }))
  })
  it('never moves the retro', async () => {
    const before = await db.rows('retros')
    await start(MOD)
    for (const p of PEOPLE) await answer(p, 1)
    await close(MOD)
    expect(await db.rows('retros')).toEqual(before)
  })
})

describe('answering', () => {
  beforeEach(async () => { await start(MOD, P1, ['Agree', 'Neutral', 'Disagree']) })
  it('one answer for each person, which can be changed; others learn only how many', async () => {
    await answer(MEMBER, 1)
    expect((await answer(MEMBER, 3)).data[0]).toMatchObject({ mine: 3, answered: 1, counts: null })
    await Promise.all([1, 2, 3, 1].map((n) => answer(MEMBER, n)))
    for (const p of PEOPLE) await answer(p, 2)
    expect(await db.rows('retro_poll_answers')).toHaveLength(7)
    // Also not to who asked.
    expect((await read(MOD))[0]).toMatchObject({ open: true, mine: null, answered: 7, counts: null })
  })
  it('only an option of this poll', async () => {
    for (const n of [0, 4, -1, 7]) expect((await answer(MEMBER, n)).error?.code).toBe('22023')
    expect((await answer(MEMBER, null as never)).error?.code).toBe('22023')
  })
  it('not from outside, not after leaving, not after the end', async () => {
    expect(await answer(OUTSIDER, 1)).toMatchObject({ error: { code: '42501', message: 'Poll not found' } })
    expect(await answer(OUTSIDER, 1, id(999))).toMatchObject({ error: { code: '42501', message: 'Poll not found' } })
    expect(await read(OUTSIDER)).toEqual([])
    await leaveTeam(db, PEOPLE[0])
    expect((await answer(PEOPLE[0], 1)).error?.code).toBe('42501')
    expect(await read(PEOPLE[0])).toEqual([])
    await close(MOD)
    expect(await answer(MEMBER, 1)).toMatchObject({ error: { code: '42501', hint: 'phase' } })
  })
  it('an answer on its way still counts: closing waits for it', async () => {
    await answer(PEOPLE[0], 1); await answer(PEOPLE[1], 1)
    const [a, c] = await meet(db, [PEOPLE[2], ANSWER(3)], [MOD, `SELECT close_poll('${P1}')`])
    expect([a.error, c.error]).toEqual([undefined, undefined])
    expect((await read(MOD))[0]).toMatchObject({ answered: 3, counts: [2, 0, 1] })
  })
  it('an answer that comes while the poll closes is refused', async () => {
    const [c, a] = await meet(db, [MOD, `SELECT close_poll('${P1}')`], [PEOPLE[2], ANSWER(3)])
    expect(c.error).toBeUndefined()
    expect(a.error).toMatchObject({ code: '42501', hint: 'phase' })
    expect(await db.rows('retro_poll_answers')).toEqual([])
  })
  it('somebody who is removed while they answer does not count', async () => {
    const [, a] = await meet(db, [undefined, `DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${PEOPLE[2]}'`], [PEOPLE[2], ANSWER(1)])
    expect(a.error?.code).toBe('42501')
  })
})

describe('the result', () => {
  beforeEach(async () => { await start(MOD, P1, ['a', 'b', 'c']) })
  it.each([0, 1, 2])('%i answers: only their number', async (n) => {
    for (const p of PEOPLE.slice(0, n)) await answer(p, 2)
    expect((await close(MOD)).data[0]).toMatchObject({ open: false, answered: n, mine: null, counts: null })
    expect((await db.rows('retro_polls'))[0].counts).toBeNull()
  })
  it('3 answers: the totals, the same for everybody, and no single answer is left', async () => {
    await answer(PEOPLE[0], 1); await answer(PEOPLE[1], 3); await answer(PEOPLE[2], 3)
    await close(MOD)
    for (const user of [MOD, MEMBER, PEOPLE[0]]) expect((await read(user))[0]).toMatchObject({ answered: 3, mine: null, counts: [1, 0, 2] })
    expect(await db.rows('retro_poll_answers')).toEqual([])
    await leaveTeam(db, PEOPLE[0])
    expect((await read(MOD))[0]).toMatchObject({ answered: 3, counts: [1, 0, 2] })
  })
  it('a removed person does not count, so three can become two', async () => {
    for (const p of PEOPLE.slice(0, 3)) await answer(p, 1)
    await leaveTeam(db, PEOPLE[0])
    expect((await close(MOD)).data[0]).toMatchObject({ answered: 2, counts: null })
  })
  it.each([['finished', { phase: 'summary' }], ['archived', { archived_at: '2026-01-01T00:00:00Z' }]])('a retro that is %s closes its poll with it', async (_what, change) => {
    for (const p of PEOPLE.slice(0, 3)) await answer(p, 1)
    await db.patch('retros', CUR, change)
    expect((await read(MEMBER))[0]).toMatchObject({ open: false, answered: 3, counts: [3, 0, 0] })
    expect((await start(MOD, P2)).error?.code).toBe('42501')
  })
  it('the moderator finishes the retro through the API while somebody answers', async () => {
    const [a, f] = await meet(db, [PEOPLE[0], ANSWER(1)], [MOD, FINISH])
    expect([a.error, f.error]).toEqual([undefined, undefined])
    expect((await read(MEMBER))[0]).toMatchObject({ open: false, answered: 1, counts: null })
  })
  it('several polls keep their order', async () => {
    await close(MOD); await start(MOD, P2); await close(MOD, P2)
    expect((await read(MEMBER)).map((p) => p.id)).toEqual([P1, P2])
  })
  it('a poll that cannot be closed does not keep the retro from finishing', async () => {
    const c = await db.pool.connect()
    try {
      await c.query('BEGIN; DROP TABLE retro_poll_answers')
      await c.query(FINISH)
      expect((await c.query(`SELECT phase FROM retros WHERE id = '${CUR}'`)).rows).toEqual([{ phase: 'summary' }])
    } finally { await c.query('ROLLBACK'); c.release() }
  })
})

it.each(['retro_polls', 'retro_poll_answers'])('%s cannot be read or written directly and is not in the change feed', async (table) => {
  await start(MOD)
  expect(await rightsOn(db, table)).toEqual([])
  expect(await inChangeFeed(db, table)).toBe(false)
  for (const user of [MOD, MEMBER]) expect((await api(db, user).from(table).select('*')).error?.code).toBe('42501')
})
it('the functions behind it cannot be called', async () => {
  expect(await db.sql(`SELECT r || ' ' || p.proname AS x FROM pg_proc p, unnest(ARRAY['anon', 'authenticated']) r
    WHERE p.proname IN ('finish_poll', 'hold_moderated_retro', 'poll_options_are_valid', 'close_polls_with_retro') AND has_function_privilege(r, p.oid, 'EXECUTE')`)).toEqual([])
})
