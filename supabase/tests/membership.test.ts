/**
 * Migration 074: leaving a team, being removed from it and coming back, and what stays of
 * the finished retros. The single permissions are in authorization-matrix.test.ts.
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { A, api, CUR, MEMBER, MOD, NEXT, OPEN, OTHER_TEAM, OUTSIDER, PREV, reset, TEAM, voteActions } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const M074 = read('migrations/074_membership_decides.sql')
const UNDO = read('operations/rollback_074_membership.sql')
const PREFLIGHT = read('checks/987_membership_preflight.sql')
/** The files bring their own transaction; here they run inside one that is rolled back. */
const inside = (sql: string) => sql.replace(/^(BEGIN|COMMIT);\r?$/gm, '')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [OWN, OLD, NEW, GROUP] = [id(501), id(502), id(503), id(510)]
const REFUSED = { code: '42501', message: expect.stringMatching(/does not add you to the team/) }
const INVALID = { message: 'Invalid or expired invite token' }

let db: PgReviewDb
beforeAll(async () => { db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())

const HISTORY = ['retros', 'retro_participants', 'retro_cards', 'retro_groups', 'retro_votes', 'action_items']
const history = async () => Object.fromEntries(await Promise.all(HISTORY.map(async (t) => [t, await db.rows(t)])))
const entry = async (user: string, retroId = PREV) => (await db.rows('retro_participants')).find((p) => p.retro_id === retroId && p.user_id === user)?.id as string

/**
 * PREV, finished, as a real one ends: MEMBER wrote an old card that names their entry and a
 * newer one that does not, both in groups or voted for, MOD voted for one of them, an action
 * of MEMBER was carried into CUR. CUR, NEXT and OPEN are running.
 */
async function finished() {
  await reset(db)
  await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: PREV, user_id })))
  await db.seed('retro_groups', [{ id: GROUP, retro_id: PREV, name: 'Group' }])
  await db.seed('retro_cards', [
    { id: OWN, retro_id: PREV, content: 'by the moderator', column_name: 'x', author_id: MOD, group_id: GROUP },
    { id: OLD, retro_id: PREV, content: 'an old card', column_name: 'x', author_id: MEMBER, participant_id: await entry(MEMBER), group_id: GROUP },
    { id: NEW, retro_id: PREV, content: 'a new card', column_name: 'x', author_id: MEMBER, author_revealed: true },
  ])
  const [mod, member] = [await entry(MOD), await entry(MEMBER)]
  await db.seed('retro_votes', [[OWN, member], [NEW, member], [OLD, mod], [OLD, mod], [NEW, mod]].map(([card_id, participant_id]) => ({ retro_id: PREV, card_id, participant_id })))
  await db.patch('action_items', A, { created_by: MEMBER, card_id: OLD, assigned_to_user_id: MEMBER })
  await db.patch('retros', PREV, { current_discussion_card_id: OLD })
  await db.sql(`UPDATE action_items SET resolution = 'carried', resolved_at = now() WHERE id = '${A}'`)
  await db.seed('action_items', [{ id: id(520), retro_id: CUR, content: 'carried', carried_over_from: A, assigned_to_user_id: MEMBER }])
}
beforeEach(finished)

const leave = async (user = MEMBER) => expect((await api(db, user).from('team_members').delete().eq('user_id', user)).error).toBeNull()
const remove = async (user = MEMBER, by = MOD) => expect((await api(db, by).from('team_members').delete().eq('user_id', user).eq('team_id', TEAM).select('user_id')).data).toHaveLength(1)
const isMember = async (user = MEMBER) => (await db.rows('team_members')).some((m) => m.team_id === TEAM && m.user_id === user)
const byLink = (retroId: string, user = MEMBER) => api(db, user).rpc('join_team_via_retro', { p_retro_id: retroId })
const byCode = (token: string, user = MEMBER) => api(db, user).rpc('join_team_via_invite', { p_token: token })
let codes = 0
/** As createInviteLink does it. */
async function invite(by = MOD, values: object = {}) {
  const token = (++codes).toString(16).padStart(64, '0')
  const { error } = await api(db, by).from('invite_links').insert({ team_id: TEAM, token, created_by: by, expires_at: new Date(Date.now() + 86_400_000).toISOString(), ...values })
  return { token, error }
}
const departure = async (user = MEMBER) => (await db.rows('team_departures')).find((d) => d.user_id === user && d.team_id === TEAM)
/** What loadRetro() makes of the answer: the retro page, the question whether to join, or "not found". */
async function open(retroId: string, user = MEMBER) {
  const [row] = (await api(db, user).rpc('check_retro_access', { p_retro_id: retroId })).data as { is_team_member: boolean }[]
  return !row ? 'not found' : row.is_team_member ? 'open' : 'asks'
}

