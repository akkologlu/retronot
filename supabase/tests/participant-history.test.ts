/** Migration 083: opening a finished or archived retro only looks at it. Who took part stays as it was. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, FOREIGN, MEMBER, MOD, OUTSIDER, retro, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}.sql`, 'utf8')
/** The files bring their own transaction; here they run inside one that is rolled back. */
const inside = (sql: string) => sql.replace(/^(BEGIN|COMMIT);\r?$/gm, '')
const M083 = read('migrations/083_looking_back_leaves_no_trace'), UNDO = read('operations/rollback_083_looking_back')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [RETRO, CARD, GROUP, ENTRY, POLL, LOOKER, NEWCOMER, ACTION] = [801, 802, 803, 804, 805, 4, 5, 806].map(id)
type Client = { query: (q: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; release: () => void }

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())

/** MOD and MEMBER took part. LOOKER is in the team and did not; NEWCOMER is in no team; OUTSIDER is in another one. */
async function history(phase: string, archived: boolean) {
  await db.clear()
  db.user = MOD
  await db.seed('users', [MOD, MEMBER, OUTSIDER, LOOKER, NEWCOMER].map((u, i) => ({ id: u, email: `u${i}@example.test`, full_name: `U${i}` })))
  await db.seed('teams', [{ id: TEAM, name: 'T', owner_id: MOD }, { id: id(11), name: 'O', owner_id: OUTSIDER }])
  await db.seed('team_members', [[TEAM, MOD], [TEAM, MEMBER], [TEAM, LOOKER], [id(11), OUTSIDER]].map(([team_id, user_id]) => ({ team_id, user_id })))
  await db.seed('retros', [retro(FOREIGN, id(11), 'summary', OUTSIDER)])
  await db.sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO retros (id, team_id, name, template_type, phase, created_by, moderator_id, archived_at) VALUES ('${RETRO}', '${TEAM}', 'Sprint', 'x', '${phase}', '${MOD}', '${MOD}', ${archived ? 'now()' : 'NULL'});
    INSERT INTO retro_participants (id, retro_id, user_id, online) VALUES ('${ENTRY}', '${RETRO}', '${MOD}', true), ('${id(810)}', '${RETRO}', '${MEMBER}', false);
    INSERT INTO retro_groups (id, retro_id, name) VALUES ('${GROUP}', '${RETRO}', 'G');
    INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, group_id) VALUES ('${CARD}', '${RETRO}', 'said', 'x', '${MEMBER}', '${GROUP}');
    INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${RETRO}', '${CARD}', '${ENTRY}');
    INSERT INTO action_items (id, retro_id, card_id, content, assigned_to_user_id) VALUES ('${ACTION}', '${RETRO}', '${CARD}', 'do', '${MEMBER}');
    INSERT INTO retro_card_reactions (card_id, user_id, reaction, retro_id) VALUES ('${CARD}', '${MEMBER}', 'fire', '${RETRO}');
    INSERT INTO retro_mood_results (retro_id, answered, counts) VALUES ('${RETRO}', 3, '{"happy": 3}');
    INSERT INTO retro_polls (id, retro_id, question, options, closed_at, answered, counts) VALUES ('${POLL}', '${RETRO}', 'Q', ARRAY['a', 'b'], now(), 3, ARRAY[2, 1]);
    COMMIT`)
}
const entries = () => db.rows('retro_participants')
const users = async () => (await entries()).filter((p) => p.retro_id === RETRO).map((p) => p.user_id).sort()
const token = 'a'.repeat(64)
const invite = () => db.seed('invite_links', [{ team_id: TEAM, token, created_by: MOD, expires_at: new Date(Date.now() + 86_400_000).toISOString() }])
/** As the page and the invitation did it, and as anybody can call the API. */
const enter = (user: string, values: object = { user_id: user }, retroId = RETRO) => api(db, user).from('retro_participants').insert({ retro_id: retroId, online: true, ...values })
const byLink = (user: string) => api(db, user).rpc('join_team_via_retro', { p_retro_id: RETRO })

const CLOSED: [string, string, boolean][] = [['finished', 'summary', false], ['finished and archived', 'summary', true], ['archived in the lobby', 'lobby', true], ['archived while writing', 'write', true], ['archived while voting', 'vote', true], ['archived while discussing', 'discuss', true]]
const RUNNING = ['lobby', 'review', 'write', 'group', 'vote', 'discuss']

/** Everything the page reads of a retro. */
async function seen(user: string) {
  const c = api(db, user), all: Record<string, unknown> = {}
  for (const t of ['retros', 'retro_participants', 'retro_groups', 'retro_votes', 'action_items']) all[t] = (await c.from(t).select().eq(t === 'retros' ? 'id' : 'retro_id', RETRO)).data
  for (const f of ['board_cards', 'board_cards_themed', 'card_reactions', 'retro_mood', 'polls_of_retro', 'playful_state']) all[f] = (await c.rpc(f, { p_retro_id: RETRO })).data
  return all
}
const channel = async (user: string) => {
  const c = (await db.pool.connect()) as unknown as Client
  try {
    await c.query('BEGIN'); await c.query('SET LOCAL ROLE authenticated'); await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
    return (await c.query(`SELECT '${RETRO}'::uuid IN (SELECT public.my_retro_ids()) AS x`)).rows[0].x
  } finally { await c.query('ROLLBACK'); c.release() }
}

describe.each(CLOSED)('a retro that is %s', (_what, phase, archived) => {
  beforeEach(() => history(phase, archived))

  it('keeps its participants to the last column, whoever opens it and however', async () => {
    const before = await entries()
    await invite()
    for (const who of [LOOKER, MEMBER, MOD]) {
      expect((await enter(who)).error).toBeNull() // the page from before 083 goes on
      expect((await byLink(who)).error).toBeNull()
      expect((await api(db, who).rpc('join_team_via_invite', { p_token: token })).error).toBeNull()
      await api(db, who).rpc('touch_participant', { p_retro_id: RETRO })
    }
    expect((await enter(LOOKER, { user_id: null, guest_name: 'Guest', guest_id: id(900) })).error).toBeNull()
    expect(await entries()).toEqual(before)
  })

  it('takes nobody in who is new in the team either', async () => {
    await invite()
    expect((await api(db, NEWCOMER).rpc('join_team_via_invite', { p_token: token })).error).toBeNull()
    expect((await db.rows('team_members')).some((m) => m.team_id === TEAM && m.user_id === NEWCOMER)).toBe(true)
    await enter(NEWCOMER)
    expect(await users()).toEqual([MOD, MEMBER].sort())
  })

  it('is shown to the whole team as to those who took part', async () => {
    const [looker, member] = [await seen(LOOKER), await seen(MOD)]
    // MOD has no card, no reaction and no answer of their own, so nothing personal differs.
    // Except the vote, while votes are secret.
    expect({ ...looker, retro_votes: 0 }).toEqual({ ...member, retro_votes: 0 })
    expect(looker.retro_groups).toHaveLength(1)
    // A retro that was archived before voting ended can be opened again: its votes stay secret (087).
    expect(looker.retro_votes).toHaveLength(['discuss', 'summary'].includes(phase) ? 1 : 0)
    expect(looker.retro_participants).toHaveLength(2)
    expect(looker.playful_state).toMatchObject({ polls: [{ counts: [2, 1] }] })
    expect(await channel(LOOKER)).toBe(true)
  })

  it('is closed for everybody else', async () => {
    await db.sql(`DELETE FROM team_members WHERE user_id = '${LOOKER}'`)
    for (const who of [OUTSIDER, NEWCOMER, LOOKER]) {
      const all = await seen(who)
      for (const [what, rows] of Object.entries(all)) expect(rows ?? [], what).toEqual([])
      expect(await channel(who)).toBe(false)
      expect((await enter(who)).error).toMatchObject({ code: '42501' })
    }
  })

  it('gives who only looks nothing to change, except completing an action, as before', async () => {
    const before = await Promise.all(['retro_votes', 'retro_cards', 'retro_groups', 'retro_card_reactions', 'retro_polls', 'retro_moods'].map((t) => db.rows(t)))
    const c = api(db, LOOKER)
    await c.from('retro_votes').insert({ retro_id: RETRO, card_id: CARD, participant_id: ENTRY })
    await c.from('retro_cards').insert({ retro_id: RETRO, content: 'late', column_name: 'x', author_id: LOOKER })
    await c.from('retro_groups').update({ name: 'other' }).eq('retro_id', RETRO)
    await c.from('retro_groups').delete().eq('retro_id', RETRO)
    await c.rpc('set_card_reaction', { p_card_id: CARD, p_reaction: 'fire', p_on: true })
    await c.rpc('set_retro_mood', { p_retro_id: RETRO, p_mood: 'happy' })
    await c.rpc('dissolve_group_if_empty', { p_group_id: GROUP })
    expect(await Promise.all(['retro_votes', 'retro_cards', 'retro_groups', 'retro_card_reactions', 'retro_polls', 'retro_moods'].map((t) => db.rows(t)))).toEqual(before)
    expect((await c.from('action_items').update({ completed: true }).eq('id', ACTION).select('id')).data ?? []).toHaveLength(archived ? 0 : 1)
  })
})

describe.each(RUNNING)('a retro in %s', (phase) => {
  beforeEach(() => history(phase, false))

  it('takes in every member of the team, once', async () => {
    expect((await enter(LOOKER)).error).toBeNull()
    expect((await enter(LOOKER)).error).toMatchObject({ code: '23505' })
    expect((await byLink(LOOKER)).error).toBeNull()
    expect(await users()).toEqual([MOD, MEMBER, LOOKER].sort())
  })
  it('takes in somebody who comes by the link', async () => {
    expect((await byLink(NEWCOMER)).error).toBeNull()
    expect(await users()).toEqual([MOD, MEMBER, NEWCOMER].sort())
  })
  it('shows no more than before to who has not come in', async () => {
    const all = await seen(LOOKER)
    for (const what of ['retro_groups', 'retro_votes', 'card_reactions', 'polls_of_retro']) expect(all[what], what).toEqual([])
    expect([all.retro_mood, all.playful_state]).toEqual([null, null])
    expect(await channel(LOOKER)).toBe(false)
  })
})

it('a retro brought back from the archive takes participants again', async () => {
  await history('discuss', true)
  await enter(LOOKER)
  expect(await users()).toHaveLength(2)
  expect((await api(db, MOD).from('retros').update({ archived_at: null }).eq('id', RETRO).select('id')).data).toHaveLength(1)
  await enter(LOOKER)
  expect(await users()).toContain(LOOKER)
})

it('people of another team are refused the same way for a closed and for a running retro', async () => {
  const answers = []
  for (const [phase, archived] of [['summary', false], ['discuss', true], ['discuss', false]] as const) { await history(phase, archived); answers.push((await enter(OUTSIDER)).error, (await enter(OUTSIDER, { user_id: MEMBER })).error) }
  expect(new Set(answers.map((e) => JSON.stringify(e))).size).toBe(1)
  expect(answers[0]).toMatchObject({ code: '42501' })
})

it('a backup and the SQL editor can still write entries of closed retros', async () => {
  await history('summary', false)
  await db.sql(`INSERT INTO retro_participants (retro_id, user_id) VALUES ('${RETRO}', '${LOOKER}')`)
  expect(await users()).toContain(LOOKER)
})

describe('at the moment a retro ends', () => {
  const session = async (user: string) => {
    const c = (await db.pool.connect()) as unknown as Client
    await c.query('BEGIN'); const pid = (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
    await c.query('SET LOCAL ROLE authenticated'); await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
    const waits = async () => { for (let i = 0; i < 200; i++) { if ((await db.sql(`SELECT 1 AS x FROM pg_stat_activity WHERE pid = ${pid} AND wait_event_type = 'Lock'`)).length) return; await new Promise((r) => setTimeout(r, 20)) } throw new Error('it does not wait') }
    return { run: (q: string) => c.query(q), waits, end: async (how: string) => { await c.query(how); c.release() } }
  }
  const JOIN = `INSERT INTO retro_participants (retro_id, user_id) VALUES ('${RETRO}', '${LOOKER}') ON CONFLICT (retro_id, user_id) DO NOTHING`
  const FINISH = `UPDATE retros SET phase = 'summary' WHERE id = '${RETRO}'`
  beforeEach(() => history('discuss', false))

  it.each([['COMMIT', 2], ['ROLLBACK', 3]])('who joins waits for the end that is being saved (%s: %i take part)', async (how, people) => {
    const [mod, late] = [await session(MOD), await session(LOOKER)]
    await mod.run(FINISH)
    const joining = late.run(JOIN)
    await late.waits(); await mod.end(how); await joining; await late.end('COMMIT')
    expect(await users()).toHaveLength(people)
  })
  it('and the end waits for who is joining', async () => {
    const [mod, late] = [await session(MOD), await session(LOOKER)]
    await late.run(JOIN)
    const finishing = mod.run(FINISH)
    await mod.waits(); await late.end('COMMIT'); await finishing; await mod.end('COMMIT')
    expect(await users()).toContain(LOOKER)
  })
  it('people who join together do not wait for each other', async () => {
    const [one, two] = [await session(LOOKER), await session(LOOKER)]
    await one.run(JOIN.replace('user_id)', 'guest_name)').replace(`'${LOOKER}'`, `'A'`))
    await two.run(JOIN.replace('user_id)', 'guest_name)').replace(`'${LOOKER}'`, `'B'`))
    await one.end('COMMIT'); await two.end('COMMIT')
    expect(await entries()).toHaveLength(4)
  })
})

describe('applying and undoing', () => {
  const FACTS = `SELECT 'f ' || p.oid::regprocedure AS k, md5(replace(pg_get_functiondef(p.oid), chr(13), '')) || coalesce(p.proacl::text, '-') AS v FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
    UNION ALL SELECT 't ' || tgrelid::regclass || tgname, pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'p ' || polrelid::regclass || polname, concat(pg_get_expr(polqual, polrelid), '|', pg_get_expr(polwithcheck, polrelid)) FROM pg_policy ORDER BY 1`
  it.each(['review_080', 'review_062'])('twice each on %s: the undo restores everything, and no row changes', async (name) => {
    const other = await createReviewDb(name), c = (await other.pool.connect()) as unknown as Client
    const facts = async () => Object.fromEntries((await c.query(FACTS)).rows.map((r) => [r.k, r.v]))
    try {
      await c.query('BEGIN')
      if (name === 'review_062') await c.query(inside(UNDO))
      const before = await facts()
      await c.query(inside(M083)); const applied = await facts()
      await c.query(inside(M083)); expect(await facts()).toEqual(applied)
      expect(Object.keys(applied).filter((k) => applied[k] !== before[k]).sort()).toEqual(['f board_cards(uuid)', 'f card_reactions(uuid,uuid[])', 'f guard_new_participant()', 'f may_see_retro(uuid)', 'f my_retro_ids()', 'f playful_state(uuid,text[],uuid[])',
        'f polls_of_retro(uuid)', 'f retro_mood(uuid)', 't retro_participantsguard_new_participant'])
      await c.query(inside(UNDO)); expect(await facts()).toEqual(before)
      await c.query(inside(UNDO)); expect(await facts()).toEqual(before)
    } finally { await c.query('ROLLBACK'); c.release(); await other.pool.end() }
  })
  it('stops without what it needs, and changes nothing', async () => {
    const other = await createReviewDb('review_075')
    await expect(other.sql(M083)).rejects.toThrow(/^Nothing was changed: /)
    await other.pool.end()
  })
})
