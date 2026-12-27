/** Migrations 089 and 090 on data that is there already: applying, repeating, undoing in any order, applying again. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { api, CUR, MEMBER, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}.sql`, 'utf8').replace(/^(BEGIN|COMMIT);\r?$/gm, '')
const NAMES = { 89: 'build_together', 90: 'lobby_stories' } as const
type N = keyof typeof NAMES
const ALL = [89, 90] as N[]
const up = (n: N) => read(`migrations/0${n}_${NAMES[n]}`)
const down = (n: N) => read(`operations/rollback_0${n}_${NAMES[n]}`)
const PREFLIGHT = read('checks/974_lobby_and_build_preflight')
const CARD = '00000000-0000-4000-8000-000000000601'

let old: PgReviewDb, before: PgReviewDb, after: PgReviewDb
beforeAll(async () => { [old, before, after] = await Promise.all(['review_073', 'review_088', 'review_062'].map((n) => createReviewDb(n)))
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
const rows = async (c: Session) => (await c.query(`SELECT (SELECT jsonb_agg(to_jsonb(r) - 'words' ORDER BY r.id) FROM retros r) AS retros, (SELECT jsonb_agg(to_jsonb(v)) FROM retro_votes v) AS votes,
  (SELECT jsonb_agg(to_jsonb(c) - '{effect,sticker,kind,same_here,same_rev,shown_author}'::text[] ORDER BY c.id) FROM retro_cards c) AS cards, (SELECT jsonb_agg(to_jsonb(a) ORDER BY a.id) FROM action_items a) AS actions`)).rows
const preflight = async (c: Session) => Object.fromEntries((await c.query(PREFLIGHT)).rows.map((r) => [`${r.check_id} ${/\d{3}(?= is)/.exec(r.what as string)?.[0] ?? ''}`.trim(), `${r.status}${r.check_id === 'L-03' ? `: ${r.details}` : ''}`]))

beforeEach(async () => {
  for (const db of [old, before, after]) {
    await reset(db)
    await db.patch('retros', CUR, { phase: 'group' })
    await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, content: 'there before', column_name: 'x', author_id: MEMBER }])
  }
})

it('changes no row that is there', () => inTransaction(before, async (c) => {
  const was = await rows(c)
  for (const n of ALL) await c.query(up(n))
  expect(await rows(c)).toEqual(was)
  expect((await c.query('SELECT DISTINCT words FROM retros')).rows).toEqual([{ words: null }])
}))
it('applying twice is the same as once', () => inTransaction(after, async (c) => {
  const was = await schema(c)
  for (const n of ALL) await c.query(up(n))
  expect(await schema(c)).toEqual(was)
}))
it.each([['the last first', [90, 89]], ['the first first', ALL]] as [string, N[]][])('undoing all, %s, leaves the schema of 088 and every row', (_what, order) => inTransaction(before, async (c) => {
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
it('090 refuses without pg_cron and changes nothing', () => inTransaction(before, async (c) => {
  await c.query('DROP FUNCTION cron.schedule(text, text, text)')
  await expect(c.query(up(90))).rejects.toThrow()
}))
it('080, 083 or 086 run again hide the new parts until 090 follows, and break nothing', () => inTransaction(after, async (c) => {
  for (const m of ['080_playful_state', '083_looking_back_leaves_no_trace', '086_card_moments']) await c.query(read(`migrations/${m}`))
  expect(await offers(c)).toEqual(['blind_votes', 'looks', 'mood', 'own_name', 'polls', 'reactions', 'same_here', 'themes', 'volunteer'])
  await c.query(up(90))
  expect(await offers(c)).toEqual(expect.arrayContaining(['build', 'recap', 'words']))
}))
it('without 089 the lobby works alone', () => inTransaction(before, async (c) => {
  await c.query(up(90))
  expect(await offers(c)).toEqual(expect.arrayContaining(['recap', 'words']))
  expect(await offers(c)).not.toContain('build')
  await c.query(`SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true)`)
  expect(Object.keys((await c.query(`SELECT playful_state('${CUR}') AS s`)).rows[0].s as object)).toEqual(expect.arrayContaining(['words', 'recap', 'offers']))
}))
it('the application before this works with it: starting a retro and adding a card', async () => {
  await after.patch('retros', CUR, { phase: 'write' })
  expect((await api(after, MEMBER).from('retro_cards').insert({ id: '00000000-0000-4000-8000-000000000602', retro_id: CUR, content: 'a', column_name: 'x', author_id: MEMBER, author_revealed: false }).select('id')).error).toBeNull()
  expect((await api(after, MEMBER).rpc('playful_state', { p_retro_id: CUR, p_parts: ['mood', 'polls', 'reactions'] })).data).not.toHaveProperty('words')
})

describe('the preflight', () => {
  const state = (what: string) => Object.fromEntries(ALL.map((n) => [`L-03 0${n}`, `ok: ${what}`]))
  it('says go before and "applied" after', async () => {
    await inTransaction(before, async (c) => expect(await preflight(c)).toMatchObject({ 'L-01': 'ok', 'L-02': 'ok', ...state('not applied') }))
    await inTransaction(after, async (c) => expect(await preflight(c)).toMatchObject({ 'L-01': 'ok', 'L-02': 'ok', ...state('applied') }))
  })
  it('stops without 074 and without pg_cron, and points at a half of it', async () => {
    await inTransaction(old, async (c) => expect(await preflight(c)).toMatchObject({ 'L-01': 'STOP' }))
    await inTransaction(before, async (c) => {
      await c.query('DROP FUNCTION cron.schedule(text, text, text); CREATE TABLE retro_words (x int)')
      const p = await preflight(c)
      expect(p['L-02']).toBe('STOP')
      expect(p['L-03 090']).toMatch(/^LOOK: 1 of 11/)
    })
  })
  it('changes nothing', () => inTransaction(before, async (c) => { await c.query('SET TRANSACTION READ ONLY'); await c.query(PREFLIGHT) }))
})
