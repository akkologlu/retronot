/** Migrations 076 to 080 on data that is there already: applying, repeating, undoing in any order, applying again. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { CUR, MEMBER, MOD, OPEN, reset } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}.sql`, 'utf8').replace(/^(BEGIN|COMMIT);$/gm, '')
const NAMES = { 76: 'mood_check_in', 77: 'card_themes', 78: 'card_reactions', 79: 'quick_polls', 80: 'playful_state' } as const
type N = keyof typeof NAMES
const ALL = [76, 77, 78, 79, 80] as N[]
const up = (n: N) => read(`migrations/0${n}_${NAMES[n]}`)
const down = (n: N) => read(`operations/rollback_0${n}_${NAMES[n]}`)
/** It replaces who may read in 074, 076, 078, 079 and 080, so it has to follow whenever one of them was run again. */
const M083 = read('migrations/083_looking_back_leaves_no_trace')
/** It needs what 077 adds and names more in the function of 080, so it follows whenever one of them was run again. */
const M086 = read('migrations/086_card_moments')
/** As 086: it names more in the function of 080 and adds to that of 083. */
const M090 = read('migrations/090_lobby_stories')
const PREFLIGHT = read('checks/985_engagement_preflight')
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const CARD = id(601)

let before: PgReviewDb, after: PgReviewDb, old: PgReviewDb
beforeAll(async () => { [old, before, after] = await Promise.all(['review_073', 'review_075', 'review_062'].map((n) => createReviewDb(n))) })
afterAll(() => Promise.all([old, before, after].map((d) => d.pool.end())))
type Session = { query: (q: string) => Promise<{ rows: Record<string, unknown>[] }> }
async function inTransaction(db: PgReviewDb, fn: (c: Session) => Promise<void>) {
  const c = await db.pool.connect()
  try { await c.query('BEGIN'); await fn(c) } finally { await c.query('ROLLBACK'); c.release() }
}
/** Every table, column, default, rule, right, function, trigger, index, constraint and job of the application. */
const SCHEMA = `SELECT coalesce(string_agg(x, E'\\n' ORDER BY x), '') AS s FROM (
  SELECT 'col ' || c.oid::regclass || ' ' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) || ' ' || a.attnotnull || ' ' || coalesce(a.attacl::text, '') AS x FROM pg_class c JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r'
  UNION ALL SELECT 'rel ' || oid::regclass || ' ' || relkind::text || ' ' || relrowsecurity || ' ' || coalesce(relacl::text, '') FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'S', 'i')
  UNION ALL SELECT 'fn ' || pg_get_functiondef(oid) || coalesce(proacl::text, '') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f'
  UNION ALL SELECT 'trg ' || pg_get_triggerdef(oid) FROM pg_trigger WHERE NOT tgisinternal
  UNION ALL SELECT 'con ' || conrelid::regclass || pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace = 'public'::regnamespace
  UNION ALL SELECT 'def ' || adrelid::regclass || pg_get_expr(adbin, adrelid) FROM pg_attrdef x WHERE EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = x.adrelid AND c.relnamespace = 'public'::regnamespace)
  UNION ALL SELECT 'job ' || jobname || ' ' || schedule || ' ' || command || ' ' || active FROM cron.job
  UNION ALL SELECT 'pol ' || polrelid::regclass || polname || coalesce(pg_get_expr(polqual, polrelid), '') FROM pg_policy) t`
/** Whether a function was written over several lines is not a difference. */
const schema = async (c: Session) => ((await c.query(SCHEMA)).rows[0].s as string).replace(/\s+/g, ' ')
const rows = async (c: Session) => (await c.query(`SELECT (SELECT jsonb_agg(to_jsonb(r) ORDER BY r.id) FROM retros r) AS retros, (SELECT jsonb_agg(to_jsonb(c) - 'theme' ORDER BY c.id) FROM retro_cards c) AS cards, (SELECT jsonb_agg(to_jsonb(v)) FROM retro_votes v) AS votes`)).rows
const preflight = async (c: Session) => Object.fromEntries((await c.query(PREFLIGHT)).rows.map((r) => [`${r.check_id} ${/\d{3}(?= is)/.exec(r.what as string)?.[0] ?? ''}`.trim(), `${r.status}${r.check_id === 'G-03' ? `: ${r.details}` : ''}`]))

