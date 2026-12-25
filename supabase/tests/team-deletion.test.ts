/** Migration 081: a team can be deleted only while it has no retro, also when two people act at the same moment. */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTeam } from '@/app/actions/team'
import { api, MEMBER, MOD, OTHER_TEAM, OUTSIDER, retro, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown, noMembers: false }))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => {
    const client = (h.db as PgReviewDb).client() as unknown as { from: (t: string) => object }
    const from = client.from.bind(client)
    if (h.noMembers) client.from = (t) => (t === 'team_members' ? { insert: async () => ({ error: { message: 'no answer' } }) } : from(t))
    return client
  },
}))

const read = (file: string) => fs.readFileSync(`supabase/${file}.sql`, 'utf8')
/** Without its own transaction; the search path that 081 sets ends with it. */
const inside = (sql: string) => `${sql.replace(/^(BEGIN|COMMIT);(?=\r?$)/gm, '')}\nRESET search_path;`
const M081 = read('migrations/081_teams_with_retros_stay'), UNDO = read('operations/rollback_081_team_deletion'), PREFLIGHT = read('checks/984_team_deletion_preflight')
/** A database can have it, before 081 and after it. No migration creates it, 081 neither: elsewhere nobody deletes teams through the API. */
const RULE = 'CREATE POLICY "Owners can delete teams" ON public.teams FOR DELETE USING (owner_id = auth.uid())'

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [RETRO, CARD, GROUP, ENTRY, POLL, EMPTY, ALONE, FORMER] = [701, 702, 703, 704, 705, 706, 707, 4].map(id)
const DELETE = (team = TEAM) => `DELETE FROM teams WHERE id = '${team}'`
const CREATE = (n: number, team = TEAM) => `INSERT INTO retros (id, team_id, name, template_type, phase, created_by) VALUES ('${id(n)}', '${team}', 'new', 'x', 'lobby', '${MEMBER}')`
const STAYS = { code: '23503', message: 'update or delete on table "teams" violates foreign key constraint "retros_team_id_fkey" on table "retros"' }
const NO_TEAM = { code: '23503', message: 'insert or update on table "retros" violates foreign key constraint "retros_team_id_fkey"' }

type Outcome = { rows: Record<string, unknown>[]; count: number; error?: { code: string; message: string } }
type Conn = { query: (q: string, v?: unknown[]) => Promise<{ rows: Record<string, unknown>[]; rowCount: number }>; release: () => void }

/** People: MOD owns TEAM and EMPTY, MEMBER is in both, FORMER left, OUTSIDER owns OTHER_TEAM with a retro of its own. */
async function people(db: PgReviewDb) {
  await db.clear()
  db.user = MOD
  await db.seed('users', [MOD, MEMBER, OUTSIDER, FORMER].map((u, i) => ({ id: u, email: `u${i}@example.test`, full_name: `U${i}` })))
  await db.seed('teams', [{ id: TEAM, name: 'T', owner_id: MOD }, { id: EMPTY, name: 'E', owner_id: MOD }, { id: OTHER_TEAM, name: 'O', owner_id: OUTSIDER }])
  await db.seed('team_members', [[TEAM, MOD], [TEAM, MEMBER], [TEAM, FORMER], [EMPTY, MOD], [EMPTY, MEMBER], [OTHER_TEAM, OUTSIDER]].map(([team_id, user_id]) => ({ team_id, user_id })))
  await db.sql(`DELETE FROM team_members WHERE user_id = '${FORMER}'`)
  await db.seed('retros', [retro(id(799), OTHER_TEAM, 'summary', OUTSIDER)])
}
/** One retro with something in every table that belongs to a retro. */
async function history(db: PgReviewDb, phase: string, archived: boolean) {
  await db.sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO retros (id, team_id, name, template_type, phase, created_by, moderator_id, archived_at) VALUES ('${RETRO}', '${TEAM}', 'Sprint', 'x', '${phase}', '${MOD}', '${MOD}', ${archived ? 'now()' : 'NULL'});
    INSERT INTO retro_participants (id, retro_id, user_id) VALUES ('${ENTRY}', '${RETRO}', '${MOD}'), ('${id(710)}', '${RETRO}', '${MEMBER}'), ('${id(711)}', '${RETRO}', '${FORMER}');
    INSERT INTO retro_groups (id, retro_id, name) VALUES ('${GROUP}', '${RETRO}', 'G');
    INSERT INTO retro_cards (id, retro_id, content, column_name, author_id, group_id) VALUES ('${CARD}', '${RETRO}', 'said', 'x', '${MEMBER}', '${GROUP}'), ('${id(712)}', '${RETRO}', 'by one who left', 'x', '${FORMER}', '${GROUP}');
    INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${RETRO}', '${CARD}', '${ENTRY}'), ('${RETRO}', '${CARD}', '${id(711)}');
    INSERT INTO action_items (retro_id, card_id, content, assigned_to_user_id) VALUES ('${RETRO}', '${CARD}', 'do', '${MEMBER}'), ('${RETRO}', NULL, 'also do', NULL);
    INSERT INTO retro_card_reactions (card_id, user_id, reaction, retro_id) VALUES ('${CARD}', '${MEMBER}', 'fire', '${RETRO}');
    INSERT INTO retro_mood_results (retro_id, answered, counts) VALUES ('${RETRO}', 3, '{"happy": 3}');
    INSERT INTO retro_polls (id, retro_id, question, options, closed_at, answered, counts) VALUES ('${POLL}', '${RETRO}', 'Q', ARRAY['a', 'b'], now(), 3, ARRAY[2, 1]);
    UPDATE retros SET current_discussion_card_id = '${CARD}' WHERE id = '${RETRO}'; COMMIT`)
}
/** What belongs to a team without being history. */
const belongings = (db: PgReviewDb, team: string) => db.sql(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO invite_links (team_id, token, created_by, expires_at) VALUES ('${team}', '${'a'.repeat(64)}', '${MOD}', now() + interval '1 day');
    INSERT INTO retro_templates (team_id, name, columns, created_by) VALUES ('${team}', 'Mine', '${JSON.stringify([{ id: 'a', name: 'A', color: '#000000' }])}', '${MEMBER}');
    INSERT INTO team_notification_mutes (team_id, user_id) VALUES ('${team}', '${MEMBER}'); COMMIT`)