describe('what stays of a finished retro', () => {
  it.each([['leaves', leave], ['is removed', remove]])('everything, to the last column, when somebody %s', async (_how, go) => {
    const before = await history()
    expect([before.retro_votes.length, before.retro_cards.length, before.retro_groups.length]).toEqual([5, 3, 1])
    await go()
    expect(await isMember()).toBe(false)
    expect(await history()).toEqual(before)
  })

  it('and it reads the same for those who stay: cards, votes, authors who revealed themselves, results', async () => {
    const seen = async () => {
      db.user = MOD
      const client = db.client() as never as { rpc: (n: string, a: object) => Promise<{ data: unknown }>; from: (t: string) => { select: (c: string) => { eq: (c: string, v: string) => Promise<{ data: unknown }> } } }
      return [(await client.rpc('board_cards', { p_retro_id: PREV })).data, ...await Promise.all(['retro_votes', 'retro_groups', 'action_items', 'retro_participants'].map(async (t) => (await client.from(t).select('*').eq('retro_id', PREV)).data))]
    }
    const before = await seen()
    expect(before.map((x) => (x as unknown[]).length)).toEqual([3, 5, 1, 3, 2])
    await remove()
    expect(await seen()).toEqual(before)
    // Who wrote the card that was not revealed is still told to nobody.
    expect((before[0] as { id: string; author_id: string | null; participant_id: string | null }[]).find((c) => c.id === OLD)).toMatchObject({ author_id: null, participant_id: null })
  })

  it('leaving, coming back, being removed and invited again, over and over', async () => {
    const before = await history()
    for (let i = 0; i < 3; i++) {
      await leave()
      expect((await byLink(CUR)).error).toBeNull()
      await remove()
      expect((await byCode((await invite()).token)).error).toBeNull()
    }
    expect(await isMember()).toBe(true)
    expect(await history()).toEqual(before)
  })

  it('also when an entry is deleted by hand: the cards and votes lose the reference only', async () => {
    const before = await history()
    const member = await entry(MEMBER)
    await db.remove('retro_participants', member)
    const without = (rows: Record<string, unknown>[]) => rows.map((r) => (r.participant_id === member ? { ...r, participant_id: null } : r))
    const now = await history()
    expect(now.retro_votes).toEqual(expect.arrayContaining(without(before.retro_votes)))
    expect(now.retro_votes).toHaveLength(5)
    expect(now.retro_cards).toEqual(without(before.retro_cards))
    expect([now.retro_groups, now.action_items]).toEqual([before.retro_groups, before.action_items])
  })

  it('an account with entries cannot be deleted by accident, which would take them along', async () => {
    await db.patch('retros', NEXT, { created_by: MOD })
    const before = await history()
    await expect(db.sql(`DELETE FROM public.users WHERE id = '${MEMBER}'`)).rejects.toThrow(/foreign key/)
    expect(await history()).toEqual(before)
    expect(await isMember()).toBe(true)
  })

  it('deleting a retro still takes everything along; a team can only be deleted without retros (081)', async () => {
    await leave()
    await db.remove('retros', PREV)
    for (const t of ['retro_cards', 'retro_votes', 'retro_groups']) expect(await db.rows(t), t).toEqual([])
    await expect(db.remove('teams', TEAM)).rejects.toThrow(/retros_team_id_fkey/)
    for (const r of (await db.rows('retros')).filter((r) => r.team_id === TEAM)) await db.remove('retros', r.id as string)
    await db.remove('teams', TEAM)
    expect(await db.rows('team_departures')).toEqual([])
    expect((await db.rows('retro_participants')).length + (await db.rows('team_members')).length).toBe(1) // the owner of the other team
  })
})

