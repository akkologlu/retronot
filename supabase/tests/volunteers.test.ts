/** Migration 088: an open action that nobody has goes to the first person who takes it. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, CUR, leaveTeam, MEMBER, MOD, OUTSIDER, PEOPLE, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const ITEM = '00000000-0000-4000-8000-000000000701'
let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
const take = (user: string, item = ITEM) => api(db, user).rpc('volunteer_for_action', { p_item_id: item })
const item = async () => (await db.rows('action_items')).find((a) => a.id === ITEM)!
beforeEach(async () => {
  await reset(db)
  await crowd(db, [CUR])
  await db.patch('retros', CUR, { phase: 'discuss' })
  await db.seed('action_items', [{ id: ITEM, retro_id: CUR, content: 'try it', created_by: MOD, due_date: '2027-02-01' }])
})
it('gives it to whoever asks, and changes nothing else', async () => {
  const before = await item()
  expect((await take(MEMBER)).data).toMatchObject({ status: 'yours', name: 'U1', item: { id: ITEM, assigned_to_user_id: MEMBER } })
  expect(await item()).toEqual({ ...before, assigned_to_user_id: MEMBER })
})
it('of two at the same moment one gets it, and the other learns who', async () => {
  const [one, two] = await meet(db, [MEMBER, `SELECT public.volunteer_for_action('${ITEM}') AS a`], [PEOPLE[0], `SELECT public.volunteer_for_action('${ITEM}') AS a`])
  expect([one.rows[0].a, two.rows[0].a]).toMatchObject([{ status: 'yours' }, { status: 'taken', name: 'U1' }])
  expect((await item()).assigned_to_user_id).toBe(MEMBER)
})
it('asking again is the same answer', async () => {
  await take(MEMBER)
  expect((await take(MEMBER)).data).toMatchObject({ status: 'yours' })
  expect((await db.rows('action_items')).filter((a) => a.retro_id === CUR)).toHaveLength(1)
})
it('never takes it from somebody else, the moderator neither', async () => {
  await take(MEMBER)
  expect((await take(MOD)).data).toMatchObject({ status: 'taken', name: 'U1' })
  expect((await item()).assigned_to_user_id).toBe(MEMBER)
})
it.each([['completed', { completed: true }], ['decided in a later review', { resolution: 'dropped' }]])('leaves alone what is %s', async (_what, state) => {
  await db.sql(`BEGIN; SET LOCAL session_replication_role = replica; UPDATE action_items SET ${Object.entries(state).map(([k, v]) => `${k} = '${v}'`)} WHERE id = '${ITEM}'; COMMIT`)
  const before = await item()
  expect((await take(MEMBER)).data).toMatchObject({ status: 'closed', name: null })
  expect(await item()).toEqual(before)
})
it.each([['lobby', false], ['write', false], ['vote', false], ['discuss', true], ['summary', true]])('in %s: %s', async (phase, open) => {
  await db.patch('retros', CUR, { phase })
  const { data, error } = await take(MEMBER)
  if (open) expect(data).toMatchObject({ status: 'yours' })
  else expect(error).toMatchObject({ code: '42501', hint: 'phase' })
})
it('not in an archived retro, not for strangers, not after leaving the team', async () => {
  expect((await take(OUTSIDER)).error).toMatchObject({ message: 'Action item not found' })
  expect((await take(MEMBER, '00000000-0000-4000-8000-000000000999')).error).toMatchObject({ message: 'Action item not found' })
  await leaveTeam(db, MEMBER)
  expect((await take(MEMBER)).error).toMatchObject({ message: 'Action item not found' })
  await db.patch('retros', CUR, { archived_at: '2027-01-01' })
  expect((await take(MOD)).error).toMatchObject({ hint: 'phase' })
  expect((await item()).assigned_to_user_id).toBeNull()
})
it('the table is as closed as before: nobody changes the person there', async () => {
  for (const user of [MOD, MEMBER]) await api(db, user).from('action_items').update({ assigned_to_user_id: user }).eq('id', ITEM)
  expect((await item()).assigned_to_user_id).toBeNull()
})
describe('visitors', () => {
  it('cannot ask', async () => expect(await db.sql(`SELECT 1 AS x WHERE has_function_privilege('anon', 'volunteer_for_action(uuid)', 'EXECUTE')`)).toEqual([]))
})