const TABLES = `SELECT relname AS t FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY 1`
const CONTENT = (t: string) => `SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text), '[]') AS r FROM public.${t} x`
/** Every row of every table. */
async function everything(q: (text: string) => Promise<Record<string, unknown>[]>) {
  const all: Record<string, unknown> = {}
  for (const { t } of await q(TABLES)) all[t as string] = (await q(CONTENT(t as string)))[0].r
  return all
}
const rowsOf = (db: PgReviewDb) => everything((t) => db.sql(t))
const teams = async (db: PgReviewDb) => (await db.rows('teams')).map((t) => t.id)
const retros = async (db: PgReviewDb) => (await db.rows('retros')).map((r) => r.id)

let open: Session[] = []
/** One independent connection with one open transaction. */
class Session {
  private constructor(private c: Conn, readonly pid: number) {}
  static async start(db: PgReviewDb, user?: string, level = 'READ COMMITTED') {
    const c = (await db.pool.connect()) as unknown as Conn
    const s = new Session(c, (await c.query('SELECT pg_backend_pid() AS pid')).rows[0].pid as number)
    open.push(s)
    await c.query(`BEGIN ISOLATION LEVEL ${level}`)
    if (user) { await c.query('SET LOCAL ROLE authenticated'); await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })]) }
    return s
  }
  run = (sql: string): Promise<Outcome> => this.c.query(sql).then((r) => ({ rows: r.rows, count: r.rowCount }), (e) => ({ rows: [], count: 0, error: { code: e.code, message: e.message } }))
  commit = () => this.run('COMMIT')
  async end() { if (!this.c) return; await this.run('ROLLBACK'); this.c.release(); this.c = undefined as never }
  /** Until the server says that this session waits for a lock: nothing here depends on the speed of the machine. */
  async waits(db: PgReviewDb) {
    for (let i = 0; i < 200; i++) {
      if ((await db.sql(`SELECT 1 AS x FROM pg_stat_activity WHERE pid = ${this.pid} AND wait_event_type = 'Lock'`)).length) return
      await new Promise((r) => setTimeout(r, 20))
    }
    throw new Error('it does not wait')
  }
}
afterEach(async () => { for (const s of open) await s.end(); open = [] })
/** A request as the API makes one: one statement in a transaction of its own. */
async function request(db: PgReviewDb, user: string | undefined, sql: string, level?: string) {
  const s = await Session.start(db, user, level)
  return { s, done: s.run(sql).then(async (r) => { const end = await s.run(r.error ? 'ROLLBACK' : 'COMMIT'); return end.error ? end : r }) }
}
const once = async (db: PgReviewDb, user: string | undefined, sql: string) => { const { s, done } = await request(db, user, sql); const r = await done; await s.end(); return r }

/** With 081: `db` has the rule for owners; `bare` does not, as every database built from the migrations. */
let db: PgReviewDb, bare: PgReviewDb, admin: PgReviewDb
beforeAll(async () => {
  admin = await createReviewDb('postgres')
  await admin.sql('DROP DATABASE IF EXISTS review_team_rule')
  await admin.sql('CREATE DATABASE review_team_rule TEMPLATE review_062')
  h.db = db = await createReviewDb('review_team_rule')
  await db.sql(RULE)
  bare = await createReviewDb()
})
afterAll(async () => { await bare.pool.end(); await db.pool.end(); await admin.sql('DROP DATABASE review_team_rule'); await admin.pool.end() })