describe('what an old entry gives', () => {
  const tables = ['retros', 'retro_participants', 'retro_groups', 'retro_votes', 'action_items', 'team_members', 'invite_links']
  const seenBy = async (user: string) => {
    const rows = await Promise.all(tables.map(async (t) => ((await api(db, user).from(t).select('*')).data as unknown[]).length))
    const cards = (await api(db, user).from('retro_cards').select('id')).data as unknown[]
    const board = await Promise.all([PREV, CUR, OPEN].map(async (r) => ((await api(db, user).rpc('board_cards', { p_retro_id: r })).data as unknown[]).length))
    return [...rows, cards.length, ...board].reduce((a, b) => a + b, 0)
  }
  it.each([['leaving', leave], ['being removed', remove]])('nothing after %s, and everything again after coming back', async (_how, go) => {
    const before = await seenBy(MEMBER)
    expect(before).toBeGreaterThan(20)
    await go()
    expect((await db.rows('retro_participants')).filter((p) => p.user_id === MEMBER)).toHaveLength(3)
    expect(await seenBy(MEMBER)).toBe(0)
    expect(await open(PREV)).toBe('not found')
    const { token } = await invite()
    expect((await byCode(token)).error).toBeNull()
    expect(await seenBy(MEMBER)).toBe(before + 1) // the new invitation
    expect(await open(PREV)).toBe('open')
  })

  it('whoever comes back goes on with the same entry: no second set of votes', async () => {
    await db.seed('retro_cards', [{ id: id(530), retro_id: CUR, content: 'c', column_name: 'x', author_id: MOD }])
    await db.patch('retros', CUR, { phase: 'vote' })
    const { createVote } = voteActions(() => db)
    db.user = MEMBER
    for (let i = 0; i < 3; i++) expect((await createVote(CUR, id(530))).error).toBeUndefined()
    const mine = await entry(MEMBER, CUR)
    await leave()
    expect((await db.rows('retro_votes')).filter((v) => v.retro_id === CUR)).toHaveLength(3)
    expect((await createVote(CUR, id(530))).error).toBeTruthy()
    expect((await byLink(CUR)).error).toBeNull()
    expect(await entry(MEMBER, CUR)).toBe(mine)
    db.user = MEMBER
    expect((await createVote(CUR, id(530))).error).toBeTruthy()
    expect((await db.rows('retro_votes')).filter((v) => v.retro_id === CUR)).toHaveLength(3)
  })

  it('when the moderator is gone, somebody else takes over at once, and not the other way round', async () => {
    for (const user of [MOD, MEMBER]) await api(db, user).rpc('touch_participant', { p_retro_id: NEXT })
    expect((await api(db, MOD).rpc('claim_moderator', { p_retro_id: NEXT })).error?.message).toMatch(/already active/)
    await remove()
    expect((await api(db, MEMBER).rpc('transfer_moderator', { p_retro_id: NEXT, p_new_user_id: MOD })).error?.message).toBe('Not authorized')
    expect((await api(db, MEMBER).from('retros').update({ name: 'x' }).eq('id', NEXT).select('id')).data).toEqual([])
    expect((await api(db, MOD).rpc('claim_moderator', { p_retro_id: NEXT })).error).toBeNull()
    expect((await db.rows('retros')).find((r) => r.id === NEXT)).toMatchObject({ created_by: MEMBER, moderator_id: MOD })
  })

  it('a retro without a team has nothing but the entry to go by', async () => {
    await db.patch('retros', CUR, { team_id: null, phase: 'discuss' })
    await db.seed('retro_cards', [{ id: id(530), retro_id: CUR, content: 'c', column_name: 'x', author_id: MOD }])
    const cards = async (user: string) => ((await api(db, user).rpc('board_cards', { p_retro_id: CUR })).data as unknown[]).length + ((await api(db, user).from('retro_cards').select('id').eq('retro_id', CUR)).data as unknown[]).length
    expect([await cards(MEMBER), await cards(OUTSIDER)]).toEqual([2, 0])
    await leave()
    expect([await cards(MEMBER), await cards(OUTSIDER)]).toEqual([2, 0])
  })

  it('one team says nothing about another', async () => {
    await db.seed('team_members', [{ team_id: OTHER_TEAM, user_id: MEMBER }])
    await db.sql(`DELETE FROM team_members WHERE team_id = '${OTHER_TEAM}' AND user_id = '${MEMBER}'`)
    expect(await open(PREV)).toBe('open')
    await leave()
    expect((await byLink(CUR)).error).toBeNull()
  })
})