beforeEach(async () => {
  for (const db of [old, before, after]) {
    await reset(db)
    await db.patch('retros', CUR, { phase: 'group' })
    await db.seed('retro_cards', [{ id: CARD, retro_id: CUR, content: 'there before', column_name: 'x', author_id: MEMBER }])
  }
})

it('changes no row that is there, and every old card is plain', () => inTransaction(before, async (c) => {
  const was = await rows(c)
  for (const n of ALL) await c.query(up(n))
  expect(await rows(c)).toEqual(was)
  expect((await c.query('SELECT DISTINCT theme FROM retro_cards')).rows).toEqual([{ theme: 'classic' }])
}))
it('applying twice is the same as once, with 083 after it', () => inTransaction(after, async (c) => {
  const was = await schema(c)
  for (const n of ALL) await c.query(up(n))
  expect(await schema(c)).not.toBe(was)
  await c.query(M083)
  await c.query(M086); await c.query(M090)
  expect(await schema(c)).toBe(was)
}))
it.each([['the last first', [80, 79, 78, 77, 76]], ['the first first', ALL]] as [string, N[]][])('undoing all, %s, leaves the schema of 075 and every other row', (_what, order) => inTransaction(before, async (c) => {
  const [was, data] = [await schema(c), await rows(c)]
  for (const n of ALL) await c.query(up(n))
  const applied = await schema(c)
  expect(applied).not.toBe(was)
  for (const n of order) await c.query(down(n))
  expect(await schema(c)).toBe(was)
  expect(await rows(c)).toEqual(data)
  for (const n of order) await c.query(down(n)) // repeating it changes nothing
  expect(await schema(c)).toBe(was)
  for (const n of ALL) await c.query(up(n))
  expect(await schema(c)).toBe(applied)
}))
it.each(ALL)('0%i can be undone and applied again without the others noticing, also with data', (n) => inTransaction(after, async (c) => {
  const was = await schema(c)
  await c.query(`INSERT INTO retro_participants (retro_id, user_id) VALUES ('${OPEN}', '${MOD}');
    SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true); SELECT set_retro_mood('${OPEN}', 'good');
    SELECT set_card_reaction('${CARD}', 'heart', true); SELECT start_poll('${CUR}', '${id(701)}', 'q', '{a,b}'); SELECT answer_poll('${id(701)}', 1)`)
  await c.query(`UPDATE retro_cards SET theme = 'on_fire'`)
  await c.query(down(n))
  await c.query(up(n))
  await c.query(M083)
  await c.query(M086); await c.query(M090)
  expect(await schema(c)).toBe(was)
  const left = (await c.query(`SELECT (SELECT count(*)::int FROM retro_moods) AS "76", (SELECT count(*)::int FROM retro_cards WHERE theme = 'on_fire') AS "77", (SELECT count(*)::int FROM retro_card_reactions) AS "78", (SELECT count(*)::int FROM retro_polls) AS "79", (SELECT count(*)::int FROM pg_proc WHERE proname = 'no_data_of_its_own') AS "80"`)).rows[0]
  // The data of this one is gone, as its rollback says; that of the others is there.
  expect(left).toEqual({ 76: 1, 77: 1, 78: 1, 79: 1, 80: 0, [n]: 0 })
}))
it.each(ALL)('0%i refuses a database without 074 and changes nothing', async (n) => {
  await inTransaction(old, async (c) => { await expect(c.query(up(n))).rejects.toThrow(/Nothing was changed/) })
})
it('077 refuses when the cards can be read from the table', () => inTransaction(before, async (c) => {
  await c.query('GRANT SELECT ON retro_cards TO authenticated')
  await expect(c.query(up(77))).rejects.toThrow(/Nothing was changed/)
}))