describe('a team with a retro stays, with everything in it', () => {
  beforeEach(() => people(db))
  const STATES = [...['lobby', 'review', 'write', 'group', 'vote', 'discuss', 'summary'].map((p) => [p, false]), ['summary', true], ['discuss', true]] as [string, boolean][]

  it.each(STATES)('phase %s, archived %s: refused for its owner and for an administrator', async (phase, archived) => {
    await history(db, phase, archived)
    await belongings(db, TEAM)
    const before = await rowsOf(db)
    const { error } = await api(db, MOD).from('teams').delete().eq('id', TEAM)
    expect(error).toMatchObject(STAYS)
    expect((await once(db, undefined, DELETE())).error).toEqual(STAYS)
    expect(await rowsOf(db)).toEqual(before)
  })
  it('refused for service_role too, which no rule stops', async () => {
    await history(db, 'summary', false)
    const s = await Session.start(db)
    await s.run('ALTER ROLE service_role BYPASSRLS; GRANT USAGE ON SCHEMA public TO service_role; GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role; SET LOCAL ROLE service_role; SAVEPOINT a')
    expect(await s.run(DELETE(EMPTY))).toMatchObject({ count: 1 })
    expect((await s.run(DELETE())).error).toEqual(STAYS)
    await s.run('ROLLBACK') // the rights of the role as well
    expect(await retros(db)).toContain(RETRO)
  })
  it('one retro among many teams is enough: a request for all of them deletes none', async () => {
    await history(db, 'summary', true)
    const before = await rowsOf(db)
    expect((await once(db, MOD, 'DELETE FROM teams')).error).toEqual(STAYS)
    expect(await rowsOf(db)).toEqual(before)
  })
  it('an owner who is not a member any more is refused as well', async () => {
    await history(db, 'summary', false)
    await db.sql(`DELETE FROM team_members WHERE team_id = '${TEAM}' AND user_id = '${MOD}'`)
    expect((await once(db, MOD, DELETE())).error).toEqual(STAYS)
  })
  it.each([['a member', MEMBER], ['somebody who left', FORMER], ['the owner of another team', OUTSIDER]])('%s learns nothing and deletes nothing', async (_who, user) => {
    await history(db, 'summary', false)
    const before = await rowsOf(db)
    for (const team of [TEAM, EMPTY]) expect(await once(db, user, DELETE(team))).toEqual({ rows: [], count: 0 })
    expect(await rowsOf(db)).toEqual(before)
  })
  it('a visitor deletes nothing', async () => {
    await history(db, 'summary', false)
    const before = await rowsOf(db)
    const s = await Session.start(db)
    await s.run('SET LOCAL ROLE anon')
    for (const team of [TEAM, EMPTY]) expect(await s.run(DELETE(team))).toEqual({ rows: [], count: 0 })
    await s.commit()
    expect(await rowsOf(db)).toEqual(before)
  })
  it('a retro cannot be moved to another team or to none, nor deleted, so that the team would be empty', async () => {
    for (const [phase, archived] of STATES) {
      await people(db)
      await history(db, phase, archived)
      const before = await rowsOf(db)
      for (const team of [`'${EMPTY}'`, 'NULL']) for (const user of [MOD, MEMBER]) expect((await once(db, user, `UPDATE retros SET team_id = ${team} WHERE id = '${RETRO}'`)).error?.code).toBe('42501')
      for (const user of [MOD, MEMBER]) expect(await once(db, user, `DELETE FROM retros WHERE id = '${RETRO}'`)).toEqual({ rows: [], count: 0 })
      expect((await once(db, MOD, DELETE())).error).toEqual(STAYS)
      expect(await rowsOf(db)).toEqual(before)
    }
  })
})

describe('a team without a retro can be deleted', () => {
  beforeEach(() => people(db))
  it('by its owner, with members, invitations, templates and settings; everything else stays', async () => {
    await history(db, 'summary', false)
    await belongings(db, EMPTY)
    const before = await rowsOf(db)
    expect((await api(db, MOD).from('teams').delete().eq('id', EMPTY)).error).toBeNull()
    const own = (row: unknown) => [(row as { id: string }).id, (row as { team_id?: string }).team_id].includes(EMPTY)
    expect(await rowsOf(db)).toEqual(Object.fromEntries(Object.entries(before).map(([t, rows]) => [t, (rows as unknown[]).filter((r) => !own(r))])))
    expect(await teams(db)).toEqual([TEAM, OTHER_TEAM].sort())
  })
  it('by its owner who is not a member any more', async () => {
    await db.sql(`DELETE FROM team_members WHERE team_id = '${EMPTY}'`)
    expect(await once(db, MOD, DELETE(EMPTY))).toMatchObject({ count: 1 })
  })
  it('once an administrator has deleted its last retro, and not before', async () => {
    await history(db, 'summary', false)
    await db.seed('retros', [retro(id(720), TEAM, 'lobby', MOD)])
    await db.sql(`DELETE FROM retros WHERE id = '${RETRO}'`)
    expect((await once(db, MOD, DELETE())).error).toEqual(STAYS)
    await db.sql(`DELETE FROM retros WHERE id = '${id(720)}'`)
    expect(await once(db, MOD, DELETE())).toMatchObject({ count: 1 })
  })
  it('a retro that belongs to no team stops nothing and stays', async () => {
    await db.sql(`INSERT INTO retros (id, name, template_type, phase, created_by) VALUES ('${ALONE}', 'old', 'x', 'summary', '${MOD}')`)
    expect(await once(db, MOD, DELETE(EMPTY))).toMatchObject({ count: 1 })
    expect(await retros(db)).toContain(ALONE)
  })
  it('createTeam leaves nothing behind when the second step fails', async () => {
    const form = new FormData()
    form.set('name', 'Half')
    h.noMembers = true
    try { expect(await createTeam(form)).toEqual({ error: 'no answer' }) } finally { h.noMembers = false }
    expect((await db.rows('teams')).map((t) => t.name).sort()).toEqual(['E', 'O', 'T'])
    expect(await createTeam(form)).toMatchObject({ success: true })
  })
})

