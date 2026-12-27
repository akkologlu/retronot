/** Migration 089: how far the rocket is, from how many people have a card. Never how many, never who. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, inChangeFeed, leaveTeam, MEMBER, MOD, OPEN, OUTSIDER, PEOPLE, reset, rightsOn, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { Session } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const MORE = Array.from({ length: 7 }, (_, i) => id(521 + i))
let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
})
const EVERYBODY = [MOD, MEMBER, ...PEOPLE, ...MORE] // 15
const move = (phase: string) => db.patch('retros', OPEN, { phase, phase_started_at: new Date().toISOString() })
let next = 0
const write = async (user: string) => {
  const { error } = await api(db, user).from('retro_cards').insert({ id: id(700 + next++), retro_id: OPEN, content: 'x', column_name: 'x', author_id: user, author_revealed: false })
  expect(error).toBeNull()
}
const stage = async (user = MOD) => (await api(db, user).rpc('build_stage', { p_retro_id: OPEN })).data
/** The step after each of these people has written one card. */
const steps = async (people: string[]) => {
  const seen: unknown[] = []
  for (const p of people) { await write(p); seen.push(await stage()) }
  return seen
}

describe('the step', () => {
  it('counts people, not cards: four of fifteen are further than one with four cards', async () => {
    await crowd(db, [OPEN], [...PEOPLE, ...MORE])
    await move('write')
    expect(await steps([MOD, MOD, MOD, MOD])).toEqual([0, 0, 0, 0])
    expect(await steps(PEOPLE.slice(0, 3))).toEqual([0, 1, 1])
  })
  it('is reached at 20, 40, 60 and 80 percent of fifteen, and is not more than that', async () => {
    await crowd(db, [OPEN], [...PEOPLE, ...MORE])
    await move('write')
    expect(await steps(EVERYBODY)).toEqual([0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 4, 4, 4, 4])
  })
  it('waits for three people, also in a small room', async () => {
    await crowd(db, [OPEN], PEOPLE.slice(0, 3))
    await move('write')
    expect(await steps([MOD, MEMBER, ...PEOPLE.slice(0, 3)])).toEqual([0, 0, 3, 4, 4])
  })
  it('is not there for fewer than five people', async () => {
    await crowd(db, [OPEN], PEOPLE.slice(0, 2))
    await move('write')
    expect(await steps([MOD, MEMBER, ...PEOPLE.slice(0, 2)])).toEqual([null, null, null, null])
  })
  it('stays when cards are deleted, people leave or come later, and when the retro goes back and forth', async () => {
    await crowd(db, [OPEN], PEOPLE)
    await move('write')
    await steps([MOD, MEMBER, PEOPLE[0], PEOPLE[1]])
    expect(await stage()).toBe(2)
    for (const c of (await db.rows('retro_cards')).filter((x) => x.author_id !== PEOPLE[1])) expect((await api(db, c.author_id as string).from('retro_cards').delete().eq('id', c.id)).error).toBeNull()
    expect(await db.rows('retro_cards')).toHaveLength(1)
    await leaveTeam(db, PEOPLE[1])
    expect(await stage()).toBe(2)
    await crowd(db, [OPEN], MORE) // seven more: measured against the eight from before
    await steps(MORE.slice(0, 4))
    expect(await stage()).toBe(3)
    await move('group')
    expect(await stage()).toBeNull()
    await move('write')
    expect(await stage()).toBe(3)
    expect(await db.rows('retro_builds')).toEqual([{ retro_id: OPEN, cohort: 8, stage: 3 }])
  })
  it('counts who takes part, not who has left the team', async () => {
    await crowd(db, [OPEN], PEOPLE)
    await leaveTeam(db, PEOPLE[0])
    await move('write')
    expect((await db.rows('retro_builds'))[0].cohort).toBe(7)
  })
  it('is right when people save at the same moment', async () => {
    await crowd(db, [OPEN], PEOPLE)
    await move('write')
    const open = await Promise.all([MOD, MEMBER, ...PEOPLE.slice(0, 2)].map((u) => Session.start(db, u).then((s) => ({ s, u }))))
    for (const { s, u } of open)
      expect((await s.run(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, author_revealed) VALUES ('${id(700 + next++)}', '${OPEN}', 'x', 'x', '${u}', false)`)).error).toBeUndefined()
    await Promise.all(open.map(({ s }) => s.end('COMMIT')))
    expect(await stage()).toBe(2)
  })
})

describe('who learns it', () => {
  beforeEach(async () => { await crowd(db, [OPEN], PEOPLE); await move('write'); await steps([MOD, MEMBER, PEOPLE[0]]) })
  it('everybody who takes part, the same number and nothing else', async () => {
    for (const user of [MOD, MEMBER, PEOPLE[5]]) expect((await api(db, user).rpc('playful_state', { p_retro_id: OPEN, p_parts: ['build'] })).data).toEqual({ offers: expect.arrayContaining(['build']), build: 1 })
  })
  it('nobody else', async () => {
    await leaveTeam(db, MEMBER)
    for (const user of [OUTSIDER, MEMBER]) expect(await stage(user)).toBeNull()
    expect(await rightsOn(db, 'retro_builds')).toEqual([])
    expect(await inChangeFeed(db, 'retro_builds')).toBe(false)
    expect(await db.sql(`SELECT f AS x FROM unnest(ARRAY['build_reached(uuid,integer)', 'start_build()', 'keep_build()']) f WHERE has_function_privilege('authenticated', f, 'EXECUTE')`)).toEqual([])
    expect(await db.sql(`SELECT 1 AS x WHERE has_function_privilege('anon', 'build_stage(uuid)', 'EXECUTE')`)).toEqual([])
  })
  it('a retro of the team that one does not take part in says nothing', async () => {
    await db.sql('DELETE FROM retro_participants WHERE retro_id = $1 AND user_id = $2', [OPEN, PEOPLE[5]])
    expect(await stage(PEOPLE[5])).toBeNull()
  })
  /** The row of the retro as pages read it. */
  const row = async (user: string) => {
    const s = await Session.start(db, user)
    const { rows, error } = await s.run(`SELECT r.name, r.build_step FROM retros r WHERE r.id = '${OPEN}'`)
    await s.end('ROLLBACK')
    expect(error).toBeUndefined()
    return rows
  }
  it('it comes along with the row of the retro, for the same people only', async () => {
    const name = expect.any(String)
    expect(await row(MEMBER)).toEqual([{ name, build_step: 1 }])
    await db.sql('DELETE FROM retro_participants WHERE retro_id = $1 AND user_id = $2', [OPEN, PEOPLE[5]])
    expect(await row(PEOPLE[5])).toEqual([{ name, build_step: null }]) // in the team: reads the row, learns no step
    expect(await row(OUTSIDER)).toEqual([])
    await move('group')
    expect(await row(MEMBER)).toEqual([{ name, build_step: null }])
    expect(await db.sql(`SELECT 1 AS x WHERE has_function_privilege('anon', 'build_step(retros)', 'EXECUTE')`)).toEqual([])
  })
  it('it is not saved in the row, so the change feed cannot tell it', async () => {
    expect(await db.sql(`SELECT attname AS x FROM pg_attribute WHERE attrelid = 'retros'::regclass AND attname LIKE 'build%'`)).toEqual([])
    const before = await db.sql('SELECT xmin::text AS x FROM retros WHERE id = $1', [OPEN])
    await steps(PEOPLE.slice(1, 6))
    expect(await stage()).toBe(4)
    expect(await db.sql('SELECT xmin::text AS x FROM retros WHERE id = $1', [OPEN])).toEqual(before)
  })
})
it('never keeps a card or a phase from being saved', async () => {
  await crowd(db, [OPEN], PEOPLE)
  await db.sql('ALTER TABLE retro_builds RENAME TO retro_builds_away')
  try {
    await move('write')
    await write(MEMBER)
    expect((await db.rows('retros')).find((r) => r.id === OPEN)!.phase).toBe('write')
  } finally { await db.sql('ALTER TABLE retro_builds_away RENAME TO retro_builds') }
})
it('goes with its retro', async () => {
  await crowd(db, [OPEN], PEOPLE)
  await move('write')
  await db.sql('DELETE FROM action_items WHERE retro_id = $1', [OPEN])
  await db.sql('DELETE FROM retros WHERE id = $1', [OPEN])
  expect(await db.rows('retro_builds')).toEqual([])
  void TEAM
})