describe('coming back', () => {
  it('who left by themselves: with the link of a running retro, or with any valid invitation', async () => {
    const { token } = await invite()
    await leave()
    expect(await departure()).toMatchObject({ removed_at: null })
    expect(await open(CUR)).toBe('asks') // the page asks
    expect(await isMember()).toBe(false)
    expect((await byLink(CUR)).error).toBeNull()
    await leave()
    expect((await byCode(token)).error).toBeNull()
    expect(await isMember()).toBe(true)
  })

  it.each([['finished', { phase: 'summary' }], ['archived', { archived_at: '2026-01-01T00:00:00Z' }]])('nobody new through a retro that is %s, and it looks as if it did not exist', async (_what, values) => {
    await db.patch('retros', CUR, values)
    await leave()
    for (const user of [MEMBER, OUTSIDER]) {
      expect((await byLink(CUR, user)).error).toMatchObject(REFUSED)
      expect(await open(CUR, user)).toBe('not found')
      expect(await isMember(user)).toBe(false)
    }
    expect((await db.rows('retro_participants')).some((p) => p.user_id === OUTSIDER)).toBe(false)
    expect((await byLink(CUR, MOD)).error).toBeNull() // members are not asked
  })

  it('who was removed: with no link, and only with an invitation made afterwards', async () => {
    const before = await invite()
    await remove()
    const gone = await departure()
    expect(gone!.removed_at).toBe(gone!.left_at)
    for (const r of [PREV, CUR, NEXT, OPEN]) expect((await byLink(r)).error).toMatchObject(REFUSED)
    expect((await byCode(before.token)).error).toMatchObject(INVALID)
    expect((await api(db, MEMBER).rpc('invite_team_name', { p_token: before.token })).data).toBeNull() // the page says it expired
    expect((await api(db, OUTSIDER).rpc('invite_team_name', { p_token: before.token })).data).toBe('T') // for others it works
    expect(await isMember()).toBe(false)
    const after = await invite()
    expect((await api(db, MEMBER).rpc('invite_team_name', { p_token: after.token })).data).toBe('T')
    expect((await byCode(after.token)).error).toBeNull()
    expect(await isMember()).toBe(true)
  })

  it('removed twice: the invitation that worked the first time does not work again', async () => {
    await remove()
    const first = await invite()
    expect((await byCode(first.token)).error).toBeNull()
    const { removed_at } = (await departure())!
    await remove()
    expect(Date.parse((await departure())!.removed_at as string)).toBeGreaterThan(Date.parse(removed_at as string))
    expect((await byCode(first.token)).error).toMatchObject(INVALID)
    expect((await byLink(CUR)).error).toMatchObject(REFUSED)
    expect((await byCode((await invite()).token)).error).toBeNull()
  })

  it('removed, invited again and then left by themselves: links work, invitations from before the removal do not', async () => {
    const old = await invite()
    await remove()
    expect((await byCode((await invite()).token)).error).toBeNull()
    await leave()
    expect((await byCode(old.token)).error).toMatchObject(INVALID)
    expect((await byLink(CUR)).error).toBeNull()
  })

  it('nobody can turn a removal into leaving', async () => {
    await remove()
    await api(db, MEMBER).from('team_members').delete().eq('user_id', MEMBER) // again, by themselves
    for (const table of ['insert', 'update', 'delete'] as const) {
      const t = api(db, MEMBER).from('team_departures')
      const { error } = await (table === 'insert' ? t.insert({ team_id: TEAM, user_id: MEMBER, left_at: 'now()' }) : table === 'update' ? t.update({ removed_at: null }).eq('user_id', MEMBER) : t.delete().eq('user_id', MEMBER))
      expect(error?.code).toBe('42501')
    }
    expect((await byLink(CUR)).error).toMatchObject(REFUSED)
  })

  it('removed in the SQL editor counts as removed', async () => {
    await db.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
    expect((await byLink(CUR)).error).toMatchObject(REFUSED)
  })

  it('gone before departures were recorded: an invitation is needed by whoever was active, and only by them', async () => {
    await db.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
    await db.sql('DELETE FROM team_departures')
    expect((await byLink(CUR)).error).toMatchObject(REFUSED)
    // Without their entries, as people who left before 074: the rest is still known.
    await db.sql(`DELETE FROM retro_participants WHERE user_id = '${MEMBER}'`)
    expect((await byLink(CUR)).error).toMatchObject(REFUSED)
    expect(await open(CUR)).toBe('not found')
    expect((await byCode((await invite()).token)).error).toBeNull()
    expect((await byLink(CUR, OUTSIDER)).error).toBeNull() // active in another team only
  })

  it('a removal and a return at the same moment: whichever comes first, nobody who was removed is in', async () => {
    await db.seed('team_members', [{ team_id: TEAM, user_id: OUTSIDER }])
    for (let i = 0; i < 40; i++) {
      const token = i % 2 ? (await invite()).token : ''
      const [removed, back] = await Promise.all([
        api(db, MOD).from('team_members').delete().eq('team_id', TEAM).eq('user_id', OUTSIDER).select('user_id'),
        token ? byCode(token, OUTSIDER) : byLink(CUR, OUTSIDER),
      ])
      expect(removed.data).toHaveLength(1)
      if (back.error) expect(back.error).toMatchObject(token ? INVALID : REFUSED)
      expect(await isMember(OUTSIDER)).toBe(false)
      expect((await byCode((await invite()).token, OUTSIDER)).error).toBeNull()
    }
  })
  it('the same, with the removal still being saved when the return arrives', async () => {
    const c = await db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
      const back = byLink(CUR)
      expect(await Promise.race([back, new Promise((r) => setTimeout(() => r('waits'), 300))])).toBe('waits')
      await c.query('COMMIT')
      expect((await back).error).toMatchObject(REFUSED)
      expect(await isMember()).toBe(false)
    } finally { c.release() }
  })
})