describe('without the rule for owners: 081 gives nobody a right to delete teams', () => {
  beforeEach(async () => { h.db = bare; await people(bare) })
  afterEach(() => { h.db = db })
  it.each([['the owner', MOD], ['a member', MEMBER], ['somebody who left', FORMER], ['the owner of another team', OUTSIDER]])('%s deletes no team, with a retro or without one', async (_who, user) => {
    await history(bare, 'summary', true)
    const before = await rowsOf(bare)
    for (const team of [TEAM, EMPTY]) expect(await once(bare, user, DELETE(team))).toEqual({ rows: [], count: 0 })
    expect(await rowsOf(bare)).toEqual(before)
  })
  it('an administrator deletes a team without a retro, and none with one', async () => {
    await history(bare, 'discuss', false)
    expect((await once(bare, undefined, DELETE())).error).toEqual(STAYS)
    expect(await once(bare, undefined, DELETE(EMPTY))).toMatchObject({ count: 1 })
    expect(await retros(bare)).toContain(RETRO)
  })
  it('a retro is being created: a deletion by an administrator waits and is refused', async () => {
    const creator = await Session.start(bare, MEMBER)
    await creator.run(CREATE(730))
    const deletion = await request(bare, undefined, DELETE())
    await deletion.s.waits(bare)
    await creator.commit()
    expect((await deletion.done).error).toEqual(STAYS)
    expect(await retros(bare)).toContain(id(730))
  })
  it('createTeam says that it failed, and its half-made team stays, as before 081', async () => {
    const form = new FormData()
    form.set('name', 'Half')
    h.noMembers = true
    try { expect(await createTeam(form)).toEqual({ error: 'no answer' }) } finally { h.noMembers = false }
    expect((await bare.rows('teams')).map((t) => t.name).sort()).toEqual(['E', 'Half', 'O', 'T'])
  })
})

describe('accounts and ownership', () => {
  beforeEach(() => people(db))
  const account = (user: string) => [`DELETE FROM public.users WHERE id = '${user}'`, `DELETE FROM auth.users WHERE id = '${user}'`]

  it.each([['with a retro', true], ['without one', false]])('the account of an owner cannot be deleted while a team %s is theirs', async (_what, has) => {
    if (has) await history(db, 'summary', false)
    else await db.sql(DELETE(TEAM))
    const before = await rowsOf(db)
    for (const sql of account(MOD)) expect((await once(db, undefined, sql)).error?.code).toBe('23503')
    expect(await rowsOf(db)).toEqual(before)
  })
  it('the account of somebody who took part cannot be deleted either, as before', async () => {
    await history(db, 'summary', false)
    const before = await rowsOf(db)
    for (const sql of account(MEMBER)) expect((await once(db, undefined, sql)).error?.code).toBe('23503')
    expect(await rowsOf(db)).toEqual(before)
  })
  it('should deleting an account ever take the teams of the owner along, a team with a retro still stops it', async () => {
    await history(db, 'summary', false)
    await db.sql(`UPDATE teams SET owner_id = '${FORMER}' WHERE id = '${TEAM}'; DELETE FROM retro_participants WHERE user_id = '${FORMER}'`)
    const s = await Session.start(db)
    await s.run('ALTER TABLE teams DROP CONSTRAINT teams_owner_id_fkey, ADD CONSTRAINT teams_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES public.users(id) ON DELETE CASCADE')
    expect((await s.run(account(FORMER)[0])).error).toEqual(STAYS)
  })
  it('an owner cannot hand over a team through the API; after an administrator did, the rules follow the new owner', async () => {
    await history(db, 'summary', true)
    for (const team of [TEAM, EMPTY]) expect((await once(db, MOD, `UPDATE teams SET owner_id = '${MEMBER}' WHERE id = '${team}'`)).error?.code).toBe('42501')
    await db.sql(`UPDATE teams SET owner_id = '${MEMBER}' WHERE id IN ('${TEAM}', '${EMPTY}')`)
    expect(await once(db, MOD, DELETE(EMPTY))).toEqual({ rows: [], count: 0 })
    expect((await once(db, MEMBER, DELETE(TEAM))).error).toEqual(STAYS)
    expect(await once(db, MEMBER, DELETE(EMPTY))).toMatchObject({ count: 1 })
    expect(await retros(db)).toContain(RETRO)
  })
})

