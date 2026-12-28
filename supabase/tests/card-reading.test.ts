/**
 * Migration 070: which cards and columns the table gives to whom, in every phase;
 * that the author cannot be found out another way; that the application works
 * through all phases, and the one before it does not; and that applying, undoing
 * and repeating it changes no data. On the history production has.
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as cardActions from '@/app/actions/card'
import * as retroActions from '@/app/actions/retro'
import { CARD_COLUMNS } from '@/lib/board-cards'
import { cardTexts } from '@/lib/card-texts'
import { PHASE_ORDER, type Phase } from '@/lib/phases'
import { api, CUR, MEMBER, MOD, NEXT, OUTSIDER, PREV, reset, settings, TEAM, voteActions } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ cardRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const file = (name: string) => fs.readFileSync(`supabase/${name}`, 'utf8')
const M070 = file('migrations/070_cards_stay_private.sql')
const UNDO = file('operations/rollback_070_card_privacy.sql')
const ACTIVITY = file('checks/990_activity.sql')
const PREFLIGHT = file('checks/991_card_privacy_preflight.sql')
const inside = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, '')
const OLD = process.env.OLD_APP_DIR

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [MINE, THEIRS, NEW, NOBODYS, REVEALED, ELSEWHERE] = [id(70), id(71), id(72), id(73), id(74), id(75)]
/** In the team, but never opened this retro. */
const TEAMMATE = id(4)
const SECRET = 'a thought nobody else should read yet'
const OPEN = ['group', 'vote', 'discuss', 'summary']
const CLOSED = PHASE_ORDER.filter((p) => !OPEN.includes(p))

