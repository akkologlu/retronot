/**
 * Migration 075: what a retro decided stays as it was decided. Who may do what in which
 * phase is in authorization-matrix.test.ts; this is about requests that arrive late, what
 * the application does, what the database does by itself, and applying and undoing it.
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as cardActions from '@/app/actions/card'
import * as retroActions from '@/app/actions/retro'
import * as teamActions from '@/app/actions/team'
import type { Phase } from '@/lib/phases'
import { A, actionOf, api, B, C, CUR, MEMBER, MOD, NEXT, OUTSIDER, PREV, reset, resolver, statusOf, successorsOf, TEAM, voteActions } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ cardRatelimit: { limit: async () => ({ success: true }) }, inviteRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const read = (f: string) => fs.readFileSync(`supabase/${f}`, 'utf8')
const [M075, UNDO, PREFLIGHT] = [read('migrations/075_closed_retros_stay_closed.sql'), read('operations/rollback_075_closed_retros.sql'), read('checks/986_closed_retros_preflight.sql')]
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [MINE, THEIRS, GROUP, TPL] = [id(701), id(702), id(703), id(704)]
type Row = Record<string, unknown>

let db: PgReviewDb
const as = (user: string, table: string) => api(db, user).from(table)
/** The moderator went on `seconds` ago. */
const moved = (phase: string, seconds: number, more: Row = {}) =>
  db.patch('retros', CUR, { phase, phase_started_at: new Date(Date.now() - seconds * 1000).toISOString(), ...more })
const add = (values: Row = {}, user = MOD) => as(user, 'action_items').insert({ retro_id: CUR, content: 'new', ...values }).select('*')
const card = async (which: string) => (await db.rows('retro_cards')).find((c) => c.id === which)