describe('at the same moment, on independent connections', () => {
  beforeEach(() => people(db))
  it('a retro is being created: the deletion waits and is refused, the retro is there', async () => {
    const creator = await Session.start(db, MEMBER)
    expect(await creator.run(CREATE(730))).toMatchObject({ count: 1 })
    const deletion = await request(db, MOD, DELETE())
    await deletion.s.waits(db)
    await creator.commit()
    expect((await deletion.done).error).toEqual(STAYS)
    expect(await retros(db)).toContain(id(730))
    expect(await teams(db)).toContain(TEAM)
  })
  it('creating it fails after all: the deletion waits and goes on', async () => {
    const creator = await Session.start(db, MEMBER)
    await creator.run(CREATE(730))
    const deletion = await request(db, MOD, DELETE())
    await deletion.s.waits(db)
    await creator.run('ROLLBACK')
    expect(await deletion.done).toMatchObject({ count: 1 })
    expect(await teams(db)).not.toContain(TEAM)
  })
  it('the team is being deleted: creating a retro waits and is refused, nothing is half there', async () => {
    const owner = await Session.start(db, MOD)
    expect(await owner.run(DELETE())).toMatchObject({ count: 1 })
    const creation = await request(db, MEMBER, CREATE(730))
    await creation.s.waits(db)
    await owner.commit()
    expect((await creation.done).error).toEqual(NO_TEAM)
    expect(await teams(db)).not.toContain(TEAM)
    expect(await retros(db)).not.toContain(id(730))
  })
  it('deleting it fails after all: the retro is created', async () => {
    const owner = await Session.start(db, MOD)
    await owner.run(DELETE())
    const creation = await request(db, MEMBER, CREATE(730))
    await creation.s.waits(db)
    await owner.run('ROLLBACK')
    expect(await creation.done).toMatchObject({ count: 1 })
    expect(await teams(db)).toContain(TEAM)
  })
  it.each(['REPEATABLE READ', 'SERIALIZABLE'])('%s: a deletion that began before the retro was saved is refused too', async (level) => {
    const owner = await Session.start(db, MOD, level)
    expect((await owner.run('SELECT id FROM retros')).rows).toEqual([]) // it goes on seeing this
    expect(await once(db, MEMBER, CREATE(730))).toMatchObject({ count: 1 })
    expect((await owner.run(DELETE())).error?.code).toMatch(/^(23503|40001)$/)
    await owner.commit()
    expect(await retros(db)).toContain(id(730))
    expect(await teams(db)).toContain(TEAM)
  })
  it('sixty times without any order: a retro that was saved is never lost', async () => {
    const seen = { stayed: 0, deleted: 0 }
    for (let round = 0; round < 60; round++) {
      const team = id(10_000 + round)
      await db.sql(`INSERT INTO teams (id, name, owner_id) VALUES ('${team}', 'R', '${MOD}'); INSERT INTO team_members (team_id, user_id) VALUES ('${team}', '${MOD}'), ('${team}', '${MEMBER}')`)
      const later = <T>(ms: number, fn: () => Promise<T>) => new Promise<void>((r) => setTimeout(r, ms)).then(fn)
      const [gone, ...made] = await Promise.all([
        later(round % 6, () => once(db, MOD, DELETE(team))),
        ...[1, 2, 3].map((n) => later((round * n) % 7, () => once(db, MEMBER, CREATE(20_000 + round * 10 + n, team)))),
      ])
      const saved = [1, 2, 3].filter((n) => !made[n - 1].error).map((n) => id(20_000 + round * 10 + n))
      const there = (await db.rows('retros')).filter((r) => r.team_id === team).map((r) => r.id).sort()
      expect(there).toEqual(saved)
      expect((await teams(db)).includes(team)).toBe(gone.count === 0)
      for (const m of made) if (m.error) expect(m.error.code).toMatch(/^(23503|42501)$/) // no team any more
      if (gone.count) { expect(saved).toEqual([]); seen.deleted++ } else { expect(gone.error).toEqual(STAYS); expect(saved.length).toBeGreaterThan(0); seen.stayed++ }
    }
    expect(seen.stayed + seen.deleted).toBe(60)
    expect(Math.min(seen.stayed, seen.deleted)).toBeGreaterThan(0) // both ends were met
  })
})

type Tx = { query: (text: string) => Promise<{ rows: Record<string, unknown>[] }> }
const catalog = async (c: Tx) => (await c.query(`
  SELECT 'function ' || p.oid::regprocedure AS what, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
  UNION ALL SELECT 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'policy ' || tablename || '.' || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies WHERE schemaname = 'public'
  UNION ALL SELECT 'constraint ' || conrelid::regclass || '.' || conname, pg_get_constraintdef(oid) || convalidated FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0
  UNION ALL SELECT 'index ' || indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
  UNION ALL SELECT 'table ' || oid::regclass, relrowsecurity || coalesce(relacl::text, '') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
  UNION ALL SELECT 'column ' || attrelid::regclass || '.' || attname, format_type(atttypid, atttypmod) || attnotnull || coalesce(attacl::text, '') FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' AND attnum > 0 AND NOT attisdropped
  ORDER BY 1`)).rows as { what: string; is: string }[]
const differ = (a: { what: string; is: string }[], b: typeof a) => [...new Set([...a, ...b].map((x) => x.what))].filter((w) => a.find((x) => x.what === w)?.is !== b.find((x) => x.what === w)?.is).sort()
const KEY = 'constraint retros.retros_team_id_fkey'
/** Without the answer about open transactions: other test files may just have ended. */
const verdict = async (c: Tx) => (await c.query(PREFLIGHT)).rows