type Session = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }
const withHeaders = (d: PgReviewDb) => {
  (d.pool as unknown as { on: (e: 'connect', f: (c: Session) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
  return d
}
let db: PgReviewDb
beforeAll(async () => { h.db = db = withHeaders(await createReviewDb('review_062')) })
afterAll(() => db.pool.end())
beforeEach(async () => {
  await reset(db)
  await db.seed('users', [{ id: TEAMMATE, email: 'u4@example.test', full_name: 'U4' }])
  await db.seed('team_members', [{ team_id: TEAM, user_id: TEAMMATE }])
  await db.seed('retro_cards', [
    { id: MINE, retro_id: CUR, content: 'my own', column_name: 'x', author_id: MOD },
    { id: THEIRS, retro_id: CUR, content: SECRET, column_name: 'x', author_id: MEMBER },
    { id: REVEALED, retro_id: CUR, content: 'said openly', column_name: 'x', author_id: MEMBER, author_revealed: true },
    { id: NOBODYS, retro_id: CUR, content: 'old', column_name: 'x', author_id: null },
  ])
  await phase('write')
})

const phase = (p: string) => db.patch('retros', CUR, { phase: p })
type Card = { id: string; content: string; author_id: string | null; author_revealed: boolean }
const table = (user: string, columns = CARD_COLUMNS) => api(db, user).from('retro_cards').select(columns).eq('retro_id', CUR)
const board = async (user: string) => ((await api(db, user).rpc('board_cards', { p_retro_id: CUR })).data ?? []) as Card[]
const ids = async (user: string) => ((await table(user)).data as Card[]).map((c) => c.id).sort()
const ALL = [MINE, THEIRS, REVEALED, NOBODYS].sort()

/** `run` as the API does it: with a role and claims, in a transaction that is undone. */
async function request<T>(run: (c: Session) => Promise<T>, user: string, role = 'authenticated') {
  const c = await db.pool.connect()
  try {
    await c.query(`BEGIN; SET LOCAL ROLE ${role}`)
    await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [user ? JSON.stringify({ sub: user }) : ''])
    return await run(c)
  } finally { await c.query('ROLLBACK'); c.release() }
}

describe('which cards the table gives to whom', () => {
  it('knows every phase', () => expect(PHASE_ORDER).toEqual(expect.arrayContaining(['lobby', 'review', 'write', ...OPEN])))
  it.each(CLOSED)('"%s": one\'s own only, whoever moderates; also a revealed card of somebody else keeps its text', async (p) => {
    await phase(p)
    expect(await ids(MOD)).toEqual([MINE])
    expect(await ids(MEMBER)).toEqual([THEIRS, REVEALED].sort())
    for (const user of [TEAMMATE, OUTSIDER, '']) expect(await ids(user)).toEqual([])
    await db.patch('retros', CUR, { moderator_id: MEMBER })
    expect(await ids(MOD)).toEqual([MINE])
    expect(await ids(MEMBER)).toEqual([THEIRS, REVEALED].sort())
  })
  it.each(OPEN)('"%s": the whole team reads all of them, others none', async (p) => {
    await phase(p)
    for (const user of [MOD, MEMBER, TEAMMATE]) expect(await ids(user)).toEqual(ALL)
    for (const user of [OUTSIDER, '']) expect(await ids(user)).toEqual([])
  })
  it('going back to writing closes them again', async () => {
    await phase('group'); expect(await ids(MOD)).toEqual(ALL)
    await phase('write'); expect(await ids(MOD)).toEqual([MINE])
  })
  it('one retro says nothing about another: open here, writing there', async () => {
    await db.patch('retros', NEXT, { phase: 'group' })
    await db.seed('retro_cards', [{ id: ELSEWHERE, retro_id: NEXT, content: 'other retro', column_name: 'x', author_id: MEMBER }])
    expect(await ids(MOD)).toEqual([MINE])
    expect((await api(db, MOD).from('retro_cards').select('id').eq('retro_id', NEXT)).data).toEqual([{ id: ELSEWHERE }])
  })
  it('somebody who left the team reads nothing, not even what they wrote', async () => {
    await db.sql(`DELETE FROM team_members WHERE user_id = '${MEMBER}'`)
    for (const p of ['write', 'group']) { await phase(p); expect([await ids(MEMBER), await board(MEMBER)]).toEqual([[], []]) }
  })
  it('asking for a card, a text or a number of cards gives no more', async () => {
    expect((await api(db, MOD).from('retro_cards').select('id').eq('id', THEIRS)).data).toEqual([])
    await request(async (c) => expect((await c.query('SELECT count(*)::int AS n FROM retro_cards')).rows).toEqual([{ n: 1 }]), MOD)
  })
  it('the list of actions gets the text of a card only when that can be read, and only for the team', async () => {
    const text = async (user: string) => [...(await cardTexts(api(db, user) as never, [{ retro_id: CUR, card_id: THEIRS }, { retro_id: CUR, card_id: null }])).texts]
    expect((await text(MOD)).filter(([, t]) => t)).toEqual([])
    expect(await text(TEAMMATE)).toEqual([])
    await phase('summary')
    for (const user of [MOD, TEAMMATE]) expect(await text(user)).toEqual([[THEIRS, SECRET]])
    expect(await text(OUTSIDER)).toEqual([])
  })
})

const DENIED = { code: '42501', message: expect.stringMatching(/permission denied/) }

/** The change feed delivers the columns its listener may read, of every version of a row. See the staging runs for the messages themselves. */
describe('no text leaves the table, so none of an earlier version of a card does', () => {
  it.each([...CLOSED, ...OPEN])('"%s": the column is refused, for one\'s own cards too, asked for in any way', async (p) => {
    await phase(p)
    for (const user of [MOD, MEMBER, TEAMMATE, '']) for (const columns of ['content', 'id, content']) expect((await table(user, columns)).error).toMatchObject(DENIED)
    for (const sql of [
      `SELECT id FROM retro_cards WHERE content = '${SECRET}'`, 'SELECT id FROM retro_cards ORDER BY content', 'SELECT max(content) FROM retro_cards',
      `UPDATE retro_cards SET group_id = NULL WHERE content LIKE 'a%'`, `UPDATE retro_cards SET content = content || '' WHERE id = '${MINE}'`,
      `UPDATE retro_cards SET group_id = NULL WHERE id = '${MINE}' RETURNING content`, `DELETE FROM retro_cards WHERE id = '${MINE}' RETURNING content`,
    ]) await request(async (c) => { await expect(c.query(sql), sql).rejects.toThrow(/permission denied/) }, MOD)
  })
  it.each(['anon', 'authenticated'])('the rights that decide what the change feed contains: %s', async (role) => {
    const c = await db.pool.connect()
    try {
      expect((await c.query(`SELECT attname FROM pg_attribute WHERE attrelid = 'retro_cards'::regclass AND attnum > 0 AND NOT attisdropped AND has_column_privilege($1, attrelid, attnum, 'SELECT') ORDER BY 1`, [role])).rows.map((x) => x.attname))
        // The last three (086) are a total, its number, and an author who shows themselves; nobody else can set them.
        .toEqual(['author_revealed', 'column_name', 'created_at', 'group_id', 'id', 'retro_id', 'same_here', 'same_rev', 'shown_author'])
    } finally { c.release() }
  })
  it('board_cards() gives what is saved now: what was taken out before grouping is gone', async () => {
    db.user = MEMBER
    expect(await cardActions.updateCardContent(THEIRS, 'nothing special')).toEqual({ success: true })
    await phase('group')
    for (const user of [MOD, MEMBER, TEAMMATE]) {
      const cards = await board(user)
      expect(cards.find((c) => c.id === THEIRS)?.content).toBe('nothing special')
      expect(JSON.stringify(cards)).not.toContain(SECRET)
    }
  })
})

describe('who wrote a card cannot be found out', () => {
  it.each(['write', ...OPEN])('"%s": the columns are refused, asked for in any way', async (p) => {
    await phase(p)
    for (const user of [MOD, MEMBER, TEAMMATE])
      for (const columns of ['*', 'author_id', 'id, participant_id']) expect((await table(user, columns)).error).toMatchObject(DENIED)
    for (const sql of [
      `SELECT id FROM retro_cards WHERE author_id = '${MEMBER}'`, 'SELECT id FROM retro_cards ORDER BY author_id', 'SELECT count(author_id) FROM retro_cards',
      'SELECT id FROM retro_cards WHERE participant_id IS NOT NULL', 'SELECT to_jsonb(c) FROM retro_cards c',
      `UPDATE retro_cards SET group_id = NULL WHERE author_id = '${MEMBER}'`, `DELETE FROM retro_cards WHERE author_id = '${MEMBER}'`,
      `UPDATE retro_cards SET group_id = NULL WHERE id = '${THEIRS}' RETURNING author_id`,
      `INSERT INTO retro_cards (retro_id, content, column_name, author_id) VALUES ('${CUR}', 'x', 'x', '${MOD}') RETURNING *`,
    ]) await request(async (c) => { await expect(c.query(sql), sql).rejects.toThrow(/permission denied/) }, MOD)
  })
  it.each([['the right person', MEMBER], ['somebody else', MOD], ['nobody', null]])('a guess gets the same answer: %s', async (_who, guess) => {
    await phase('discuss')
    for (const column of ['author_id', 'participant_id']) {
      expect((await api(db, MOD).from('retro_cards').update({ [column]: guess }).eq('id', THEIRS)).error).toMatchObject(DENIED)
      expect((await api(db, MOD).from('retro_cards').update({ [column]: guess, column_name: 'x' }).eq('id', THEIRS)).error).toMatchObject(DENIED)
    }
    await request(async (c) => { await expect(c.query(`INSERT INTO retro_cards (id, retro_id, content, column_name, author_id) VALUES ('${THEIRS}', '${CUR}', 'x', 'x', '${MOD}') ON CONFLICT (id) DO UPDATE SET author_id = excluded.author_id`)).rejects.toThrow(/permission denied/) }, MOD)
  })
  it('board_cards() names the authors of one\'s own and of revealed cards, before and after 070 alike', async () => {
    for (const p of PHASE_ORDER) {
      await phase(p)
      const now = JSON.stringify([await board(MOD), await board(TEAMMATE)])
      expect((await board(MOD)).filter((c) => c.author_id).map((c) => c.id).sort()).toEqual([MINE, REVEALED].sort())
      await inTransaction(async (c) => {
        await c.query(inside(UNDO))
        const as = async (user: string) => {
          await c.query(`SELECT set_config('request.jwt.claims', '${JSON.stringify({ sub: user })}', true)`)
          await c.query('SET LOCAL ROLE authenticated')
          const { rows } = await c.query(`SELECT to_jsonb(b) AS r FROM board_cards('${CUR}') b`)
          await c.query('RESET ROLE')
          return rows.map((x) => x.r)
        }
        expect(JSON.stringify([await as(MOD), await as(TEAMMATE)])).toBe(now)
      })
    }
  })
  it('a visitor who is not signed in gets no rows, no author and no error, as before', () => request(async (c) => {
    expect((await c.query(`SELECT ${CARD_COLUMNS} FROM retro_cards`)).rows).toEqual([])
    await expect(c.query('SELECT author_id FROM retro_cards')).rejects.toThrow(/permission denied/)
  }, '', 'anon'))
})

describe('everything the application does with cards still works', () => {
  const versions = OLD ? ['this version', 'the version from before 059'] : ['this version']
  it.each(versions)('a whole retro: %s', async (version) => {
    const from = async (name: string) => (await import(/* @vite-ignore */ `${OLD}/src/app/actions/${name}.ts`)) as object
    const app = (version === 'this version' ? { ...retroActions, ...voteActions(() => db), ...cardActions }
      : { ...(await from('retro')), ...(await from('vote')), ...(await from('card')) }) as typeof retroActions & ReturnType<typeof voteActions> & typeof cardActions
    const as = (user: string) => { db.user = user; return app }
    const stored = async (card: string) => (await db.rows('retro_cards')).find((c) => c.id === card)
    const now = async () => (await db.rows('retros')).find((r) => r.id === CUR)!.phase as Phase
    const forward = async () => expect(await as(MOD).advancePhase(CUR, await now())).toMatchObject({ success: true })
    await db.sql(`UPDATE action_items SET completed = true WHERE retro_id = '${PREV}'`)
    await db.patch('retros', CUR, { phase: 'write', config: settings })

    if (version !== 'this version') {
      // Why it has to be gone before 070 runs: a card cannot be added, edited, deleted or revealed. Nothing is lost.
      const before = await db.rows('retro_cards')
      expect((await as(MEMBER).createCard(CUR, 'first', 'x')).error).toMatch(/permission denied/)
      expect((await as(MEMBER).updateCardContent(THEIRS, 'x')).error).toMatch(/permission denied/)
      expect((await as(MEMBER).deleteCard(THEIRS)).error).toMatch(/permission denied/)
      expect(await as(MEMBER).revealCardAuthor(THEIRS)).toEqual({ error: 'Card not found' })
      expect(await db.rows('retro_cards')).toEqual(before)
      return
    }

    const added = await as(MEMBER).createCard(CUR, 'first', 'x', NEW)
    expect(added).toMatchObject({ card: { id: NEW, content: 'first', author_id: MEMBER, author_revealed: false } })
    expect(await as(MEMBER).createCard(CUR, 'first', 'x', NEW)).toMatchObject({ card: { id: NEW, author_id: MEMBER } }) // again, after a lost answer
    expect(await as(MOD).createCard(CUR, 'x', 'x', NEW)).toEqual({ error: 'Could not save card' })
    expect(await as(MEMBER).updateCardContent(NEW, 'first, edited')).toEqual({ success: true })
    expect(await as(MOD).updateCardContent(NEW, 'x')).toEqual({ error: 'Card not found' })
    expect(await as(MOD).deleteCard(NEW)).toEqual({ error: 'Card not found' })
    expect(await as(MOD).revealCardAuthor(NEW)).toEqual({ error: 'Card not found' })
    expect(await as(MEMBER).deleteCard(REVEALED)).toEqual({ success: true })

    await forward()
    const { data } = await api(db, MEMBER).from('retro_groups').insert({ retro_id: CUR, name: 'Group' }).select('*')
    const group = (data as { id: string }[])[0].id
    for (const card of [NEW, MINE]) expect((await api(db, MEMBER).from('retro_cards').update({ group_id: group, column_name: 'y' }).eq('id', card)).error).toBeNull()
    expect(await stored(NEW)).toMatchObject({ group_id: group, column_name: 'y', content: 'first, edited' })
    expect(await as(MOD).updateCardContent(NEW, 'x')).toEqual({ error: 'Card not found' })
    await forward()
    expect((await as(MOD).createVote(CUR, NEW)).error).toBeUndefined()
    await forward()
    expect(await as(MOD).setDiscussionCard(CUR, NEW)).toEqual({ success: true })
    expect(await as(MOD).revealCardAuthor(NEW)).toEqual({ error: 'Not your card' })
    expect((await board(MOD)).find((c) => c.id === NEW)?.author_id).toBeNull()
    expect(await as(MEMBER).revealCardAuthor(NEW)).toEqual({ success: true })
    expect(await as(MEMBER).revealCardAuthor(NEW)).toEqual({ success: true }) // a double click
    expect((await board(MOD)).find((c) => c.id === NEW)).toMatchObject({ author_id: MEMBER, author_revealed: true })
    await forward()
    expect(await now()).toBe('summary')
    expect((await as(MOD).updateCardContent(THEIRS, SECRET)).error ?? null).toBeNull() // the same text: nothing changes
    expect(await stored(THEIRS)).toMatchObject({ content: SECRET, author_id: MEMBER, author_revealed: false })
  })
})

async function inTransaction(fn: (c: Session) => Promise<void>) {
  const c = await db.pool.connect()
  try { await c.query('BEGIN'); await fn(c) } finally { await c.query('ROLLBACK'); c.release() }
}

describe('whether somebody is there: the check before a release', () => {
  const ask = async (c: Session) => Object.fromEntries((await c.query(ACTIVITY)).rows.map((x) => [x.check_id, x.n === null ? x.what : Number(x.n)]))
  const quiet = async (c: Session) => {
    await c.query('SET LOCAL session_replication_role = replica')
    for (const [t, columns] of Object.entries({ retros: ['created_at', 'phase_started_at'], retro_cards: ['created_at'], retro_votes: ['created_at'], retro_groups: ['created_at'], action_items: ['created_at', 'resolved_at'], retro_participants: ['joined_at'], retro_presence: ['last_seen_at'] }))
      await c.query(`UPDATE ${t} SET ${columns.map((n) => `${n} = ${n} - interval '30 days'`)}`)
    await c.query(`UPDATE retros SET phase = 'summary' WHERE phase NOT IN ('lobby', 'summary')`)
  }
  it.each<[string, string, string, Record<string, number>]>([
    ['nobody', 'SELECT 1', 'QUIET', { 'A-01': 0, 'A-02': 0, 'A-03': 0, 'A-04': 0, 'A-05': 0 }],
    ['a page of a finished retro is open', `INSERT INTO retro_presence VALUES ('${CUR}', '${MOD}', now() - interval '65 seconds') ON CONFLICT (retro_id, user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`, 'WAIT', { 'A-01': 1, 'A-02': 1, 'A-04': 0 }],
    ['a page closed or gone for longer', `INSERT INTO retro_presence VALUES ('${CUR}', '${MOD}', now() - interval '4 minutes') ON CONFLICT (retro_id, user_id) DO UPDATE SET last_seen_at = excluded.last_seen_at`, 'QUIET', { 'A-01': 0 }],
    ['a card was written', `UPDATE retro_cards SET created_at = now() - interval '10 minutes' WHERE id = '${MINE}'`, 'WAIT', { 'A-01': 0, 'A-03': 1 }],
    ['a retro moved five hours ago', `UPDATE retros SET phase = 'vote', phase_started_at = now() - interval '5 hours' WHERE id = '${CUR}'`, 'ASK', { 'A-01': 0, 'A-04': 1, 'A-05': 0 }],
    ['a retro left in the middle last week', `UPDATE retros SET phase = 'vote', phase_started_at = now() - interval '7 days' WHERE id = '${CUR}'`, 'QUIET', { 'A-04': 0, 'A-05': 1 }],
  ])('%s', (_, change, answer, counts) => inTransaction(async (c) => {
    await quiet(c)
    await c.query(change)
    const found = await ask(c)
    expect(found['A-00']).toMatch(new RegExp(`^${answer}`))
    expect(found).toMatchObject(counts)
  }))
})

describe('applying, repeating and undoing it', () => {
  // 074 builds on 070 and replaces some of its functions: it has to be undone first, and is not here.
  let latest: PgReviewDb
  beforeAll(async () => { latest = db; h.db = db = withHeaders(await createReviewDb('review_073')) })
  afterAll(async () => { const old = db; h.db = db = latest; await old.pool.end() })
  const data = async (c: Session) => (await c.query(`
    SELECT n.t, query_to_xml(format('SELECT * FROM public.%I ORDER BY 1, 2', n.t), true, true, '')::text AS rows
    FROM (VALUES ('retros'), ('retro_votes'), ('retro_cards'), ('retro_groups'), ('retro_participants'), ('retro_presence'),
      ('action_items'), ('teams'), ('team_members'), ('users'), ('invite_links'), ('retro_templates')) AS n(t)`)).rows
  const catalog = async (c: Session) => (await c.query(`
    SELECT 'function ' || p.oid::regprocedure AS what, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger ' || tgrelid::regclass || '.' || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy ' || tablename || '.' || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies
    UNION ALL SELECT 'table ' || c.oid::regclass, r.g || c.relrowsecurity FROM pg_class c
      CROSS JOIN LATERAL (SELECT string_agg(a::text, ',' ORDER BY a::text) AS g FROM unnest(c.relacl) a) r WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
    UNION ALL SELECT 'column ' || attrelid::regclass || '.' || attname, attacl::text FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      WHERE c.relnamespace = 'public'::regnamespace AND attacl IS NOT NULL
    ORDER BY 1`)).rows as { what: string; is: string | null }[]
  const preflight = async (c: Session) => Object.fromEntries((await c.query(PREFLIGHT)).rows.filter((r) => r.status !== 'ok').map((r) => [r.check_id, r.status]))

  // Migrations after 071 stay when 070 is undone. By name, so that anything 070 itself leaves behind still counts.
  const LATER = new Set([
    ...['enabled', 'prompt_dismissed_at', 'user_id'].map((n) => `column notification_settings.${n}`), // 072
    ...['assert_push_sender(text)', 'claim_retro_notification(text,uuid)', 'claim_test_notification(text,text)', 'delete_inactive_push_subscriptions()',
      'drop_push_subscriptions(text,uuid[])', 'is_push_endpoint(text)', 'remove_push_subscription(text,text,text)', 'save_push_subscription(text,text,text)'].map((n) => `function ${n}`),
    'policy notification_settings.Own notification settings', ...['Mute own teams', 'Own team mutes', 'Unmute teams'].map((n) => `policy team_notification_mutes.${n}`),
    ...['notification_settings', 'push_sender', 'push_subscriptions', 'retro_notifications', 'team_notification_mutes'].map((n) => `table ${n}`),
    ...['listen', 'send'].map((n) => `policy messages.Participants can ${n} to their retro`), // 073
  ])
  it('undo restores exactly what 069 left, repeating changes nothing, and no row is touched by any of it', async () => {
    const before = await createReviewDb('review_069')
    const c069 = await before.pool.connect()
    const left = await catalog(c069 as Session)
    c069.release(); await before.pool.end()
    await inTransaction(async (c) => {
      await c.query(inside(file('operations/rollback_071_cards_on_their_way.sql'))) // the later one first
      const [rows, applied] = [await data(c), await catalog(c)]
      expect(JSON.stringify(rows).length).toBeGreaterThan(2000)
      const later = applied.filter((x) => LATER.has(x.what)), undone = [...left, ...later].sort((a, b) => (a.what < b.what ? -1 : 1))
      const now = async () => (await catalog(c)).sort((a, b) => (a.what < b.what ? -1 : 1))
      await c.query(inside(UNDO))
      expect(await now()).toEqual(undone)
      await c.query(inside(UNDO))
      expect(await now()).toEqual(undone)
      await c.query(inside(M070))
      expect(await catalog(c)).toEqual(applied)
      await c.query(inside(M070))
      expect(await catalog(c)).toEqual(applied)
      expect(await data(c)).toEqual(rows)
      const names = (from: typeof left, other: typeof left) => from.filter((x) => other.find((y) => y.what === x.what)?.is !== x.is).map((x) => x.what)
      expect(names(applied, undone)).toEqual([...['author_revealed', 'column_name', 'content', 'created_at', 'group_id', 'id', 'retro_id'].map((n) => `column retro_cards.${n}`),
        'function my_open_retro_ids()', 'policy retro_cards.Participants can view cards', 'policy retro_cards.Team members can view cards', 'table retro_cards'])
    })
  })
  it('the service role keeps its rights on the whole table', () => inTransaction(async (c) => {
    await c.query(inside(UNDO)); await c.query('GRANT ALL ON retro_cards TO service_role'); await c.query(inside(M070))
    expect((await c.query(`SELECT has_table_privilege('service_role', 'retro_cards', 'SELECT') AS r, has_table_privilege('service_role', 'retro_cards', 'UPDATE') AS u`)).rows).toEqual([{ r: true, u: true }])
  }))
  it.each([
    ['069 is missing', file('operations/rollback_069_card_ownership.sql'), /have to be in place first/],
    ['the guard of 069 is switched off', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_card_owner', /have to be in place first/],
    ['row level security is off', 'ALTER TABLE retro_cards DISABLE ROW LEVEL SECURITY', /have to be in place first/],
    ['another rule opens the cards', 'CREATE POLICY more ON retro_cards FOR SELECT USING (true)', /not the expected ones/],
    ['another rule for everything opens them', 'CREATE POLICY more ON retro_cards FOR ALL USING (true)', /not the expected ones/],
    ['a rule for reading is missing', 'DROP POLICY "Team members can view cards" ON retro_cards', /not the expected ones/],
  ])('stops without changing anything when %s', (_what, change, message) => inTransaction(async (c) => {
    await c.query(inside(UNDO)); await c.query(inside(change))
    const before = await catalog(c)
    await c.query('SAVEPOINT s')
    await expect(c.query(inside(M070))).rejects.toThrow(message)
    await c.query('ROLLBACK TO s')
    expect(await catalog(c)).toEqual(before)
  }))
  it.each([['070', M070], ['the undo', UNDO]])('%s gives up after 5 seconds behind an open change, and changes nothing', async (_what, sql) => {
    const [c, other] = [await db.pool.connect(), await db.pool.connect()]
    try {
      const before = await catalog(c)
      await other.query(`BEGIN; LOCK TABLE retro_cards IN ROW EXCLUSIVE MODE`)
      await expect(c.query(sql)).rejects.toThrow(/lock timeout/)
      await c.query('ROLLBACK'); await other.query('ROLLBACK')
      expect(await catalog(c)).toEqual(before)
    } finally { c.release(); other.release() }
  })

  describe('the preflight', () => {
    it('says GO before 070, IN PLACE after it, and GO again after undoing it; and returns no texts', () => inTransaction(async (c) => {
      expect(await preflight(c)).toEqual({ 'Q-00': 'IN PLACE', 'Q-05': 'complete' })
      await c.query(inside(UNDO))
      expect(await preflight(c)).toEqual({ 'Q-00': 'GO', 'Q-05': 'not there' })
      const { rows } = await c.query(PREFLIGHT)
      expect(rows).toHaveLength(15)
      expect(JSON.stringify(rows)).not.toContain(SECRET)
    }))
    it('runs in a read-only transaction', () => inTransaction(async (c) => {
      await c.query('SET TRANSACTION READ ONLY')
      expect((await c.query(PREFLIGHT)).rows).toHaveLength(15)
    }))
    it.each([
      ['a table is missing', 'DROP TABLE team_members CASCADE', { 'Q-00': 'STOP', 'Q-02': 'missing' }],
      ['row level security is off', 'ALTER TABLE retro_cards DISABLE ROW LEVEL SECURITY', { 'Q-00': 'STOP', 'Q-02': 'unexpected' }],
      ['069 is missing', file('operations/rollback_069_card_ownership.sql'), { 'Q-00': 'STOP', 'Q-03': 'missing', 'Q-04': 'missing' }],
      ['a function of 064 has another body', `CREATE OR REPLACE FUNCTION my_retro_ids() RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$ SELECT id FROM public.retros $$`, { 'Q-00': 'STOP', 'Q-03': 'unexpected' }],
      ['the guard of 069 is switched off', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_card_owner', { 'Q-00': 'STOP', 'Q-04': 'switched off' }],
      ['one part of 070 is there', M070.slice(M070.indexOf('CREATE OR REPLACE FUNCTION'), M070.indexOf('-- anon keeps')), { 'Q-00': 'STOP', 'Q-05': 'partial' }],
      ['the columns are closed, the rules are not', M070.slice(M070.indexOf('REVOKE SELECT'), M070.indexOf('COMMIT;')), { 'Q-00': 'STOP', 'Q-05': 'partial' }],
      ['somebody closed other columns', 'REVOKE SELECT ON retro_cards FROM authenticated; GRANT SELECT (id) ON retro_cards TO authenticated', { 'Q-00': 'STOP', 'Q-05': 'unexpected' }],
      ['a rule for reading says something else', 'ALTER POLICY "Team members can view cards" ON retro_cards USING (true)', { 'Q-00': 'STOP', 'Q-05': 'unexpected' }],
      ['there is another rule for cards', 'CREATE POLICY more ON retro_cards FOR SELECT USING (true)', { 'Q-00': 'STOP', 'Q-07': 'unexpected' }],
      ['a view shows the cards', 'CREATE VIEW all_cards AS SELECT id, author_id FROM retro_cards', { 'Q-00': 'LOOK', 'Q-08': 'unexpected' }],
      ['an unknown function reads the cards with other rights', 'CREATE FUNCTION peek() RETURNS SETOF retro_cards LANGUAGE sql SECURITY DEFINER AS $$ SELECT * FROM retro_cards $$', { 'Q-00': 'LOOK', 'Q-08': 'unexpected' }],
      ['the change feed does not deliver cards', 'ALTER PUBLICATION supabase_realtime DROP TABLE retro_cards', { 'Q-00': 'LOOK', 'Q-10': 'unexpected' }],
      ['a role of the API belongs to another role', 'CREATE ROLE readers; GRANT readers TO authenticated', { 'Q-00': 'LOOK', 'Q-11': 'unexpected' }],
    ])('notices when %s', (_what, change, found) => inTransaction(async (c) => {
      await c.query(inside(UNDO)); await c.query(inside(change))
      expect(await preflight(c)).toMatchObject(found)
    }))
  })
})
