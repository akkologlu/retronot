/** Migrations 086 to 088 on data that is there already: applying, repeating, undoing in any order, applying again. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, CUR, MEMBER, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}.sql`, 'utf8').replace(/^(BEGIN|COMMIT);\r?$/gm, '')
const NAMES = { 86: 'card_moments', 87: 'votes_stay_secret', 88: 'volunteers' } as const
const UNDO = { 86: 'card_moments', 87: 'secret_votes', 88: 'volunteers' } as const
type N = keyof typeof NAMES
const ALL = [86, 87, 88] as N[]
const up = (n: N) => read(`migrations/0${n}_${NAMES[n]}`)
const down = (n: N) => read(`operations/rollback_0${n}_${UNDO[n]}`)
const PREFLIGHT = read('checks/975_card_moments_preflight')
const CARD = '00000000-0000-4000-8000-000000000601'

let old: PgReviewDb, before: PgReviewDb, after: PgReviewDb
beforeAll(async () => { [old, before, after] = await Promise.all(['review_073', 'review_083', 'review_062'].map((n) => createReviewDb(n)))
  ;(after.pool as unknown as { on: (e: 'connect', f: (c: { query: (q: string) => unknown }) => void) => void }).on('connect', (c) => { void c.query(`SET request.headers = '{}'`) })
})
afterAll(() => Promise.all([old, before, after].map((d) => d.pool.end())))
type Session = { query: (q: string) => Promise<{ rows: Record<string, unknown>[] }> }
async function inTransaction(db: PgReviewDb, fn: (c: Session) => Promise<void>) {
  const c = await db.pool.connect()
  try { await c.query('BEGIN'); await fn(c) } finally { await c.query('ROLLBACK'); c.release() }
}
const SCHEMA = `SELECT coalesce(string_agg(x, E'\\n' ORDER BY x), '') AS s FROM (
  SELECT 'col ' || c.oid::regclass || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull || ' ' || coalesce((SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(a.attacl) x), '') AS x FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  UNION ALL SELECT 'rel ' || oid::regclass || ' ' || relkind::text || ' ' || relrowsecurity || ' ' || coalesce((SELECT string_agg(x::text, ',' ORDER BY x::text) FROM unnest(relacl) x), '') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'S', 'i')
  UNION ALL SELECT 'fn ' || pg_get_functiondef(oid) || coalesce(proacl::text, '') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
  UNION ALL SELECT 'trg ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'con ' || conrelid::regclass || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'pol ' || polrelid::regclass || polname || coalesce(pg_get_expr(polqual, polrelid), '') FROM pg_policy) t`
/** Except playful_offers(), which stays: it names only what is there. Compared by what it says. */
const schema = async (c: Session) => ((await c.query(SCHEMA)).rows[0].s as string).split(/\n(?=(?:col|rel|fn|trg|con|pol) )/).filter((x) => !x.includes('FUNCTION public.playful_offers()')).map((x) => x.replace(/\s+/g, ' '))
const offers = async (c: Session) => (await c.query('SELECT playful_offers() AS o')).rows[0].o
const rows = async (c: Session) => (await c.query(`SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM retros r) AS retros, (SELECT jsonb_agg(to_jsonb(v)) FROM retro_votes v) AS votes,
  (SELECT jsonb_agg(to_jsonb(c) - '{effect,sticker,kind,same_here,same_rev,shown_author}'::text[] ORDER BY c.id) FROM retro_cards c) AS cards, (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM action_items a) AS actions`)).rows
const preflight = async (c: Session) => Object.fromEntries((await c.query(PREFLIGHT)).rows.map((r) => [`${r.check_id} ${/\d{3}(?= is)/.exec(r.what as string)?.[0] ?? ''}`.trim(), `${r.status}${r.check_id === 'H-03' ? `: ${r.details}` : ''}`]))

beforeEach(async () => {
  for (const db of [old, before, after]) {
    await reset(db)
    await db.patch('retros', CUR, { phase: 'group' })
    await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, content: 'there before', column_name: 'x', author_id: MEMBER }])
  }
})