describe('in one\'s own name', () => {
  it('every member can invite; the time is that of the database', async () => {
    const { error, token } = await invite(MEMBER, { created_at: '2099-01-01T00:00:00Z' })
    expect(error).toBeNull()
    const [row] = (await db.rows('invite_links')).filter((i) => i.token === token)
    expect(Math.abs(Date.parse(row.created_at as string) - Date.now())).toBeLessThan(60_000)
    expect((await byCode(token, OUTSIDER)).error).toBeNull()
  })
  it('an invitation from before 074 that never ends is not one', async () => {
    await db.seed('invite_links', [{ team_id: TEAM, token: 'endless', created_by: MOD, expires_at: null }, { team_id: TEAM, token: 'years', created_by: MOD, expires_at: '2099-01-01' }])
    for (const token of ['endless', 'years']) expect((await byCode(token, OUTSIDER)).error).toMatchObject(INVALID)
  })
  it('a retro gets the time of the database, whatever the request says', async () => {
    expect((await api(db, MEMBER).from('retros').insert({ id: id(540), team_id: TEAM, name: 'n', template_type: 'x', phase: 'lobby', created_by: MEMBER, created_at: '2099-01-01' })).error).toBeNull()
    const row = (await db.rows('retros')).find((r) => r.id === id(540))!
    expect(Math.abs(Date.parse(row.created_at as string) - Date.now())).toBeLessThan(60_000)
  })
  it('an administrator can still enter anything by hand', async () => {
    await db.seed('retros', [{ id: id(541), team_id: TEAM, name: 'n', template_type: 'x', phase: 'summary', created_by: OUTSIDER, moderator_id: MOD, created_at: '2020-01-01', archived_at: '2020-01-02' }])
    await db.seed('team_members', [{ team_id: TEAM, user_id: OUTSIDER }])
    await db.sql(`UPDATE public.users SET email = 'corrected@example.test' WHERE id = '${MEMBER}'`)
  })
})