describe('together with 074 and 075', () => {
  const M074 = read('migrations/074_membership_decides'), M075 = read('migrations/075_closed_retros_stay_closed')
  const OURS = `SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true); UPDATE retro_cards SET theme = 'on_fire';`
  it('both can be applied again after ours, and nothing changes', () => inTransaction(after, async (c) => {
    const was = await schema(c)
    await c.query(OURS)
    await c.query(M074)
    await c.query(M075)
    await c.query(M083)
    await c.query(M090)
    expect(await schema(c)).toBe(was)
    expect((await c.query(`SELECT theme FROM board_cards_themed('${CUR}')`)).rows).toEqual([{ theme: 'on_fire' }])
  }))
  it('074 alone brings back its part of what 075 and 083 replaced, ours or not: both have to follow', () => inTransaction(after, async (c) => {
    const was = await schema(c)
    await c.query(M074)
    expect(await schema(c)).not.toBe(was)
    await c.query(M075)
    await c.query(M083)
    await c.query(M090)
    expect(await schema(c)).toBe(was)
  }))
  it.each(ALL)('0%i is undone after they were applied again, and applied again itself', (n) => inTransaction(after, async (c) => {
    const was = await schema(c)
    await c.query(M074); await c.query(M075); await c.query(down(n)); await c.query(M074); await c.query(M075); await c.query(up(n)); await c.query(M083); await c.query(M086); await c.query(M090)
    expect(await schema(c)).toBe(was)
  }))
  it('undoing 075 and 074 below ours leaves ours working or closed, never open', () => inTransaction(after, async (c) => {
    await c.query(read('operations/rollback_075_closed_retros'))
    expect((await c.query(`${OURS} SELECT theme FROM board_cards_themed('${CUR}')`) as unknown as { rows: object[] }[]).at(-1)!.rows).toEqual([{ theme: 'on_fire' }])
  }))
  it('another board_cards() is followed: whoever may not see a text there gets no design here', () => inTransaction(after, async (c) => {
    await c.query(OURS)
    await c.query(`DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('board_cards(uuid)'::regprocedure), '''group'', ''vote''', '''vote'''); END $x$`)
    await c.query(`SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true)`)
    expect((await c.query(`SELECT theme, content FROM board_cards_themed('${CUR}')`)).rows).toEqual([{ theme: null, content: '' }])
  }))
})

describe('the preflight', () => {
  const state = (what: string) => Object.fromEntries(ALL.map((n) => [`G-03 0${n}`, `ok: ${what}`]))
  it('says go before and "applied" after', async () => {
    await inTransaction(before, async (c) => expect(await preflight(c)).toMatchObject({ 'G-01': 'ok', 'G-02': 'ok', ...state('not applied'), 'G-04': 'ok' }))
    await inTransaction(after, async (c) => expect(await preflight(c)).toMatchObject({ 'G-01': 'ok', 'G-02': 'ok', ...state('applied'), 'G-04': 'ok' }))
  })
  it('stops where nothing could delete old answers', () => inTransaction(before, async (c) => {
    expect((await preflight(c))['G-07']).toBe('ok')
    await c.query('DROP FUNCTION cron.schedule(text, text, text)')
    expect((await preflight(c))['G-07']).toBe('STOP')
  }))
  it('stops without 074 and with open cards, and points at a half', async () => {
    await inTransaction(old, async (c) => expect(await preflight(c)).toMatchObject({ 'G-01': 'STOP' }))
    await inTransaction(before, async (c) => {
      await c.query('GRANT SELECT ON retro_cards TO anon; CREATE TABLE retro_moods (x int)')
      const p = await preflight(c)
      expect(p['G-02']).toBe('STOP')
      expect(p['G-03 076']).toMatch(/^LOOK: 1 of 6/)
    })
  })
})
