/** Migration 090: one word for the sprint, chosen once; and what the team did last time, for whoever may open that retro. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, crowd, FOREIGN, inChangeFeed, leaveTeam, MEMBER, MOD, OPEN, OTHER_TEAM, OUTSIDER, PEOPLE, PREV, reset, retro, rightsOn, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'
import { meet } from './sessions'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
let db: PgReviewDb
beforeAll(async () => {
  db = await createReviewDb('review_062')
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
  await crowd(db, [OPEN])
})
const start = () => db.patch('retros', OPEN, { phase: 'write', phase_started_at: new Date().toISOString() })
const words = async () => (await db.rows('retros')).find((r) => r.id === OPEN)!.words as { rev: number; counts: Record<string, number> } | null

describe('one word', () => {
  type Answer = { open: boolean; mine: string | null; words: { rev: number; counts: Record<string, number> } }
  const choose = (user: string, word: string, r = OPEN) => api(db, user).rpc('choose_word', { p_retro_id: r, p_word: word })
  const chosen = async (user: string, word: string) => (await choose(user, word)).data as Answer
  const mine = async (user: string) => (await api(db, user).rpc('my_word', { p_retro_id: OPEN })).data
  const publish = async (user = MOD) => (await api(db, user).rpc('publish_words', { p_retro_id: OPEN })).data

  it('counts once for each person: the first choice stays, whatever comes after it', async () => {
    const first = await chosen(MEMBER, 'calm')
    expect(first).toMatchObject({ open: true, mine: 'calm', words: { counts: { calm: 1 } } })
    expect(await chosen(MEMBER, 'calm')).toMatchObject({ mine: 'calm', words: { counts: { calm: 1 } } })
    expect(await chosen(MEMBER, 'chaotic')).toMatchObject({ mine: 'calm', words: { counts: { calm: 1 } } })
    expect(await db.rows('retro_words')).toHaveLength(1)
  })
  it('two windows at the same moment make one choice, and both learn which', async () => {
    const answers = await Promise.all(['fun', 'intense', 'fun', 'smooth'].map((w) => chosen(MEMBER, w)))
    expect(new Set(answers.map((a) => a.mine)).size).toBe(1)
    expect(await db.rows('retro_words')).toEqual([expect.objectContaining({ word: answers[0].mine })])
  })
  it('eight people at the same moment: everybody counts, and a higher number never knows less', async () => {
    const all = [MOD, MEMBER, ...PEOPLE], list = ['calm', 'fun']
    const answers = await Promise.all(all.map((u, i) => chosen(u, list[i % 2])))
    const sum = (a: Answer) => Object.values(a.words.counts).reduce((x, y) => x + y, 0)
    expect(answers.toSorted((a, b) => a.words.rev - b.words.rev).map(sum)).toEqual([1, 2, 3, 4, 5, 6, 7, 8])
    await publish()
    expect((await words())!.counts).toEqual({ calm: 4, fun: 4 })
    expect((await words())!.rev).toBeGreaterThan(Math.max(...answers.map((a) => a.words.rev)))
  })
  it('knows twelve words', async () => {
    for (const word of ['angry', '', 'Calm', 'calm; drop table retros']) expect((await choose(MEMBER, word)).error?.code).toBe('23514')
    const all = ['calm', 'chaotic', 'productive', 'blocked', 'fun', 'exhausting', 'smooth', 'surprising', 'focused', 'confusing', 'rewarding', 'intense']
    const people = [MOD, MEMBER, ...PEOPLE]
    for (const [i, word] of all.slice(0, 8).entries()) expect((await chosen(people[i], word)).mine).toBe(word)
    await db.sql('DELETE FROM retro_words')
    for (const [i, word] of all.slice(8).entries()) expect((await chosen(people[i], word)).mine).toBe(word)
  })
  it('tells one\'s own word to nobody else, and names to nobody', async () => {
    await choose(MEMBER, 'blocked')
    expect(await mine(MEMBER)).toEqual({ open: true, mine: 'blocked' })
    expect(await mine(MOD)).toEqual({ open: true, mine: null })
    expect(await rightsOn(db, 'retro_words')).toEqual([])
    expect(await inChangeFeed(db, 'retro_words')).toBe(false)
    expect((await db.sql(`SELECT column_name AS x FROM information_schema.columns WHERE table_name = 'retro_words' ORDER BY 1`)).map((r) => r.x)).toEqual(['expires_at', 'retro_id', 'user_id', 'word'])
  })
  it('refuses people who do not take part, a retro that has started and an archived one', async () => {
    await db.sql('DELETE FROM retro_participants WHERE retro_id = $1 AND user_id = $2', [OPEN, PEOPLE[1]])
    await leaveTeam(db, PEOPLE[0])
    for (const user of [OUTSIDER, PEOPLE[0], PEOPLE[1]]) {
      expect((await choose(user, 'calm')).error?.code).toBe('42501')
      expect(await mine(user)).toBeNull()
      expect(await publish(user)).toBe(false)
    }
    await db.patch('retros', OPEN, { archived_at: new Date().toISOString() })
    expect((await choose(MOD, 'calm')).error?.code).toBe('42501')
    await db.patch('retros', OPEN, { archived_at: null })
    await start()
    expect((await choose(MOD, 'calm')).error?.code).toBe('42501')
    expect(await db.rows('retro_words')).toEqual([])
  })
  it('publishes the numbers once for several choices, and not again when nothing is new', async () => {
    expect(await publish()).toBe(false)
    await choose(MOD, 'calm')
    await choose(MEMBER, 'calm')
    expect(await words()).toBeNull()
    expect(await publish()).toBe(true)
    const said = await words()
    expect(said!.counts).toEqual({ calm: 2 })
    expect(await publish(MEMBER)).toBe(false)
    expect(await words()).toEqual(said)
  })
  it('the numbers cannot be made up, not even by the moderator', async () => {
    await choose(MEMBER, 'calm')
    await api(db, MOD).from('retros').update({ words: { rev: 999999999, counts: { fun: 50 } } }).eq('id', OPEN)
    expect((await words())!.counts).toEqual({ calm: 1 })
    expect((await words())!.rev).toBeLessThan(999999999)
    await start()
    const last = await words()
    await api(db, MOD).from('retros').update({ words: null }).eq('id', OPEN)
    expect(await words()).toEqual(last)
    const made = await api(db, MOD).from('retros').insert({ ...retro(id(29), TEAM, 'lobby', MOD), words: { rev: 5, counts: { fun: 9 } } })
    expect(made.error).toBeNull()
    expect((await db.rows('retros')).find((r) => r.id === id(29))!.words).toBeNull()
  })
  it('starting keeps the numbers and forgets who', async () => {
    await choose(MOD, 'calm')
    await choose(MEMBER, 'fun')
    await start()
    expect((await words())!.counts).toEqual({ calm: 1, fun: 1 })
    expect(await db.rows('retro_words')).toEqual([])
    expect(await mine(MOD)).toEqual({ open: false, mine: null })
  })
  it('starting without any word leaves nothing', async () => {
    await start()
    expect(await words()).toBeNull()
  })
  it('somebody who left does not count any more', async () => {
    await choose(PEOPLE[0], 'calm')
    await choose(MEMBER, 'calm')
    await leaveTeam(db, PEOPLE[0])
    await publish()
    expect((await words())!.counts).toEqual({ calm: 1 })
  })
  it('a choice and the start of the retro meet: either it counts or it is refused', async () => {
    const CHOOSE = `SELECT choose_word('${OPEN}', 'fun')`, START = `UPDATE retros SET phase = 'write' WHERE id = '${OPEN}'`
    const [, second] = await meet(db, [MEMBER, CHOOSE], [undefined, START])
    expect(second.error).toBeUndefined()
    expect((await words())!.counts).toEqual({ fun: 1 })
    expect(await db.rows('retro_words')).toEqual([])
  })
  it('and the other way round', async () => {
    const [first, second] = await meet(db, [undefined, `UPDATE retros SET phase = 'write' WHERE id = '${OPEN}'`], [MEMBER, `SELECT choose_word('${OPEN}', 'fun')`])
    expect(first.error).toBeUndefined()
    expect(second.error).toMatchObject({ code: '42501', hint: 'phase' })
    expect(await words()).toBeNull()
    expect(await db.rows('retro_words')).toEqual([])
  })
  it('never keeps a retro from starting', async () => {
    await db.sql('ALTER TABLE retro_words RENAME TO retro_words_away')
    try { await start() } finally { await db.sql('ALTER TABLE retro_words_away RENAME TO retro_words') }
    expect((await db.rows('retros')).find((r) => r.id === OPEN)!.phase).toBe('write')
  })
  it('a lobby that is forgotten keeps nobody\'s word for a day', async () => {
    await choose(MEMBER, 'calm')
    const [{ x }] = await db.sql(`SELECT expires_at - clock_timestamp() BETWEEN interval '22 hours' AND interval '23 hours' AND expires_at = date_trunc('hour', expires_at) AS x FROM retro_words`)
    expect(x).toBe(true)
    await db.sql(`UPDATE retro_words SET expires_at = now() - interval '1 minute'`)
    expect(await mine(MEMBER)).toEqual({ open: true, mine: null })
    expect(await chosen(MOD, 'fun')).toMatchObject({ words: { counts: { fun: 1 } } })
    await db.sql('SELECT delete_expired_words()')
    expect(await db.rows('retro_words')).toEqual([expect.objectContaining({ user_id: MOD })])
    expect(await db.sql(`SELECT schedule, command, active FROM cron.job WHERE jobname = 'delete-expired-words'`)).toEqual([{ schedule: '0 * * * *', command: 'SELECT public.delete_expired_words()', active: true }])
  })
  it('says nothing about the check-in', async () => {
    for (const p of [MOD, MEMBER, PEOPLE[0]]) await api(db, p).rpc('set_retro_mood', { p_retro_id: OPEN, p_mood: 'sad' })
    await choose(MEMBER, 'calm')
    const { data } = await api(db, MOD).rpc('playful_state', { p_retro_id: OPEN })
    expect(data).toMatchObject({ mood: { open: true, mine: 'sad', answered: 3, counts: null }, words: { open: true, mine: null } })
  })
})

describe('last time', () => {
  type Recap = { topics?: string[]; done?: string; open?: { text: string; carried: boolean } } | null
  const recap = async (user = MOD, r = OPEN) => (await api(db, user).rpc('team_recap', { p_retro_id: r })).data as Recap
  const [ONE, TWO, THREE] = [id(601), id(602), id(603)]
  const cards = (list: Record<string, unknown>[]) => db.seed('retro_cards', list.map((c, i) => ({ retro_id: PREV, column_name: 'x', author_id: MOD, created_at: `2026-01-01T00:00:0${i}Z`, ...c })))
  const vote = async (card: string, n: number) => {
    const people = [MOD, MEMBER, ...PEOPLE].slice(0, n)
    for (const user_id of people) await db.sql(`INSERT INTO retro_participants (retro_id, user_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [PREV, user_id])
    await db.sql(`SET session_replication_role = replica; INSERT INTO retro_votes (retro_id, card_id, participant_id) SELECT '${PREV}', '${card}', p.id FROM retro_participants p WHERE p.retro_id = '${PREV}' AND p.user_id = ANY ('{${people.join()}}'); SET session_replication_role = origin`)
  }
  beforeEach(async () => { await db.sql(`DELETE FROM action_items WHERE retro_id = '${PREV}'`) })

  it('is the leading topic, one action that was done and one that is open', async () => {
    await cards([{ id: ONE, content: 'Slow   reviews\nevery week' }, { id: TWO, content: 'Good lunch' }])
    await vote(ONE, 3)
    await vote(TWO, 1)
    await db.seed('action_items', [
      { id: id(61), retro_id: PREV, content: 'Try a morning review slot', completed: true, resolution: 'done', created_at: '2026-01-01T00:00:01Z' },
      { id: id(62), retro_id: PREV, content: 'Write the runbook', created_at: '2026-01-01T00:00:02Z' },
      { id: id(63), retro_id: PREV, content: 'Something else', created_at: '2026-01-01T00:00:03Z' },
    ])
    expect(await recap()).toEqual({ topics: ['Slow reviews every week'], done: 'Try a morning review slot', open: { text: 'Write the runbook', carried: false } })
    expect(await recap(MEMBER)).toEqual(await recap())
  })
  it('is nothing at all for a team without an earlier retro, or with an empty one', async () => {
    expect(await recap()).toBeNull()
    await db.sql(`UPDATE retros SET phase = 'discuss' WHERE id = '${PREV}'`)
    expect(await recap()).toBeNull()
  })
  it('names both topics that share the first place, and none when there are more', async () => {
    await cards([{ id: ONE, content: 'a' }, { id: TWO, content: 'b' }, { id: THREE, content: 'c' }])
    expect(await recap()).toBeNull() // no votes, no leading topic
    await vote(ONE, 2)
    await vote(TWO, 2)
    expect(await recap()).toEqual({ topics: ['a', 'b'] })
    await vote(THREE, 2)
    expect(await recap()).toBeNull()
  })
  it('a group counts together and is called by its name, or by its oldest card', async () => {
    await db.seed('retro_groups', [{ id: id(650), retro_id: PREV, name: 'Group' }])
    await cards([{ id: ONE, content: 'oldest', group_id: id(650) }, { id: TWO, content: 'younger', group_id: id(650) }, { id: THREE, content: 'alone' }])
    await vote(ONE, 2)
    await vote(TWO, 2)
    await vote(THREE, 3)
    expect(await recap()).toEqual({ topics: ['oldest'] })
    await db.sql(`UPDATE retro_groups SET name = 'Reviews'`)
    expect(await recap()).toEqual({ topics: ['Reviews'] })
  })
  it('does not call something open that was carried on, dropped or done', async () => {
    await db.seed('action_items', [
      { id: id(61), retro_id: PREV, content: 'carried', resolution: 'carried' }, { id: id(62), retro_id: PREV, content: 'dropped', resolution: 'dropped' },
    ])
    expect(await recap()).toBeNull()
    await db.seed('action_items', [{ id: id(63), retro_id: PREV, content: 'again', carried_over_from: id(61) }])
    expect(await recap()).toEqual({ open: { text: 'again', carried: true } })
  })
  it('cuts long texts, also between emoji', async () => {
    await cards([{ id: ONE, content: '🚀'.repeat(500) }])
    await vote(ONE, 1)
    const { topics } = (await recap())!
    expect([...topics![0]]).toHaveLength(120)
    expect(topics![0].endsWith('🚀…')).toBe(true)
  })
  it('is the last finished one: not an archived, a running or a later-finished older one', async () => {
    await db.seed('retros', [
      { ...retro(id(31), TEAM, 'summary', MOD), created_at: '2026-06-01T00:00:00Z' }, { ...retro(id(32), TEAM, 'summary', MOD), created_at: '2026-07-01T00:00:00Z', archived_at: '2026-07-02T00:00:00Z' },
      { ...retro(id(33), TEAM, 'summary', MOD), created_at: '2026-05-01T00:00:00Z' },
    ])
    await db.sql(`UPDATE retros SET created_at = '2026-01-01' WHERE id = '${PREV}'; UPDATE retros SET phase = 'write' WHERE phase = 'review'`)
    await db.seed('action_items', [31, 32, 33].map((n) => ({ id: id(100 + n), retro_id: id(n), content: `of ${n}` })))
    expect(await recap()).toEqual({ open: { text: 'of 31', carried: false } })
  })
  it('goes to nobody who may not open that retro, and says nothing about another team', async () => {
    await cards([{ id: ONE, content: 'secret of the team' }])
    await vote(ONE, 1)
    expect(await recap()).not.toBeNull()
    await leaveTeam(db, MEMBER)
    for (const user of [OUTSIDER, MEMBER]) {
      expect(await recap(user)).toBeNull()
      expect((await api(db, user).rpc('playful_state', { p_retro_id: OPEN })).data).toBeNull()
    }
    // A retro of another team, whose earlier one is not ours.
    await db.seed('retros', [retro(id(34), OTHER_TEAM, 'lobby', OUTSIDER)])
    await db.seed('retro_participants', [{ retro_id: id(34), user_id: OUTSIDER }])
    await db.seed('action_items', [{ id: id(66), retro_id: FOREIGN, content: 'theirs' }])
    expect(JSON.stringify(await recap(OUTSIDER, id(34)))).not.toContain('secret of the team')
    expect(await recap(MOD, id(34))).toBeNull()
  })
  it('asks again whether the earlier retro may be opened: being in this lobby is not enough', async () => {
    await cards([{ id: ONE, content: 'closed to them' }])
    await vote(ONE, 1)
    const c = await db.pool.connect()
    try {
      await c.query(`BEGIN; SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true)`)
      await c.query(`CREATE OR REPLACE FUNCTION may_see_retro(p_retro_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$ SELECT p_retro_id = '${OPEN}' $f$`)
      expect((await c.query(`SELECT team_recap('${OPEN}') AS r, playful_state('${OPEN}', '{recap}') -> 'recap' AS s`)).rows[0]).toEqual({ r: null, s: null })
    } finally { await c.query('ROLLBACK'); c.release() }
  })
  it('is for the lobby only', async () => {
    await cards([{ id: ONE, content: 'a' }])
    await vote(ONE, 1)
    await start()
    expect(await recap()).toBeNull()
  })
})
it('visitors may call none of it', async () => {
  const all = ['my_word(uuid)', 'choose_word(uuid,text)', 'publish_words(uuid)', 'team_recap(uuid)', 'count_words(uuid)', 'write_words()', 'delete_expired_words()', 'recap_text(text)']
  const may = async (role: string) => (await db.sql(`SELECT f AS x FROM unnest($1::text[]) f WHERE has_function_privilege('${role}', f, 'EXECUTE')`, [all])).map((r) => r.x)
  expect(await may('anon')).toEqual([])
  expect(await may('authenticated')).toEqual(all.slice(0, 4))
})