describe('applying, repeating and undoing it', () => {
  type Session = { query: (text: string) => Promise<{ rows: Record<string, unknown>[] }> }
  async function inTransaction(name: string, fn: (c: Session) => Promise<void>) {
    const other = await createReviewDb(name)
    await other.clear() // rows of the other test files
    const c = await other.pool.connect()
    try { await c.query('BEGIN'); await fn(c as Session) } finally { await c.query('ROLLBACK'); c.release(); await other.pool.end() }
  }
  const data = async (c: Session) => (await c.query(`
    SELECT n.t, query_to_xml(format('SELECT * FROM public.%I ORDER BY 1, 2', n.t), true, true, '')::text AS rows
    FROM (VALUES ('retros'), ('retro_votes'), ('retro_cards'), ('retro_groups'), ('retro_participants'), ('retro_presence'),
      ('action_items'), ('teams'), ('team_members'), ('users'), ('invite_links'), ('retro_templates')) AS n(t)`)).rows
  const catalog = async (c: Session) => (await c.query(`
    SELECT 'function ' || p.oid::regprocedure AS what, regexp_replace(pg_get_functiondef(p.oid), '\\s+', ' ', 'g') || coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy ' || tablename || '.' || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies
    UNION ALL SELECT 'foreign key ' || conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE contype = 'f' AND connamespace = 'public'::regnamespace
    UNION ALL SELECT 'table ' || oid::regclass, relrowsecurity || coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(relacl) a), '') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
    UNION ALL SELECT 'column ' || attrelid::regclass || '.' || attname, attacl::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND attacl IS NOT NULL
    ORDER BY 1`)).rows as { what: string; is: string }[]
  const differ = (a: { what: string; is: string }[], b: typeof a) => [...new Set([...a, ...b].map((x) => x.what))].filter((w) => a.find((x) => x.what === w)?.is !== b.find((x) => x.what === w)?.is).sort()
  /** Rows as above, without the fixtures, which go through a pool of their own. */
  const PEOPLE = `
    INSERT INTO auth.users VALUES ('${MOD}', 'a@example.test'), ('${MEMBER}', 'b@example.test'), ('${OUTSIDER}', 'c@example.test');
    INSERT INTO teams (id, name, owner_id) VALUES ('${TEAM}', 'T', '${MOD}');
    INSERT INTO team_members (team_id, user_id) VALUES ('${TEAM}', '${MOD}'), ('${TEAM}', '${MEMBER}');
    INSERT INTO retros (id, team_id, name, template_type, phase, created_by) VALUES ('${PREV}', '${TEAM}', 'done', 'x', 'summary', '${MOD}'), ('${CUR}', '${TEAM}', 'live', 'x', 'discuss', '${MOD}');
    INSERT INTO retro_participants (id, retro_id, user_id) VALUES ('${id(601)}', '${PREV}', '${MOD}'), ('${id(602)}', '${PREV}', '${MEMBER}'), ('${id(603)}', '${CUR}', '${MEMBER}');
    INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, participant_id) VALUES ('${OLD}', '${PREV}', 'card', 'x', '${MEMBER}', '${id(602)}');
    INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${PREV}', '${OLD}', '${id(601)}'), ('${PREV}', '${OLD}', '${id(602)}');`
  const as = async (c: Session, user: string, sql: string) => {
    await c.query(`SAVEPOINT u; SELECT set_config('request.jwt.claims', '{"sub":"${user}"}', true); SET LOCAL ROLE authenticated`)
    try { return (await c.query(sql)).rows } catch (e) { await c.query('ROLLBACK TO u'); return (e as Error).message } finally { await c.query(`RESET ROLE; SELECT set_config('request.jwt.claims', '', true)`) }
  }
  const verdict = async (c: Session) => (await c.query(PREFLIGHT)).rows[0].status
  const gone = `DELETE FROM team_members WHERE user_id = '${MEMBER}'`

  it('no row is touched by applying, repeating or undoing it, and repeating changes nothing', () => inTransaction('review_073', async (c) => {
    await c.query(PEOPLE)
    const [rows, before] = [await data(c), await catalog(c)]
    await c.query(inside(M074))
    const applied = await catalog(c)
    await c.query(inside(M074))
    expect(await catalog(c)).toEqual(applied)
    await c.query(inside(UNDO))
    const undone = await catalog(c)
    await c.query(inside(UNDO))
    expect(await catalog(c)).toEqual(undone)
    await c.query(inside(M074))
    expect(differ(await catalog(c), applied)).toEqual([])
    expect(await data(c)).toEqual(rows)
    // What stays after undoing it, all named in the file: history and who left, one central question, fixed search paths.
    expect(differ(before, undone)).toEqual([
      'column users.avatar_url', 'column users.full_name',
      'foreign key retro_cards.retro_cards_participant_id_fkey', 'foreign key retro_votes.retro_votes_participant_id_fkey',
      'foreign key team_departures.team_departures_team_id_fkey', 'foreign key team_departures.team_departures_user_id_fkey',
      ...['board_cards(uuid)', 'can_create_retro(uuid)', 'can_view_participants(uuid)', 'can_view_retro(uuid)', 'check_vote_limit()', 'claim_moderator(uuid)', 'cleanup_retro_participants_on_leave()',
        'dissolve_group_if_empty(uuid)', 'handle_group_dissolution()', 'handle_new_user()', 'hold_my_membership(uuid)', 'is_team_member(uuid)', 'my_open_retro_ids()', 'my_participant_ids()', 'my_retro_ids()',
        'still_takes_part(uuid,uuid)', 'takes_part_in_retro(uuid,uuid)', 'touch_participant(uuid)', 'transfer_moderator(uuid,uuid)', 'voting_is_open(uuid,uuid,uuid)'].map((f) => `function ${f}`),
      'policy retro_cards.Author can reveal card', 'policy retro_cards.Authors can delete own cards', 'table team_departures'].sort())
  }))

  it('before it, leaving destroyed the finished retro; after undoing it, history stays and people who left stay out', () => inTransaction('review_073', async (c) => {
    await c.query(PEOPLE)
    const left = async () => (await c.query(`SELECT (SELECT count(*) FROM retro_cards)::int AS cards, (SELECT count(*) FROM retro_votes)::int AS votes, (SELECT count(*) FROM retro_participants)::int AS entries`)).rows[0]
    await c.query('SAVEPOINT s')
    await as(c, MEMBER, gone)
    expect(await left()).toEqual({ cards: 0, votes: 0, entries: 1 }) // the defect
    await c.query('ROLLBACK TO s')
    await c.query(inside(M074))
    await as(c, MEMBER, gone)
    await c.query(inside(UNDO))
    expect(await left()).toEqual({ cards: 1, votes: 2, entries: 3 })
    expect(await as(c, MEMBER, 'SELECT id FROM retros')).toEqual([])
    expect(await as(c, MEMBER, `SELECT * FROM board_cards('${PREV}')`)).toEqual([])
    expect(await as(c, MOD, `SELECT * FROM board_cards('${PREV}')`)).toHaveLength(1)
    // The old rules for the rest: any link lets people in, and an entry alone is enough.
    await as(c, MOD, `INSERT INTO retro_participants (retro_id, user_id) VALUES ('${PREV}', '${OUTSIDER}')`)
    expect(await as(c, OUTSIDER, `SELECT * FROM board_cards('${PREV}')`)).toHaveLength(1)
    await as(c, MEMBER, `SELECT join_team_via_retro('${PREV}')`)
    expect(await as(c, MEMBER, 'SELECT id FROM retros')).toHaveLength(2)
    await as(c, MEMBER, gone)
    expect(await left()).toEqual({ cards: 1, votes: 2, entries: 4 })
  }))

  it('the preflight: GO before, IN PLACE after, UNDONE after undoing, and no personal data', () => inTransaction('review_073', async (c) => {
    await c.query(PEOPLE)
    expect(await verdict(c)).toBe('GO')
    await c.query(inside(M074))
    expect(await verdict(c)).toBe('IN PLACE')
    await c.query(inside(UNDO))
    expect(await verdict(c)).toBe('UNDONE')
    await c.query(inside(M074).replace(/\n/g, '\r\n'))
    const { rows } = await c.query(PREFLIGHT)
    expect(rows[0].status).toBe('IN PLACE')
    expect(JSON.stringify(rows)).not.toMatch(/example\.test|0000-4000/)
  }))
  it('works on a database that differs from the migrations as production does', () => inTransaction('review_073', async (c) => {
    await c.query(`DROP POLICY "Participants can update action items" ON action_items;
      CREATE POLICY "Owners can delete teams" ON teams FOR DELETE USING (owner_id = auth.uid());
      CREATE POLICY "Users can insert own profile" ON users FOR INSERT WITH CHECK (auth.uid() = id)`)
    expect(await verdict(c)).toBe('GO')
    await c.query(PEOPLE)
    const rows = await data(c)
    await c.query(inside(M074))
    expect(await verdict(c)).toBe('IN PLACE')
    expect(await data(c)).toEqual(rows)
    // The rule for new profiles does not open a way to another address.
    const profile = (user: string, more = '') => as(c, user, `INSERT INTO users (id, email) VALUES ('${MEMBER}', 'other@example.test') ${more}`)
    expect(await profile(MEMBER)).toMatch(/duplicate key/)
    expect(await profile(MEMBER, 'ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email')).toMatch(/permission denied/)
    expect(await profile(OUTSIDER)).toMatch(/row-level security/)
    // Deleting a team is for its owner, takes everything with it as before, and records no departure.
    await as(c, MEMBER, `DELETE FROM teams WHERE id = '${TEAM}'`)
    expect(await data(c)).toEqual(rows)
    await c.query('SAVEPOINT s')
    expect(await as(c, MOD, `DELETE FROM teams WHERE id = '${TEAM}'`)).toEqual([])
    expect((await c.query(`SELECT (SELECT count(*) FROM teams)::int AS teams, (SELECT count(*) FROM retros)::int AS retros, (SELECT count(*) FROM retro_votes)::int AS votes, (SELECT count(*) FROM team_departures)::int AS gone`)).rows[0]).toEqual({ teams: 0, retros: 0, votes: 0, gone: 0 })
    await c.query('ROLLBACK TO s')
    await c.query(inside(UNDO))
    expect(await verdict(c)).toBe('UNDONE')
    await c.query(inside(M074))
    expect(await verdict(c)).toBe('IN PLACE')
    expect(await data(c)).toEqual(rows)
  }))
  it.each([
    ['anybody can delete a team', 'CREATE POLICY "Owners can delete teams" ON teams FOR DELETE USING (true)', /teams: Owners can delete teams/],
    ['anybody can add a profile', 'CREATE POLICY "Users can insert own profile" ON users FOR INSERT WITH CHECK (true)', /users: Users can insert own profile/],
    ['the rule for updating actions is wider', 'ALTER POLICY "Participants can update action items" ON action_items USING (true)', /Participants can update action items/],
  ])('a known difference that is not as it was looked at stops it: %s', (_what, change, named) => inTransaction('review_073', async (c) => {
    await c.query(change)
    const rows = (await c.query(PREFLIGHT)).rows
    expect(rows[0].status).toBe('STOP')
    expect(JSON.stringify(rows)).toMatch(named)
  }))
  it('the preflight and 074 accept the function for dissolving groups as production had it before 069', () => inTransaction('review_073', async (c) => {
    const M051 = read('migrations/051_prod_fixes.sql').replace(/\r/g, '')
    const at = M051.indexOf('CREATE OR REPLACE FUNCTION public.dissolve_group_if_empty')
    const live = M051.slice(at, M051.indexOf('GRANT EXECUTE ON FUNCTION public.dissolve_group_if_empty', at)).replace(/^ *--.*\n/gm, '')
    await c.query(live)
    expect(await verdict(c)).toBe('GO')
    await c.query(live.replace('<= 1', '<= 2'))
    expect(await verdict(c)).toBe('STOP')
    await c.query(live)
    await c.query(inside(M074))
    expect(await verdict(c)).toBe('IN PLACE')
  }))
  it.each([
    ['another rule adds members', 'CREATE POLICY more ON team_members FOR INSERT WITH CHECK (true)', 'STOP', /team_members: more/],
    ['another rule reads participants', 'CREATE POLICY more ON retro_participants FOR SELECT USING (true)', 'STOP', /retro_participants: more/],
    ['a rule was changed', `ALTER POLICY "Members can leave team" ON team_members USING (user_id = auth.uid())`, 'STOP', /Members can leave team/],
    ['a function was changed', `CREATE OR REPLACE FUNCTION public.my_team_retro_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT id FROM public.retros $$`, 'STOP', /my_team_retro_ids/],
    ['an unknown function reads entries with other rights', `CREATE FUNCTION public.more() RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$ SELECT count(*) FROM public.retro_participants $$`, 'STOP', /more\(\)/],
    ['there is another trigger', 'CREATE TRIGGER more AFTER DELETE ON team_members FOR EACH ROW EXECUTE FUNCTION cleanup_retro_participants_on_leave()', 'STOP', /team_members: more/],
    ['somebody would lose access', `INSERT INTO retro_participants (retro_id, user_id) VALUES ('${CUR}', '${OUTSIDER}')`, 'LOOK', /./],
    ['the clock is not UTC', `SET LOCAL timezone = 'Europe/Istanbul'`, 'STOP', /Europe/],
  ])('the preflight notices when %s', (_what, change, status, names) => inTransaction('review_073', async (c) => {
    await c.query(PEOPLE)
    await c.query(change)
    const { rows } = await c.query(PREFLIGHT)
    expect(rows[0].status).toBe(status)
    expect(rows.filter((r) => ['unexpected', 'look'].includes(r.status as string)).map((r) => r.details).join()).toMatch(names)
  }))
  it.each([
    ['there is a rule it does not know', 'review_073', 'CREATE POLICY more ON team_members FOR INSERT WITH CHECK (user_id = auth.uid())', /rules this migration does not know: team_members: more/],
    ['the schema was built from 029, which lacks 064', 'baseline_062', 'SELECT 1', /not complete/],
  ])('it stops without changing anything when %s', (_what, name, change, message) => inTransaction(name, async (c) => {
    await c.query(change)
    const before = await catalog(c)
    await c.query('SAVEPOINT s')
    await expect(c.query(inside(M074))).rejects.toThrow(message)
    await c.query('ROLLBACK TO s')
    expect(await catalog(c)).toEqual(before)
  }))
  it('undoing what is not there changes nothing', () => inTransaction('review_073', async (c) => {
    await expect(c.query(inside(UNDO))).rejects.toThrow(/074 is not in place/)
  }))
})

vi.setConfig({ testTimeout: 30_000 })