it('changes no row that is there; an old card has no look, no signal and no name', () => inTransaction(before, async (c) => {
  const was = await rows(c)
  for (const n of ALL) await c.query(up(n))
  expect(await rows(c)).toEqual(was)
  expect((await c.query('SELECT DISTINCT effect, sticker, kind, same_here, shown_author FROM retro_cards')).rows).toEqual([{ effect: 'none', sticker: 'none', kind: 'normal', same_here: 0, shown_author: null }])
}))
it('applying twice is the same as once', () => inTransaction(after, async (c) => {
  const was = await schema(c)
  for (const n of ALL) await c.query(up(n))
  expect(await schema(c)).toEqual(was)
}))
it.each([['the last first', [88, 87, 86]], ['the first first', ALL]] as [string, N[]][])('undoing all, %s, leaves the schema of 083 and every row', (_what, order) => inTransaction(before, async (c) => {
  const [was, data, names] = [await schema(c), await rows(c), await offers(c)]
  for (const n of ALL) await c.query(up(n))
  const applied = await schema(c)
  expect(applied).not.toEqual(was)
  for (const n of order) await c.query(down(n))
  expect(await schema(c)).toEqual(was)
  expect([await rows(c), await offers(c)]).toEqual([data, names])
  for (const n of order) await c.query(down(n)) // repeating it changes nothing
  expect(await schema(c)).toEqual(was)
  for (const n of ALL) await c.query(up(n))
  expect(await schema(c)).toEqual(applied)
}))
it.each(ALL)('0%i can be undone and applied again without the others noticing', (n) => inTransaction(after, async (c) => {
  const was = await schema(c)
  await c.query(down(n))
  await c.query(up(n))
  expect(await schema(c)).toEqual(was)
}))
it.each(ALL)('0%i refuses a database without 074 and changes nothing', async (n) => {
  await inTransaction(old, async (c) => { await expect(c.query(up(n))).rejects.toThrow(/Nothing was changed/) })
})
it('087 refuses when another rule gives out votes, 086 when the cards can be read', async () => {
  await inTransaction(before, async (c) => {
    await c.query('CREATE POLICY more ON retro_votes FOR SELECT USING (true)')
    await expect(c.query(up(87))).rejects.toThrow(/Nothing was changed.*more/)
  })
  await inTransaction(before, async (c) => {
    await c.query('GRANT SELECT ON retro_cards TO authenticated')
    await expect(c.query(up(86))).rejects.toThrow(/Nothing was changed/)
  })
})
it('080 run again hides the new parts until 086 follows, and breaks nothing', () => inTransaction(after, async (c) => {
  await c.query(read('migrations/080_playful_state'))
  await c.query(read('migrations/083_looking_back_leaves_no_trace'))
  expect(await offers(c)).toEqual(['mood', 'polls', 'reactions', 'themes'])
  await c.query(up(86))
  expect(await offers(c)).toContain('blind_votes')
}))
it('an earlier rule for the votes is noticed by the readiness check, not silently kept', () => inTransaction(after, async (c) => {
  await c.query(`ALTER POLICY "Participants can view votes" ON retro_votes USING (retro_id IN (SELECT my_retro_ids()))`)
  const { rows: r } = await c.query(`${read('checks/995_verify_production_readiness').replace(/;\s*$/, '')}`)
  expect(r.find((x) => x.check_id === 'POL-31' || x.id === 'POL-31')).toMatchObject({ status: 'FAIL' })
}))
it('the application before this works with it: adding, editing, designing and voting', async () => {
  await after.patch('retros', CUR, { phase: 'write' })
  const id = '00000000-0000-4000-8000-000000000602'
  expect((await api(after, MEMBER).from('retro_cards').insert({ id, retro_id: CUR, content: 'a', column_name: 'x', author_id: MEMBER, author_revealed: false, theme: 'classic' }).select('id')).error).toBeNull()
  expect((await api(after, MEMBER).from('retro_cards').update({ content: 'b' }).eq('id', id).select('id')).error).toBeNull()
  expect((await api(after, MEMBER).rpc('set_card_theme', { p_card_id: id, p_theme: 'on_fire' })).error).toBeNull()
  expect((await api(after, MEMBER).rpc('board_cards_themed', { p_retro_id: CUR })).data).toEqual(expect.arrayContaining([expect.objectContaining({ id, content: 'b', theme: 'on_fire' })]))
})

describe('the preflight', () => {
  const state = (what: string) => Object.fromEntries(ALL.map((n) => [`H-03 0${n}`, `ok: ${what}`]))
  it('says go before and "applied" after', async () => {
    await inTransaction(before, async (c) => expect(await preflight(c)).toMatchObject({ 'H-01': 'ok', 'H-02': 'ok', ...state('not applied'), 'H-04': 'ok', 'H-05': 'ok' }))
    await inTransaction(after, async (c) => expect(await preflight(c)).toMatchObject({ 'H-01': 'ok', 'H-02': 'ok', ...state('applied'), 'H-04': 'ok' }))
  })
  it('stops without 074 and with another rule; points at a retro that votes', async () => {
    await inTransaction(old, async (c) => expect(await preflight(c)).toMatchObject({ 'H-01': 'STOP' }))
    await inTransaction(before, async (c) => {
      await c.query(`CREATE POLICY more ON retro_votes FOR SELECT USING (true); UPDATE retros SET phase = 'vote' WHERE id = '${CUR}'; CREATE TABLE retro_card_same (x int)`)
      const p = await preflight(c)
      expect([p['H-04'], p['H-05']]).toEqual(['STOP', 'LOOK'])
      expect(p['H-03 086']).toMatch(/^LOOK: 1 of 14/)
    })
  })
  it('changes nothing', () => inTransaction(before, async (c) => { await c.query('SET TRANSACTION READ ONLY'); await c.query(PREFLIGHT) }))
})