describe('applying, repeating and undoing it', () => {
  let before: PgReviewDb
  beforeAll(async () => { before = await createReviewDb('review_080') })
  afterAll(() => before.pool.end())
  beforeEach(async () => { await people(before); await history(before, 'discuss', false); await belongings(before, TEAM) })
  async function inTransaction(fn: (c: Tx) => Promise<void>, on = before) {
    const c = await on.pool.connect()
    try { await c.query('BEGIN'); await fn(c as unknown as Tx) } finally { await c.query('ROLLBACK'); c.release() }
  }
  const as = async (c: Tx, user: string, sql: string) => {
    await c.query(`SAVEPOINT u; SELECT set_config('request.jwt.claims', '{"sub":"${user}"}', true); SET LOCAL ROLE authenticated`)
    try { return ((await c.query(sql)) as unknown as { rowCount: number }).rowCount } catch (e) { await c.query('ROLLBACK TO u'); return (e as { code: string }).code } finally { await c.query(`RESET ROLE; SELECT set_config('request.jwt.claims', '', true)`) }
  }
  const content = (c: Tx) => everything(async (t) => (await c.query(t)).rows)

  it.each([['with the rule for owners', RULE], ['without it, as the migrations alone', 'SELECT 1']])('%s: changes the foreign key alone, no permission and no row; undoing it restores everything exactly', (_what, prepare) => inTransaction(async (c) => {
    await c.query(prepare)
    const [rows, was] = [await content(c), await catalog(c)]
    await c.query(inside(M081))
    const applied = await catalog(c)
    expect(differ(was, applied)).toEqual([KEY])
    expect(applied.find((x) => x.what === KEY)!.is).toBe('FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE RESTRICTtrue')
    await c.query(inside(M081))
    expect(await catalog(c)).toEqual(applied)
    await c.query(inside(UNDO))
    expect(await catalog(c)).toEqual(was)
    await c.query(inside(UNDO))
    expect(await catalog(c)).toEqual(was)
    await c.query(inside(M081).replace(/\r?\n/g, '\r\n'))
    expect(await catalog(c)).toEqual(applied)
    expect(await content(c)).toEqual(rows)
  }))
  it.each([['with the rule', RULE, 1], ['without it', 'SELECT 1', 0]])('what an owner can do, %s: before it, after it, after undoing it', (_what, prepare, may) => inTransaction(async (c) => {
    await c.query(prepare)
    const attempt = async (team: string) => { await c.query('SAVEPOINT a'); const r = await as(c, MOD, DELETE(team)); const left = Number((await c.query(`SELECT count(*) AS n FROM retros WHERE team_id = '${team}'`)).rows[0].n); await c.query('ROLLBACK TO a'); return [r, left] }
    const old = [[may, 1 - may], [may, 0]] // with the rule: the retro is gone, the defect
    expect([await attempt(TEAM), await attempt(EMPTY)]).toEqual(old)
    await c.query(inside(M081))
    expect([await attempt(TEAM), await attempt(EMPTY)]).toEqual([[may ? '23503' : 0, 1], [may, 0]])
    await c.query(inside(UNDO))
    expect([await attempt(TEAM), await attempt(EMPTY)]).toEqual(old)
  }))
  it('repeating it on a finished database takes no strong lock, so nobody waits', () => inTransaction(async (c) => {
    await c.query(inside(M081))
    const locks = (await c.query(`SELECT c.relname || ' ' || l.mode AS l FROM pg_locks l JOIN pg_class c ON c.oid = l.relation WHERE l.pid = pg_backend_pid() AND c.relnamespace = 'public'::regnamespace AND l.mode <> 'AccessShareLock'`)).rows
    expect(locks).toEqual([])
  }, db))

  describe('something is not as expected: 081 changes nothing, and the preflight names it', () => {
    const KEYS = 'ALTER TABLE retros DROP CONSTRAINT retros_team_id_fkey'
    const add = (rest: string, name = 'retros_team_id_fkey') => `${KEYS}, ADD CONSTRAINT ${name} FOREIGN KEY (team_id) REFERENCES teams(id) ${rest}`
    it.each([
      ['no foreign key', KEYS, /retros\.team_id -> teams \(not there\)/],
      ['it empties the team of its retros', add('ON DELETE SET NULL'), /set null/],
      ['it has another name', add('ON DELETE CASCADE', 'other_name'), /another name/],
      ['it was never validated', add('ON DELETE CASCADE NOT VALID'), /not validated/],
      ['it can be put off', add('ON DELETE CASCADE DEFERRABLE'), /deferrable/],
      ['there are two', 'ALTER TABLE retros ADD CONSTRAINT second FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE', /cascade and cascade/],
      ['anybody can delete a team', RULE.replace('owner_id = auth.uid()', 'true'), /Owners can delete teams/],
      ['the rule is for some people only', RULE.replace('FOR DELETE', 'FOR DELETE TO authenticated'), /Owners can delete teams/],
      ['another rule allows everything', 'CREATE POLICY more ON teams FOR ALL USING (true)', /teams: more/],
      ['retros can be deleted', 'CREATE POLICY more ON retros FOR DELETE USING (created_by = auth.uid())', /retros: more/],
      ['a trigger deletes along', `CREATE FUNCTION more() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN DELETE FROM retros WHERE team_id = OLD.id; RETURN OLD; END'; CREATE TRIGGER more BEFORE DELETE ON teams FOR EACH ROW EXECUTE FUNCTION more()`, /teams: more/],
      ['the guard of 062 is gone', 'DROP TRIGGER guard_action_review ON retros', /guard_action_review \(not there\)/],
      ['the guard of 062 is off', 'ALTER TABLE retros DISABLE TRIGGER guard_action_review', /guard_action_review/],
      ['the guard of 062 lets retros move', `CREATE OR REPLACE FUNCTION guard_action_review() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS 'BEGIN RETURN NEW; END'`, /guard_action_review/],
      ['row level security is off', 'ALTER TABLE teams DISABLE ROW LEVEL SECURITY', /row level security on teams/],
    ])('%s', (_what, change, named) => inTransaction(async (c) => {
      await c.query(change)
      const was = await catalog(c)
      const found = await verdict(c)
      expect(found[0].status).toBe('STOP')
      expect(JSON.stringify(found.slice(1, 3))).toMatch(named)
      await c.query('SAVEPOINT s')
      await expect(c.query(inside(M081))).rejects.toThrow(/^Nothing was changed: /)
      await c.query('ROLLBACK TO s')
      expect(await catalog(c)).toEqual(was)
    }))
    it.each([
      ['deleting an account takes teams along', 'ALTER TABLE teams DROP CONSTRAINT teams_owner_id_fkey, ADD CONSTRAINT teams_owner_id_fkey FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE', /teams\.owner_id -> users \(cascade\)/],
      ['deleting an account takes retros along', 'ALTER TABLE retros DROP CONSTRAINT retros_created_by_fkey, ADD CONSTRAINT retros_created_by_fkey FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE CASCADE', /retros\.created_by -> users \(cascade\)/],
      ['a table nobody knows belongs to teams', 'CREATE TABLE more (team_id uuid REFERENCES teams(id) ON DELETE CASCADE)', /more\.team_id -> teams/],
    ])('the preflight alone: %s', (_what, change, named) => inTransaction(async (c) => {
      await c.query(change)
      const found = await verdict(c)
      expect(found[0].status).toBe('STOP')
      expect(JSON.stringify(found.slice(1, 3))).toMatch(named)
    }))
    it('undoing it stops as well when the foreign key is another one', () => inTransaction(async (c) => {
      await c.query(add('ON DELETE SET NULL'))
      await expect(c.query(inside(UNDO))).rejects.toThrow(/^Nothing was changed: /)
    }))
  })

  it('the preflight: GO, IN PLACE, GO after undoing it, the same numbers each time, no personal data', () => inTransaction(async (c) => {
    const [seen, numbers] = [[] as unknown[], [] as string[]]
    const steps: [string, string, string][] = [['SELECT 1', 'GO', 'not there'], [RULE, 'GO', 'there'], [inside(M081), 'IN PLACE', 'there'], ['DROP POLICY "Owners can delete teams" ON teams', 'IN PLACE', 'not there'], [inside(UNDO), 'GO', 'not there'], [inside(M081), 'IN PLACE', 'not there']]
    for (const [step, , rule] of steps) {
      await c.query(step)
      const rows = await verdict(c)
      seen.push(rows[0].status)
      expect(rows[0].details).toMatch(new RegExp(`Owners can delete teams: ${rule}; 076 to 080: there$`))
      numbers.push(JSON.stringify(rows.filter((r) => String(r.check_id).startsWith('N'))))
      expect(JSON.stringify(rows)).not.toMatch(/example\.test|0000-4000|Sprint|said/)
    }
    expect(seen).toEqual(steps.map((s) => s[1]))
    expect(new Set(numbers).size).toBe(1)
    expect(JSON.parse(numbers[0]).map((r: { details: string }) => r.details)).toEqual(['3', '1', '5', '2', '0', '1', '0', '3', '2', '2', '1', '2'])
  }))
  it('076 to 080 may be missing, all of them, but not a part', async () => {
    const older = await createReviewDb('review_075')
    try {
      await inTransaction(async (c) => {
        for (const [step, status] of [['SELECT 1', 'GO'], [inside(M081), 'IN PLACE'], [inside(UNDO), 'GO']]) {
          await c.query(step)
          expect((await verdict(c))[0]).toMatchObject({ status, details: expect.stringMatching(/076 to 080: not there$/) })
        }
      }, older)
    } finally { await older.pool.end() }
    await inTransaction(async (c) => {
      await c.query('DROP TRIGGER close_polls_with_retro ON retros')
      const found = await verdict(c)
      expect(found[0].status).toBe('STOP')
      expect(found[1]).toMatchObject({ status: 'unexpected', details: 'of 076 to 080 only a part: without trigger retros: close_polls_with_retro' })
    })
  })
  it('works on a database that differs from the migrations, as one with changes made by hand', () => inTransaction(async (c) => {
    await c.query(`${RULE}; DROP POLICY "Participants can update action items" ON action_items; ALTER TABLE retros ADD COLUMN timer_config jsonb;
      CREATE POLICY "Users can insert own profile" ON users FOR INSERT WITH CHECK (auth.uid() = id);
      CREATE TABLE card_reactions (id uuid PRIMARY KEY, card_id uuid NOT NULL REFERENCES retro_cards(id) ON DELETE CASCADE, participant_id uuid NOT NULL REFERENCES retro_participants(id) ON DELETE CASCADE)`)
    expect((await verdict(c))[0].status).toBe('GO')
    const rows = await content(c)
    await c.query(inside(M081))
    expect((await verdict(c))[0].status).toBe('IN PLACE')
    expect(await content(c)).toEqual(rows)
    expect(await as(c, MOD, DELETE())).toBe('23503')
  }))
  it('the preflight says WAIT while somebody is saving for long, and STOP for a role that cannot apply it', async () => {
    const busy = await Session.start(before)
    await busy.run('SELECT 1')
    await new Promise((r) => setTimeout(r, 3200))
    await inTransaction(async (c) => {
      expect((await verdict(c))[0].status).toBe('WAIT')
      await c.query('SET LOCAL ROLE authenticated')
      const rows = await verdict(c)
      expect([rows[0].status, rows[4].check_id, rows[4].status]).toEqual(['STOP', 'Q-04', 'unexpected'])
    })
  })
})