beforeAll(async () => {
  h.db = db = await createReviewDb('review_062')
  // The API always sets the headers; without them the rules for guests stop with an error.
  ;(db.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
beforeEach(async () => {
  await reset(db)
  await db.seed('retro_groups', [{ id: GROUP, retro_id: CUR, name: 'g' }])
  await db.seed('retro_cards', [[MINE, MOD], [THEIRS, MEMBER]].map(([card_id, author_id]) => ({ id: card_id, retro_id: CUR, content: 'text', column_name: 'x', author_id, group_id: GROUP })))
})
afterAll(async () => { await db.pool.end() })

describe('requests that were on their way when the moderator went on', () => {
  it.each(['vote', 'summary'])('an action added while discussing is saved in "%s" during the first 15 seconds, not later', async (phase) => {
    await moved(phase, 10)
    expect((await add()).error).toBeNull()
    await moved(phase, 20)
    expect((await add()).error).toMatchObject({ code: '42501', message: 'Action items are added while discussing' })
    // The clock of the application may be a little ahead, but not more.
    await moved(phase, -3)
    expect((await add()).error).toBeNull()
    await moved(phase, -60)
    expect((await add()).error).not.toBeNull()
  })
  it('the same for deleting one, and for its due date', async () => {
    const [{ id: first }] = (await (moved('discuss', 100), add())).data as Row[]
    await moved('summary', 10)
    expect((await as(MOD, 'action_items').update({ due_date: '2026-05-01' }).eq('id', first)).error).toBeNull()
    await moved('summary', 20)
    expect((await as(MOD, 'action_items').update({ due_date: '2026-05-02' }).eq('id', first)).error?.message).toBe('This retro is finished')
    expect((await as(MOD, 'action_items').delete().eq('id', first)).error?.message).toMatch(/moved on/)
    expect(await actionOf(db, first as string)).toMatchObject({ due_date: '2026-05-01' })
    await moved('summary', 10)
    expect((await as(MOD, 'action_items').delete().eq('id', first)).error).toBeNull()
  })
  it('nobody can start these seconds again in a finished retro', async () => {
    await moved('summary', 3600)
    expect((await as(MOD, 'retros').update({ phase_started_at: new Date().toISOString() }).eq('id', CUR)).error?.message).toBe('This retro is finished')
    expect((await add()).error).not.toBeNull()
  })
  it('they give nobody else a right, and nothing to an archived retro', async () => {
    await moved('summary', 5)
    expect((await add({}, MEMBER)).error?.code).toBe('42501')
    await moved('summary', 5, { archived_at: new Date().toISOString() })
    expect((await add()).error?.message).toBe('This retro is archived')
  })
  it('moving cards ends at once: the others are voting already', async () => {
    await moved('vote', 0)
    expect((await as(MOD, 'retro_cards').update({ group_id: null }).eq('id', MINE)).error).toMatchObject({ code: '42501', message: 'Cards can only be moved while grouping' })
    expect((await as(MOD, 'retro_groups').insert({ retro_id: CUR, name: 'late' })).error?.message).toBe('Groups can only be changed while grouping')
  })
  it('a change that waits for another one asks for the phase again before it is saved', async () => {
    await moved('group', 60)
    const c = await db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query(`UPDATE retro_cards SET column_name = 'held' WHERE id = '${MINE}'`)
      await c.query(`UPDATE retros SET phase = 'vote' WHERE id = '${CUR}'`)
      const waiting = as(MEMBER, 'retro_cards').update({ column_name: 'late' }).eq('id', MINE).then((r) => r)
      await vi.waitFor(async () => expect((await db.sql(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).length).toBeGreaterThan(0), { timeout: 5000 })
      await c.query('COMMIT')
      expect((await waiting).error?.message).toBe('Cards can only be moved while grouping')
    } finally { c.release() }
    expect((await card(MINE))!.column_name).toBe('held')
  })
})

describe('what the application does', () => {
  it('a whole retro, from the review to the archive', async () => {
    const app = { ...retroActions, ...teamActions, ...cardActions, ...voteActions(() => db) }
    const by = (user: string) => { db.user = user; return app }
    const now = async () => (await db.rows('retros')).find((r) => r.id === CUR)!.phase as Phase
    const forward = async () => expect(await by(MOD).advancePhase(CUR, await now())).toMatchObject({ success: true })
    const back = async () => expect(await by(MOD).goToPreviousPhase(CUR, await now())).toMatchObject({ success: true })
    const ok = async (request: PromiseLike<{ data: unknown; error: unknown }>) => { const { data, error } = await request; expect(error).toBeNull(); expect(data).toHaveLength(1) }

    // Review: decide, change the date of a carried one, delete another.
    for (const [item, decision] of [[A, 'carried'], [B, 'carried'], [C, 'done']] as const) expect(await by(MOD).resolvePreviousActionItem(CUR, item, decision)).toMatchObject({ success: true })
    await ok(as(MOD, 'action_items').update({ due_date: '2026-06-01' }).eq('carried_over_from', A).select('id'))
    await ok(as(MOD, 'action_items').delete().eq('carried_over_from', B).select('id'))
    await forward()
    await back()
    await forward()
    // Write.
    const added = (await by(MEMBER).createCard(CUR, 'third', 'x')).card as { id: string }
    expect(await by(MEMBER).updateCardContent(added.id, 'third, edited')).toEqual({ success: true })
    // Group: merge two, take one out again, tidy up, rename.
    await forward()
    const made = (await as(MEMBER, 'retro_groups').insert({ retro_id: CUR, name: 'Group' }).select('*')).data as Row[]
    for (const which of [added.id, THEIRS]) await ok(as(MEMBER, 'retro_cards').update({ group_id: made[0].id, column_name: 'x' }).eq('id', which).select('id'))
    await ok(as(MOD, 'retro_groups').update({ name: 'Named' }).eq('id', made[0].id as string).select('id'))
    expect((await api(db, MEMBER).rpc('dissolve_group_if_empty', { p_group_id: GROUP })).error).toBeNull()
    expect((await db.rows('retro_groups')).map((g) => g.name)).toEqual(['Named'])
    // Vote and discuss.
    await forward()
    expect((await by(MEMBER).createVote(CUR, THEIRS)).error).toBeUndefined()
    await back()
    expect(await by(MEMBER).updateCardContent(added.id, 'after going back')).toEqual({ success: true })
    await forward()
    await forward()
    expect(await by(MOD).setDiscussionCard(CUR, THEIRS)).toEqual({ success: true })
    expect(await by(MEMBER).revealCardAuthor(THEIRS)).toEqual({ success: true })
    await ok(add({ card_id: THEIRS, completed: false, assigned_to_user_id: MEMBER, due_date: '2026-07-01', created_by: MOD }))
    await forward()
    expect(await now()).toBe('summary')
    // Afterwards: the team page. Then the archive, and back.
    const [action] = (await db.rows('action_items')).filter((a) => a.retro_id === CUR && a.card_id === THEIRS)
    expect(await by(MEMBER).toggleActionItem(action.id as string, true)).toEqual({ success: true })
    expect(await by(MOD).archiveRetro(CUR)).toEqual({})
    expect(await by(MEMBER).toggleActionItem(action.id as string, false)).toEqual({ error: 'This retro is archived' })
    expect(await by(MOD).unarchiveRetro(CUR)).toEqual({})
    expect(await by(MEMBER).toggleActionItem(action.id as string, false)).toEqual({ success: true })
  })
  it('says what happened when a card is changed too late', async () => {
    await moved('discuss', 60)
    db.user = MEMBER
    const over = 'This card can no longer be changed: the retro has moved on'
    expect(await cardActions.updateCardContent(THEIRS, 'late')).toEqual({ error: over })
    expect(await cardActions.deleteCard(THEIRS)).toEqual({ error: over })
    expect(await cardActions.updateCardContent(MINE, 'not mine')).toEqual({ error: 'Card not found' })
    await moved('summary', 60)
    expect(await retroActions.revealCardAuthor(THEIRS)).toEqual({ error: 'This retro is finished' })
    expect(await retroActions.revealCardAuthor(MINE)).toEqual({ error: 'Not your card' })
    // Sending again what is already saved is no reason to refuse.
    expect(await cardActions.updateCardContent(THEIRS, 'text')).toEqual({ success: true })
  })
  it('an action gets the person and the time of the request', async () => {
    await moved('discuss', 60)
    const [row] = (await add({ created_at: '2020-01-01T00:00:00Z' })).data as Row[]
    expect(row.created_by).toBe(MOD)
    expect(Math.abs(Date.now() - Date.parse(row.created_at as string))).toBeLessThan(60_000)
  })
  it('a retro without a team: actions for who takes part', async () => {
    await moved('discuss', 60, { team_id: null })
    expect((await add({ assigned_to_user_id: MEMBER })).error).toBeNull()
    expect((await add({ assigned_to_user_id: OUTSIDER })).error?.message).toMatch(/member of the team/)
  })
})

describe('what the database does by itself', () => {
  it('a review decides about actions of a finished retro and carries them over', async () => {
    const resolve = resolver(() => db)
    expect((await resolve(A, 'carried')).data).toMatchObject({ status: 'carried', applied: true })
    expect(await successorsOf(db, A)).toHaveLength(1)
    // Also when the one before was archived in the meantime: otherwise this retro could not go on.
    await db.patch('retros', PREV, { archived_at: new Date().toISOString() })
    expect((await resolve(B, 'done')).data).toMatchObject({ status: 'done', applied: true })
  })
  it('an archived retro decides nothing, and goes on where it was when it is back', async () => {
    const resolve = resolver(() => db)
    await db.patch('retros', CUR, { archived_at: new Date().toISOString() })
    expect((await resolve(A, 'done')).error).toMatchObject({ code: '42501', message: 'This retro is archived' })
    expect([await statusOf(db, A), (await actionOf(db, A))!.completed]).toEqual(['pending', false])
    await db.patch('retros', CUR, { archived_at: null })
    expect((await resolve(A, 'done')).error).toBeNull()
  })
  it('a group of one is tidied up late, but never in a finished or archived retro', async () => {
    const other = async (values: Row) => {
      await db.sql(`DELETE FROM retro_cards WHERE id = '${THEIRS}'; DELETE FROM retro_groups WHERE id = '${GROUP}'`)
      await db.seed('retro_groups', [{ id: GROUP, retro_id: CUR, name: 'g' }])
      await db.patch('retro_cards', MINE, { group_id: GROUP })
      await db.patch('retros', CUR, { archived_at: null, ...values })
      expect((await api(db, MEMBER).rpc('dissolve_group_if_empty', { p_group_id: GROUP })).error).toBeNull()
      return (await db.rows('retro_groups')).length === 0
    }
    expect([await other({ phase: 'group' }), await other({ phase: 'vote' }), await other({ phase: 'summary' }), await other({ phase: 'vote', archived_at: new Date().toISOString() })]).toEqual([true, true, false, false])
  })
  it('deleting a card, an account or a retro reaches closed retros as before', async () => {
    await moved('discuss', 60)
    const [{ id: action }] = (await add({ card_id: THEIRS, assigned_to_user_id: MEMBER })).data as Row[]
    await moved('summary', 60, { archived_at: new Date().toISOString() })
    await db.remove('retro_cards', THEIRS)
    expect(await actionOf(db, action as string)).toMatchObject({ card_id: null, assigned_to_user_id: MEMBER })
    await db.sql(`UPDATE retros SET created_by = '${MOD}', moderator_id = '${MOD}' WHERE id = '${NEXT}'; DELETE FROM retro_participants WHERE user_id = '${MEMBER}'; DELETE FROM users WHERE id = '${MEMBER}'`)
    expect(await actionOf(db, action as string)).toMatchObject({ assigned_to_user_id: null })
    await db.remove('retros', CUR)
    expect([await db.rows('retro_cards'), await actionOf(db, action as string)]).toEqual([[], undefined])
  })
  it('an administrator can still correct anything by hand', async () => {
    await moved('summary', 60, { archived_at: new Date().toISOString() })
    await db.patch('retro_cards', MINE, { column_name: 'corrected', group_id: null, author_revealed: true })
    await db.patch('retro_groups', GROUP, { name: 'corrected' })
    await db.patch('retros', CUR, { name: 'corrected' })
    await db.seed('action_items', [{ retro_id: CUR, content: 'by hand', created_by: MEMBER }])
  })
})

describe('applying, repeating and undoing it', () => {
  type Session = { query: (text: string) => Promise<{ rows: Row[] }> }
  const body = (sql: string) => sql.replace(/\r/g, '').replace(/^(BEGIN|COMMIT);$/gm, '')
  async function inTransaction(name: string, fn: (c: Session) => Promise<void>) {
    const other = await createReviewDb(name)
    await other.clear() // rows of the other test files
    const c = await other.pool.connect()
    try { await c.query('BEGIN'); await fn(c as Session) } finally { await c.query('ROLLBACK'); c.release(); await other.pool.end() }
  }
  const catalog = async (c: Session) => Object.fromEntries((await c.query(`
    SELECT 'function ' || p.oid::regprocedure AS what, regexp_replace(pg_get_functiondef(p.oid), '\\s+', ' ', 'g') || coalesce((SELECT string_agg(a::text, ',' ORDER BY a::text) FROM unnest(p.proacl) a), '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy ' || tablename || '.' || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies`)).rows.map((r) => [r.what, r.is]))
  const differ = (a: Row, b: Row) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort()
  const data = async (c: Session) => (await c.query(`
    SELECT n.t, query_to_xml(format('SELECT * FROM public.%I ORDER BY 1, 2', n.t), true, true, '')::text AS rows
    FROM (VALUES ('retros'), ('retro_votes'), ('retro_cards'), ('retro_groups'), ('retro_participants'), ('action_items'), ('team_members'), ('retro_templates')) AS n(t)`)).rows
  const answer = async (c: Session) => (await c.query(PREFLIGHT)).rows
  const verdict = async (c: Session) => (await answer(c))[0].status
  const ROWS = `
    INSERT INTO auth.users VALUES ('${MOD}', 'a@example.test'), ('${MEMBER}', 'b@example.test');
    INSERT INTO teams (id, name, owner_id) VALUES ('${TEAM}', 'T', '${MOD}');
    INSERT INTO team_members (team_id, user_id) VALUES ('${TEAM}', '${MOD}');
    INSERT INTO retros (id, team_id, name, template_type, phase, created_by, archived_at) VALUES ('${PREV}', '${TEAM}', 'secret name', 'x', 'summary', '${MOD}', NULL), ('${CUR}', '${TEAM}', 'live', 'x', 'group', '${MOD}', now());
    INSERT INTO retro_participants (retro_id, user_id) VALUES ('${PREV}', '${MOD}');
    INSERT INTO retro_groups (id, retro_id, name) VALUES ('${GROUP}', '${PREV}', 'g');
    INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, group_id) VALUES ('${MINE}', '${PREV}', 'secret text', 'x', '${MOD}', '${GROUP}');
    INSERT INTO action_items (id, retro_id, card_id, content, created_by, assigned_to_user_id) VALUES ('${A}', '${CUR}', '${MINE}', 'odd one', '${MEMBER}', '${MEMBER}');
    INSERT INTO retro_templates (id, team_id, name, columns, created_by) VALUES ('${TPL}', '${TEAM}', 'T', '[]', '${MEMBER}');`
  const NEWS = ['function dissolve_group_if_empty(uuid)', 'function guard_action_items()', 'function guard_groups()', 'function guard_retros_when_finished()', 'function protect_cards_by_phase()', 'function resolve_previous_action_item(uuid,uuid,text)',
    'policy retro_templates.Template creator can delete', 'policy retro_templates.Template creator can update',
    'trigger action_items.guard_action_items', 'trigger retro_cards.protect_cards_by_phase', 'trigger retro_groups.guard_groups', 'trigger retros.guard_retros_when_finished']

  it('no row is touched by any of it; repeating changes nothing; the undo leaves only the rule for templates', () => inTransaction('review_074', async (c) => {
    await c.query(ROWS)
    const [rows, before] = [await data(c), await catalog(c)]
    expect(await verdict(c)).toBe('GO')
    await c.query(body(M075))
    const after = await catalog(c)
    expect(differ(before, after)).toEqual(NEWS)
    expect(await verdict(c)).toBe('IN PLACE')
    await c.query(body(M075))
    expect(differ(after, await catalog(c))).toEqual([])
    for (let i = 0; i < 2; i++) {
      await c.query(body(UNDO))
      expect(differ(before, await catalog(c))).toEqual(NEWS.filter((n) => n.startsWith('policy')))
      expect(await verdict(c)).toBe('UNDONE')
    }
    // Pasted into the SQL editor on Windows.
    await c.query(body(M075).replace(/\n/g, '\r\n'))
    expect(differ(after, await catalog(c))).toEqual([])
    expect(await verdict(c)).toBe('IN PLACE')
    expect(await data(c)).toEqual(rows)
    // With what came later, the database is complete.
    for (const later of fs.readdirSync('supabase/migrations').filter((f) => f >= '076').sort()) await c.query(body(read(`migrations/${later}`)))
    expect((await c.query(read('checks/995_verify_production_readiness.sql'))).rows.filter((r) => r.requirement === 'required' && r.status === 'FAIL')).toEqual([])
  }))
  it('the preflight counts, and names nobody', () => inTransaction('review_074', async (c) => {
    await c.query(ROWS)
    await c.query('SET TRANSACTION READ ONLY')
    const rows = await answer(c)
    expect(Object.fromEntries(rows.filter((r) => String(r.check_id).startsWith('I')).map((r) => [r.check_id, r.details]))).toEqual({ 'I-01': '1', 'I-02': '1', 'I-03': '1', 'I-04': '0', 'I-05': '1', 'I-06': '1' })
    expect(JSON.stringify(rows)).not.toMatch(/secret|example\.test|00000000-/)
  }))
  it('works without the rule that production lacks', () => inTransaction('review_074', async (c) => {
    await c.query('DROP POLICY "Participants can update action items" ON action_items')
    expect(await verdict(c)).toBe('GO')
    await c.query(body(M075))
    expect(await verdict(c)).toBe('IN PLACE')
    await c.query(body(UNDO))
    expect(await verdict(c)).toBe('UNDONE')
  }))
  it.each([
    ['a rule nobody knows', 'CREATE POLICY more ON retro_groups FOR ALL USING (true)', /retro_groups: more/],
    ['a rule for templates nobody knows', 'CREATE POLICY more ON retro_templates FOR DELETE USING (true)', /retro_templates: more/],
    ['a trigger nobody knows', 'CREATE TRIGGER more BEFORE UPDATE ON retros FOR EACH ROW EXECUTE FUNCTION guard_retro_changes()', /retros: more/],
    ['an older guard that is off', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_card_owner', /protect_card_owner/],
    ['an older guard that runs as its owner', 'ALTER FUNCTION guard_retro_changes() SECURITY DEFINER', /guard_retro_changes/],
    ['another time zone', `SET LOCAL TimeZone = 'Europe/Istanbul'`, /Istanbul/],
  ])('the preflight stops at %s', (_what, change, named) => inTransaction('review_074', async (c) => {
    await c.query(change)
    const rows = await answer(c)
    expect(rows[0].status).toBe('STOP')
    expect(rows.filter((r) => r.status === 'unexpected').map((r) => r.details).join()).toMatch(named)
  }))
  it.each([
    ['074 is missing', 'review_073', '', /migrations 062, 068, 069 and 074/],
    ['the 029 history, where 074 stops too', 'baseline_062', '', /migrations 062, 068, 069 and 074/],
    ['somebody added a rule for templates', 'review_074', 'CREATE POLICY more ON retro_templates FOR UPDATE USING (true)', /does not know: more/],
  ])('075 stops and changes nothing: %s', (_what, name, change, message) => inTransaction(name, async (c) => {
    if (change) await c.query(change)
    const before = await catalog(c)
    await c.query('SAVEPOINT s')
    await expect(c.query(body(M075))).rejects.toThrow(message)
    await c.query('ROLLBACK TO s')
    expect(differ(before, await catalog(c))).toEqual([])
  }))
  it('undone, a retro still works, and who left still cannot touch templates', () => inTransaction('review_062', async (c) => {
    await c.query(ROWS)
    await c.query(`SET LOCAL request.headers = '{}'`)
    await c.query(body(UNDO))
    const act = async (user: string, sql: string) => {
      await c.query(`SAVEPOINT u; SELECT set_config('request.jwt.claims', '{"sub":"${user}"}', true); SET LOCAL ROLE authenticated`)
      try { return ((await c.query(sql)) as unknown as { rowCount: number }).rowCount } catch (e) { await c.query('ROLLBACK TO u'); return (e as Error).message } finally { await c.query('RESET ROLE') }
    }
    expect(await act(MOD, `UPDATE retro_groups SET name = 'x' WHERE id = '${GROUP}'`)).toBe(1)
    expect(await act(MEMBER, 'DELETE FROM retro_templates')).toBe(0)
  }))
})