/** With real commits, on a database of its own: what other connections see while 081 runs. */
describe('applying it while people work', () => {
  let live: PgReviewDb
  const state = async () => (await live.sql(`SELECT (SELECT confdeltype::text FROM pg_constraint WHERE conname = 'retros_team_id_fkey') AS key, (SELECT count(*)::int FROM pg_policy WHERE polname = 'Owners can delete teams') AS rule`))[0]
  beforeEach(async () => {
    await admin.sql('DROP DATABASE IF EXISTS review_team_deletion')
    await admin.sql('CREATE DATABASE review_team_deletion TEMPLATE review_080')
    live = await createReviewDb('review_team_deletion')
    await live.sql(RULE)
    await people(live)
  })
  afterEach(async () => { for (const s of open) await s.end(); open = []; await live.pool.end(); await admin.sql('DROP DATABASE IF EXISTS review_team_deletion') })

  it('there is no moment without protection: a deletion that comes meanwhile waits and is refused', async () => {
    await history(live, 'summary', false)
    const before = await rowsOf(live)
    const release = await Session.start(live)
    expect((await release.run(inside(M081))).error).toBeUndefined()
    const [one, two] = [await request(live, MOD, DELETE()), await request(live, undefined, DELETE())]
    await one.s.waits(live)
    await two.s.waits(live)
    await release.commit()
    expect([(await one.done).error, (await two.done).error]).toEqual([STAYS, STAYS])
    expect(await rowsOf(live)).toEqual(before)
  })
  it('undoing it after taking the right away, as its file describes: no owner deletes anything, also meanwhile', async () => {
    await history(live, 'summary', false)
    await live.sql(M081)
    await live.sql('DROP POLICY "Owners can delete teams" ON public.teams')
    const release = await Session.start(live)
    expect((await release.run(inside(UNDO))).error).toBeUndefined()
    const deletion = await request(live, MOD, DELETE())
    await deletion.s.waits(live)
    await release.commit()
    expect(await deletion.done).toEqual({ rows: [], count: 0 })
    expect(await retros(live)).toContain(RETRO)
  })
  it.each([['applying', M081], ['undoing', UNDO]])('%s gives up while a retro is being saved, changes nothing, and the retro is saved', async (what, sql) => {
    if (what === 'undoing') await live.sql(M081)
    const was = await state()
    const creator = await Session.start(live, MEMBER)
    await creator.run(CREATE(730))
    const began = Date.now()
    await expect(live.sql(sql)).rejects.toMatchObject({ code: '55P03' })
    expect(Date.now() - began).toBeLessThan(2_500)
    await live.sql('ROLLBACK').catch(() => {})
    expect(await state()).toEqual(was)
    expect((await creator.commit()).error).toBeUndefined()
    expect(await retros(live)).toContain(id(730))
    await live.sql(sql)
    expect(await state()).toEqual(what === 'applying' ? { key: 'r', rule: 1 } : { key: 'c', rule: 1 })
  })
  it('a request that already holds what 081 needs and wants more is not the one that is cancelled', async () => {
    const creator = await Session.start(live, MEMBER)
    await creator.run('LOCK TABLE retros IN ROW EXCLUSIVE MODE') // as at the start of saving a retro
    const applying = live.sql(M081).then(() => 'applied', (e) => e.code as string)
    await new Promise((r) => setTimeout(r, 200)) // 081 has teams and waits for retros
    const saved = await creator.run(CREATE(731)) // needs teams
    expect(await applying).toBe('55P03')
    expect(saved.error).toBeUndefined()
    expect((await creator.commit()).error).toBeUndefined()
    expect(await retros(live)).toContain(id(731))
  })
  it.each([['with the rule', 1], ['without it', 0]])('applied, undone and applied again with real commits, %s', async (_what, rule) => {
    if (!rule) await live.sql('DROP POLICY "Owners can delete teams" ON public.teams')
    const refused = rule ? { rows: [], count: 0, error: STAYS } : { rows: [], count: 0 }
    await history(live, 'summary', true)
    const before = await rowsOf(live)
    await live.sql(M081)
    expect(await state()).toEqual({ key: 'r', rule })
    expect(await once(live, MOD, DELETE())).toEqual(refused)
    await live.sql(UNDO)
    expect(await state()).toEqual({ key: 'c', rule })
    await live.sql(M081)
    expect(await state()).toEqual({ key: 'r', rule })
    expect(await once(live, MOD, DELETE())).toEqual(refused)
    expect(await rowsOf(live)).toEqual(before)
    expect(await once(live, MOD, DELETE(EMPTY))).toMatchObject({ count: rule })
  })
})
