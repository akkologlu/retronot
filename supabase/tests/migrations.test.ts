/** Back-fill (060), index (061), preflight (994) and readiness check (995) on data from before 059. */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { A, B, C, CUR, FOREIGN, MEMBER, MOD, NEXT, OPEN, PREV, reset, review, X } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const [M059, M060, M061] = ['059_action_item_resolution', '060_backfill_action_item_resolution', '061_one_successor_per_action'].map((f) => read(`migrations/${f}.sql`))
const PREFLIGHT = read('checks/994_action_item_review_preflight.sql')
const READINESS = read('checks/995_verify_production_readiness.sql')
const id = (n: number) => `00000000-0000-4000-8000-${String(1000 + n).padStart(12, '0')}`
const [D, E, F, G, H, I, J, K, L] = Array.from({ length: 9 }, (_, i) => id(i))
const GONE = id(99)

const dbs: Record<string, PgReviewDb> = {}
beforeAll(async () => {
  for (const name of ['review_058', 'review_060', 'review_062', 'review_074', 'review_075', 'review_080', 'review_083', 'review_088', 'baseline_058', 'baseline_062']) dbs[name] = await createReviewDb(name)
})
afterAll(async () => { for (const db of Object.values(dbs)) await db.pool.end() })

type Session = { query: (text: string) => Promise<{ rows: Record<string, unknown>[] }> }
/** Runs in a transaction that is rolled back; by default on 058, before the new columns exist. */
async function inTransaction(fn: (c: Session) => Promise<void>, name = 'review_058') {
  const c = await dbs[name].pool.connect()
  try { await c.query('BEGIN'); await fn(c) } finally { await c.query('ROLLBACK'); c.release() }
}
const findings = async (c: Session) =>
  (await c.query(PREFLIGHT.replace('[1:20]', ''))).rows as { check_id: string; severity: string; rows: string; sample_ids: string[] | null }[]
const preflight = async (c: Session) =>
  Object.fromEntries((await findings(c)).filter((r) => Number(r.rows) > 0).map((r) => [r.check_id, r.sample_ids]))
const actions = async (c: Session) => (await c.query('SELECT to_jsonb(a) AS r FROM action_items a ORDER BY id')).rows.map((x) => x.r as Record<string, unknown>)
const setConfig = (c: Session, retroId: string, config: object) =>
  c.query(`UPDATE retros SET config = '${JSON.stringify(config)}' WHERE id = '${retroId}'`)
const action = (c: Session, item: string, completed = false, retroId: string | null = PREV) =>
  c.query(`INSERT INTO action_items (id, retro_id, content, completed) VALUES ('${item}', ${retroId ? `'${retroId}'` : 'NULL'}, 'h', ${completed})`)
const carry = (c: Session, item: string, retroId: string | null, at = '2026-02-01T00:00:00Z') =>
  c.query(`INSERT INTO action_items (retro_id, content, carried_over_from, created_at) VALUES (${retroId ? `'${retroId}'` : 'NULL'}, 'copy', '${item}', '${at}')`)

const problemsIn = async (c: Session) =>
  (await c.query(READINESS)).rows.filter((r) => r.requirement === 'required' && r.status !== 'PASS').map((r) => `${r.check_id} ${r.status}`).sort()

/** One action per kind of history. */
async function history(c: Session) {
  for (const item of [D, E, F, H, I, K]) await action(c, item)
  await action(c, G, true)
  await action(c, J, true)
  await action(c, L, false, null)
  await carry(c, A, CUR) //                                        A carried, link and review agree
  /* B dropped, C contradictory, E carried without a successor, H undecided, I "done" but open, J "dropped" but completed */
  await carry(c, D, CUR); await carry(c, D, NEXT, '2026-02-03T00:00:00Z') // D carried twice
  await carry(c, F, FOREIGN) //                                    F successor in another team
  await carry(c, G, CUR) //                                        G completed and carried
  await carry(c, K, CUR) //                                        K successor, but no review says so
  await setConfig(c, CUR, review({
    [A]: 'carried', [B]: 'dropped', [C]: 'dropped', [D]: 'carried', [E]: 'carried', [G]: 'carried', [H]: 'pending',
    [I]: 'done', [J]: 'dropped', [K]: 'pending', [X]: 'dropped', [GONE]: 'done',
  }))
  await setConfig(c, NEXT, review({ [C]: 'done', [D]: 'carried' }))
}

describe('existing data', () => {
  beforeEach(() => reset(dbs.review_058))

  it('the preflight runs before 059 and sorts every case', () => inTransaction(async (c) => {
    await history(c)
    expect(await preflight(c)).toMatchObject({
      'P-01': [D], 'P-02': [G], 'P-03': [C], 'P-04': [G, J], 'P-05': [E], 'P-06': [F], 'P-08': [X], 'P-09': [I], 'P-10': [A],
      'P-11': [B], 'P-13': [F, K], 'P-14': [CUR], 'P-16': [L],
    })
    expect((await preflight(c))['P-12']).toEqual([CUR, NEXT])
  }))

  it('060 fills only "carried" with a matching link and review; repeating it changes nothing', () => inTransaction(async (c) => {
    await history(c)
    const before = await actions(c)
    await c.query(M059)
    await c.query(M060)
    const once = await actions(c)
    expect(once.filter((a) => a.resolution !== null).map((a) => [a.id, a.resolution, Date.parse(a.resolved_at as string)])).toEqual([[A, 'carried', Date.parse('2026-02-01T00:00:00Z')]])
    // No row lost, no other column touched.
    expect(once.map((a) => Object.fromEntries(Object.entries(a).filter(([k]) => !k.startsWith('resol'))))).toEqual(before)
    await c.query(M060)
    expect(await actions(c)).toEqual(once)
    const left = await preflight(c)
    expect(left).not.toHaveProperty('P-10')
    expect(left).toMatchObject({ 'P-01': [D], 'P-03': [C], 'P-05': [E], 'P-06': [F], 'P-11': [B] })
  }))

  it.each([
    ['the same item twice', (i: object[]) => [i[0], { ...i[0], status: 'pending' }]],
    ['an item without its text', (i: object[]) => [Object.fromEntries(Object.entries(i[0]).filter(([k]) => k !== 'content'))]],
    ['an item without "assignedToName"', (i: object[]) => [Object.fromEntries(Object.entries(i[0]).filter(([k]) => k !== 'assignedToName'))]],
    ['a number as text', (i: object[]) => [{ ...i[0], content: 7 }]],
    ['another item that is no object', (i: object[]) => [i[0], 'text']],
    ['another item with an unknown status', (i: object[]) => [i[0], { ...i[0], id: B, status: 'postponed' }]],
    ['another item whose id is not a uuid', (i: object[]) => [i[0], { ...i[0], id: 'no' }]],
  ])('a malformed review is no evidence: %s', (_what, change) => inTransaction(async (c) => {
    await carry(c, A, CUR)
    const config = review({ [A]: 'carried' })
    config.previousActionReview.items = change(config.previousActionReview.items) as never
    await setConfig(c, CUR, config)
    expect(await preflight(c)).toMatchObject({ 'P-07': [CUR], 'P-15': expect.arrayContaining([A]) })
    expect(await preflight(c)).not.toHaveProperty('P-10')
    await c.query(M059)
    await c.query(M060)
    expect((await actions(c)).filter((a) => a.resolution !== null)).toEqual([])
  }))

  it.each([['items that are no list', { retroName: 'r', items: 'no' }], ['no name', { items: [] }], ['a JSON null', null], ['a text', 'review']])(
    'the preflight reports a review with %s', (_what, previousActionReview) => inTransaction(async (c) => {
      await setConfig(c, NEXT, { previousActionReview })
      expect(await preflight(c)).toMatchObject({ 'P-07': [NEXT] })
      await c.query(M059)
      await c.query(M060)
      expect(await preflight(c)).toMatchObject({ 'P-07': [NEXT] })
    }))

  it('relations that are missing are no evidence: successor, retro or team', () => inTransaction(async (c) => {
    await carry(c, A, null)
    await action(c, D, false, null)
    await carry(c, D, CUR)
    await setConfig(c, CUR, review({ [A]: 'carried', [B]: 'carried', [D]: 'carried' }))
    await c.query(`INSERT INTO retros (id, team_id, name, template_type, phase) VALUES ('${E}', NULL, 'no team', 'x', 'summary')`)
    await action(c, F, false, E)
    await carry(c, F, CUR)
    expect(await preflight(c)).toMatchObject({ 'P-05': [B], 'P-06': [A, D, F], 'P-08': [D], 'P-16': expect.arrayContaining([D, F]) })
    await c.query(M059)
    await c.query(M060)
    expect((await actions(c)).filter((a) => a.resolution !== null)).toEqual([])
  }))

  it('994, 060 and the database function agree on all 350 combinations of link, completion and two reviews', () => inTransaction(async (c) => {
    const LINKS: (string | null)[][] = [[], [CUR], [NEXT], [CUR, NEXT], [FOREIGN], [null], [PREV]]
    const STATUSES = [undefined, 'pending', 'done', 'carried', 'dropped']
    const expected: Record<string, string> = {}
    const claimed = new Set<string>()
    const reviews: Record<string, string>[] = [{}, {}]
    let n = 100
    for (const completed of [false, true]) for (const links of LINKS) for (const inCur of STATUSES) for (const inNext of STATUSES) {
      const item = id(n++)
      await action(c, item, completed)
      for (const link of links) await carry(c, item, link)
      if (inCur) reviews[0][item] = inCur
      if (inNext) reviews[1][item] = inNext
      // Written independently of the SQL: what a person would accept as proven.
      const says = [inCur, inNext].filter((s) => s && s !== 'pending')
      const only = (status: string) => says.every((s) => s === status)
      const carriedBy = links.length === 1 && ((links[0] === CUR && inCur === 'carried') || (links[0] === NEXT && inNext === 'carried'))
      expected[item] = links.length === 0
        ? completed ? (only('done') ? 'done' : 'ambiguous') : says.length ? 'ambiguous' : 'open'
        : !completed && carriedBy && only('carried') ? 'carried' : 'ambiguous'
      if (links.length || says.length) claimed.add(item)
    }
    await setConfig(c, CUR, review(reviews[0]))
    await setConfig(c, NEXT, review(reviews[1]))
    const having = (value: string) => Object.keys(expected).filter((k) => expected[k] === value).sort()

    const rows = await findings(c)
    const people = new Set(rows.filter((r) => r.severity !== 'info').flatMap((r) => r.sample_ids ?? []))
    expect([...people].sort()).toEqual(having('ambiguous'))
    expect(having('ambiguous').every((item) => claimed.has(item))).toBe(true)
    expect(rows.find((r) => r.check_id === 'P-10')!.sample_ids).toEqual(having('carried'))

    await c.query(M059)
    const evidence = (await c.query(`SELECT id, public.action_review_evidence(id) AS e FROM action_items WHERE id::text LIKE '%-00000000____' AND id >= '${id(100)}'`)).rows
    expect(Object.fromEntries(evidence.map((r) => [r.id, r.e]))).toEqual(expected)
    // What a new retro has to review is found by another query: it must agree.
    await c.query(`SELECT set_config('request.jwt.claims', '{"sub":"${MOD}"}', true)`)
    const [{ ids }] = (await c.query(`SELECT public.reviewable_action_items('${OPEN}') AS ids`)).rows as { ids: string[] }[]
    expect(ids.filter((item) => item in expected).sort()).toEqual(having('open'))
    await c.query(M060)
    expect((await actions(c)).filter((a) => a.resolution !== null).map((a) => a.id)).toEqual(having('carried'))
  }))

  it('061 fails on duplicates without changing anything, and applies once a person has settled them', () => inTransaction(async (c) => {
    await history(c)
    await c.query(M059)
    await c.query(M060)
    await c.query('SAVEPOINT s')
    await expect(c.query(M061)).rejects.toThrow(/action_items_one_successor/)
    await c.query('ROLLBACK TO s')
    // The documented repair: keep both rows, unlink the later one, record the decision.
    await c.query(`UPDATE action_items SET carried_over_from = NULL WHERE carried_over_from = '${D}' AND retro_id = '${NEXT}'`)
    await c.query(M061)
    await c.query(`UPDATE action_items SET resolution = 'carried', completed = false WHERE id = '${D}' AND resolution IS NULL`)
    await c.query(`UPDATE action_items SET resolution = 'dropped', completed = false WHERE id = ANY ('{${B}}') AND resolution IS NULL`)
    const left = await preflight(c)
    expect(left).not.toHaveProperty('P-01')
    expect(left).not.toHaveProperty('P-11')
  }))

  it('the documented order from 058: pause, the later migrations, resume', () => inTransaction(async (c) => {
    const operation = (name: string) => read(`operations/${name}_action_review.sql`).replace(/^(BEGIN|COMMIT);$/gm, '')
    const start = async () => {
      await c.query(`UPDATE retros SET phase = 'lobby', config = '{}' WHERE id = '${CUR}'`)
      await c.query(`UPDATE retros SET phase = 'review', config = '${JSON.stringify(review({ [A]: 'pending' }))}' WHERE id = '${CUR}'`)
      return (await c.query(`SELECT phase, config ? 'previousActionReview' AS review FROM retros WHERE id = '${CUR}'`)).rows[0]
    }
    expect(await start()).toEqual({ phase: 'review', review: true })
    const pause = operation('pause').replace("SET LOCAL lock_timeout = '10s';", '')
    await c.query('SAVEPOINT s')
    await expect(c.query(pause)).rejects.toThrow(/Not paused/)
    await c.query('ROLLBACK TO s')
    await c.query(`UPDATE retros SET phase = 'write' WHERE phase = 'review'`)
    await c.query(pause)
    await c.query('SAVEPOINT s')
    await expect(c.query(operation('resume'))).rejects.toThrow(/Not resumed/)
    await c.query('ROLLBACK TO s')
    for (const m of [M059, M060, M061, ...['062_guard_action_item_review', '063_group_changes_reach_everyone', '064_constant_cost_board_access', '065_no_joining_without_invitation', '066_invite_team_name', '067_invite_codes_stay_private', '068_retro_changes_follow_the_rules', '069_cards_belong_to_their_author', '070_cards_stay_private', '071_cards_on_their_way', '073_private_retro_channels', '074_membership_decides', '075_closed_retros_stay_closed', '076_mood_check_in', '077_card_themes', '078_card_reactions', '079_quick_polls', '080_playful_state', '081_teams_with_retros_stay', '083_looking_back_leaves_no_trace', '086_card_moments', '087_votes_stay_secret', '088_volunteers', '089_build_together', '090_lobby_stories'].map((f) => read(`migrations/${f}.sql`).replace(/^(BEGIN|COMMIT);$/gm, ''))]) await c.query(m)
    await c.query('RESET search_path') // 081 sets it for its transaction
    expect(await problemsIn(c)).toEqual(['CAR-04 WARN', 'TRG-07 WARN'])
    await c.query('SAVEPOINT s')
    await expect(c.query(`UPDATE retros SET phase = 'review' WHERE id = '${CUR}'`)).rejects.toThrow(/paused/)
    await c.query('ROLLBACK TO s')
    await c.query(operation('resume'))
    expect(await problemsIn(c)).toEqual(['TRG-07 WARN'])
    expect(await start()).toEqual({ phase: 'review', review: true })
  }))

  it('an empty database passes the preflight', async () => {
    await dbs.review_058.clear()
    await inTransaction(async (c) => expect(await preflight(c)).toEqual({}))
  })
})

describe('readiness check 995', () => {
  const problems = async (name: string) => {
    let found: string[] = []
    await inTransaction(async (c) => { found = await problemsIn(c) }, name)
    return found
  }
  const REST = ['CAR-02 FAIL', 'EXE-26 FAIL', 'FN-18 FAIL', 'FN-19 FAIL', 'FN-23 FAIL', 'TRG-08 FAIL', 'TRG-09 FAIL', // 061 to 066
    'EXE-29 FAIL', 'FN-27 FAIL', 'FN-28 FAIL', 'TRG-10 FAIL', 'TRG-11 FAIL', // 068
    'EXE-31 FAIL', 'FN-30 FAIL', 'TRG-12 FAIL', // 069
    'POL-12 FAIL'] // 071
  // 074, with what it replaces from 064 to 073. The 029 history has none of it: 074 builds on 064.
  const M074 = [...['COL-13', 'EXE-40', 'FK-29', 'FK-30', 'FK-31', 'FK-32', 'KEY-05', 'POL-07', 'POL-10', 'POL-11', 'POL-13', 'POL-14', 'PRIV-30', 'PRIV-31', 'PRS-02', 'RLS-13', 'TBL-13', 'TRG-13', 'TRG-14',
    ...['01', '03', '04', '06', '07', '08', '09', '15', '26', '29', '31', '32', '33', '34', '35', '36', '37', '38', '39', '40'].map((n) => `FN-${n}`)].map((c) => `${c} FAIL`),
    'EXE-06 WARN', 'FN-10 WARN', 'FN-11 WARN', 'FN-12 WARN', 'FN-16 WARN']
  REST.push(...M074)
  // 075, which needs 074. FN-17 is there on both histories, but still decides for archived retros.
  const M075 = ['FN-41', 'FN-42', 'FN-43', 'FN-44', 'POL-15', 'TRG-15', 'TRG-16', 'TRG-17', 'TRG-18'].map((c) => `${c} FAIL`)
  REST.push(...M075)
  // 076 to 080, which need 074.
  const range = (key: string, from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `${key}-${String(from + i).padStart(2, '0')} FAIL`)
  const FUN = [...range('TBL', 14, 18), ...range('COL', 14, 18), ...range('RLS', 14, 18), ...range('PRS', 14, 18), ...range('KEY', 6, 10), ...range('FK', 33, 41),
    ...range('FN', 45, 63), ...range('KEEP', 1, 2), ...['45', '46', '48', '49', '50', '51', '52', '53', '54', '59', '60', '61'].map((n) => `EXE-${n} FAIL`), 'TRG-19 FAIL', 'TRG-20 FAIL', 'COL-06 FAIL']
  REST.push(...FUN)
  const M081 = ['FK-04 FAIL']
  REST.push(...M081)
  // 083, with what it replaces from 074 to 080.
  const NEW083 = ['FN-64 FAIL', 'FN-65 FAIL', 'TRG-21 FAIL'], M083 = [...NEW083, 'FN-31 FAIL', 'FN-45 FAIL', 'FN-49 FAIL', 'FN-51 FAIL', 'FN-60 FAIL', 'POL-07 FAIL']
  REST.push(...NEW083)
  // 086 to 088, which need 074, with what they replace.
  const NEW086 = [...['TBL', 'COL', 'RLS', 'PRS'].map((k) => `${k}-31 FAIL`), 'KEY-21 FAIL', ...range('FK', 51, 54), ...range('FN', 91, 100), ...['91', '92', '93', '94', '95', '100'].map((n) => `EXE-${n} FAIL`),
    'TRG-31 FAIL', 'TRG-32 FAIL', 'POL-31 FAIL', 'COL-06 FAIL'], M086 = NEW086
  REST.push(...NEW086)
  // 089 and 090, which need 074 and 083.
  const M089 = [...['TBL', 'COL', 'RLS', 'PRS'].flatMap((k) => range(k, 32, 33)), 'COL-04 FAIL', 'FN-60 FAIL', 'FN-61 FAIL', 'KEY-22 FAIL', 'KEY-23 FAIL', ...range('FK', 55, 57), ...range('FN', 101, 113),
    ...['104', '107', '108', '109', '111', '113'].map((n) => `EXE-${n} FAIL`), 'TRG-33 FAIL', 'TRG-34 FAIL', 'TRG-35 FAIL', 'KEEP-01 FAIL', 'KEEP-02 FAIL']
  REST.push(...M089)
  const once = (...codes: string[]) => [...new Set(codes)].sort()
  const M058 = read('migrations/058_moderator_presence.sql')
  const UNDONE_TRANSFER = M058.slice(M058.indexOf('CREATE OR REPLACE FUNCTION public.transfer_moderator'), M058.indexOf('$$;', M058.indexOf('CREATE OR REPLACE FUNCTION public.transfer_moderator')) + 3)
  const CODES = 'POL-09 FAIL' // 067; the 029 history never had the open rule
  const M059_MISSING = ['CAR-03 FAIL', 'COL-09 FAIL', 'EXE-17 FAIL', 'EXE-22 FAIL', 'FK-16 FAIL', 'FN-17 FAIL', 'FN-20 FAIL', 'FN-21 FAIL', 'FN-22 FAIL', 'FN-24 FAIL', 'FN-25 FAIL']
  // TRG-07 (001-028 history) and POL-05 (029 history) predate 059.
  // 064 cannot be applied to the 029 history (RN-031), nor can 070 and 073 to 080 and 083, which need it.
  it('after the last migration only the known differences of each history remain', async () => {
    expect(await problems('review_062')).toEqual(['TRG-07 WARN'])
    expect(await problems('review_088')).toEqual(once(...M089, 'TRG-07 WARN'))
    expect(await problems('review_083')).toEqual(once(...M086, ...M089, 'TRG-07 WARN'))
    expect(await problems('review_080')).toEqual(once(...M081, ...M083, ...M086, ...M089, 'TRG-07 WARN'))
    expect(await problems('review_075')).toEqual(once(...FUN, ...M081, ...M083, ...M086, ...M089, 'TRG-07 WARN'))
    expect(await problems('review_074')).toEqual(once(...FUN, ...M075, ...M081, ...M083, ...M086, ...M089, 'FN-09 FAIL', 'FN-17 FAIL', 'TRG-07 WARN'))
    expect(await problems('baseline_062')).toEqual(once(...M074, ...M075, ...FUN, ...NEW083, ...NEW086, ...M089, 'FN-17 FAIL', 'POL-05 FAIL'))
  })
  it('names what is missing at each earlier stage', async () => {
    expect(await problems('review_060')).toEqual(once(...REST, CODES, 'FN-17 FAIL', 'POL-06 FAIL', 'TRG-07 WARN'))
    expect(await problems('review_058')).toEqual(once(...REST, CODES, ...M059_MISSING, 'POL-06 FAIL', 'TRG-07 WARN'))
    expect(await problems('baseline_058')).toEqual(once(...REST, ...M059_MISSING, 'POL-05 FAIL'))
  })

  const CHECKS = 'ALTER TABLE action_items DROP CONSTRAINT action_items_resolution_check'
  const MATCHES = 'ALTER TABLE action_items DROP CONSTRAINT action_items_resolution_matches_completed'
  it.each([
    ['a constraint is missing', CHECKS, 'CAR-03 FAIL'],
    ['a constraint allows more', `${CHECKS}, ADD CONSTRAINT action_items_resolution_check CHECK (resolution IN ('done', 'carried', 'dropped', 'other'))`, 'CAR-03 FAIL'],
    ['a constraint checks nothing', `${MATCHES}, ADD CONSTRAINT action_items_resolution_matches_completed CHECK (true)`, 'CAR-03 FAIL'],
    ['a constraint is not validated', `${CHECKS}, ADD CONSTRAINT action_items_resolution_check CHECK (resolution IN ('done', 'carried', 'dropped')) NOT VALID`, 'CAR-03 WARN'],
    ['the index is not unique', 'DROP INDEX action_items_one_successor; CREATE INDEX action_items_one_successor ON action_items (carried_over_from)', 'CAR-02 FAIL'],
    ['the index skips rows', 'DROP INDEX action_items_one_successor; CREATE UNIQUE INDEX action_items_one_successor ON action_items (carried_over_from) WHERE carried_over_from IS NOT NULL AND completed', 'CAR-02 FAIL'],
    ['a card takes its actions with it', 'ALTER TABLE action_items DROP CONSTRAINT action_items_card_id_fkey, ADD CONSTRAINT action_items_card_id_fkey FOREIGN KEY (card_id) REFERENCES retro_cards(id) ON DELETE CASCADE', 'FK-16 FAIL'],
    ['a guard runs as its owner', 'ALTER FUNCTION guard_action_item_resolution() SECURITY DEFINER', 'FN-18 FAIL'],
    ['the other guard runs as its owner', 'ALTER FUNCTION guard_action_review() SECURITY DEFINER', 'FN-19 FAIL'],
    ['the decision runs as its caller', 'ALTER FUNCTION resolve_previous_action_item(uuid, uuid, text) SECURITY INVOKER', 'FN-17 FAIL'],
    ['a search_path is not fixed', 'ALTER FUNCTION resolve_previous_action_item(uuid, uuid, text) RESET search_path', 'FN-17 WARN'],
    ['anon can decide', 'GRANT EXECUTE ON FUNCTION resolve_previous_action_item(uuid, uuid, text) TO anon', 'EXE-17 WARN'],
    ['clients can call an internal function', 'GRANT EXECUTE ON FUNCTION action_review_evidence(uuid) TO authenticated', 'SEC-01 FAIL'],
    ['clients can list what any retro has to review', 'GRANT EXECUTE ON FUNCTION required_action_items(uuid) TO authenticated', 'SEC-01 FAIL'],
    ['there is an unknown SECURITY DEFINER function', 'CREATE FUNCTION public.backdoor() RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT $$', 'SEC-02 WARN'],
    ['a guard is disabled', 'ALTER TABLE retros DISABLE TRIGGER guard_action_review', 'TRG-09 FAIL'],
    ['a guard is missing', 'DROP TRIGGER guard_action_item_resolution ON action_items', 'TRG-08 FAIL'],
    ['a guard does not see new retros', 'DROP TRIGGER guard_action_review ON retros; CREATE TRIGGER guard_action_review BEFORE UPDATE ON retros FOR EACH ROW EXECUTE FUNCTION guard_action_review()', 'TRG-09 FAIL'],
    ['the guard of the phases runs as its owner', 'ALTER FUNCTION guard_retro_changes() SECURITY DEFINER', 'FN-27 FAIL'],
    ['the guard of the votes runs as its owner', 'ALTER FUNCTION guard_votes() SECURITY DEFINER', 'FN-28 FAIL'],
    ['voters may not ask whether voting is open', 'REVOKE EXECUTE ON FUNCTION voting_is_open(uuid, uuid, uuid) FROM authenticated', 'EXE-29 FAIL'],
    ['the guard of the phases is disabled', 'ALTER TABLE retros DISABLE TRIGGER guard_retro_changes', 'TRG-10 FAIL'],
    ['the guard of the votes is missing', 'DROP TRIGGER a_guard_votes ON retro_votes', 'TRG-11 FAIL'],
    ['the guard of the votes comes after the one that counts', 'ALTER TRIGGER a_guard_votes ON retro_votes RENAME TO guard_votes', 'TRG-11 FAIL'],
    ['the guard of the votes does not see votes that are taken back', 'DROP TRIGGER a_guard_votes ON retro_votes; CREATE TRIGGER a_guard_votes BEFORE INSERT ON retro_votes FOR EACH ROW EXECUTE FUNCTION guard_votes()', 'TRG-11 FAIL'],
    ['a finished retro can be handed over', UNDONE_TRANSFER, 'FN-04 FAIL'],
    ['the guard of the cards runs as its owner', 'ALTER FUNCTION protect_card_owner() SECURITY DEFINER', 'FN-30 FAIL'],
    ['the guard of the cards is disabled', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_card_owner', 'TRG-12 FAIL'],
    ['the guard of the cards does not see new cards', 'DROP TRIGGER protect_card_owner ON retro_cards; CREATE TRIGGER protect_card_owner BEFORE UPDATE ON retro_cards FOR EACH ROW EXECUTE FUNCTION protect_card_owner()', 'TRG-12 FAIL'],
    ['nobody may read the board', 'REVOKE EXECUTE ON FUNCTION board_cards(uuid) FROM authenticated', 'EXE-31 FAIL'],
    ['visitors may read the board', 'GRANT EXECUTE ON FUNCTION board_cards(uuid) TO anon', 'EXE-31 WARN'],
    ['the board is read with the rights of the caller', 'ALTER FUNCTION board_cards(uuid) SECURITY INVOKER', 'FN-31 FAIL'],
    ['another rule lets people read cards', 'CREATE POLICY more ON retro_cards FOR SELECT USING (true)', 'POL-11 FAIL'],
    ['a rule for everything lets people read cards', "CREATE POLICY more ON retro_cards FOR ALL USING (retro_id IN (SELECT my_retro_ids()))", 'POL-10 FAIL', 'POL-11 FAIL', 'POL-12 FAIL'],
    ['cards are taken at any time', 'ALTER POLICY "Participants can create cards" ON retro_cards WITH CHECK (retro_id IN (SELECT my_retro_ids()))', 'POL-12 FAIL'],
    ['another rule takes cards', 'CREATE POLICY more ON retro_cards FOR INSERT WITH CHECK (author_id = auth.uid())', 'POL-12 FAIL'],
    ['the rule for one\'s own cards was widened', 'ALTER POLICY "Participants can view cards" ON retro_cards USING (retro_id IN (SELECT my_retro_ids()))', 'POL-11 FAIL'],
    ['the texts are open in one phase more', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('my_open_retro_ids()'::regprocedure), '''group'',', '''write'', ''group'','); END $x$`, 'POL-01 FAIL', 'POL-07 FAIL', 'POL-11 FAIL'],
    ['texts can be read from the table and the change feed', 'GRANT SELECT (content) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the author can be read', 'GRANT SELECT (author_id) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the author can be guessed', 'GRANT UPDATE (author_id) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the whole table can be read again', 'GRANT SELECT ON retro_cards TO anon', 'PRIV-30 FAIL'],
    ['a column was added and nobody decided who reads it', 'ALTER TABLE retro_cards ADD COLUMN mood text; GRANT SELECT ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the application cannot group', 'REVOKE UPDATE (group_id) ON retro_cards FROM authenticated', 'PRIV-30 FAIL'],
    ['another rule lets people delete cards', 'CREATE POLICY more ON retro_cards FOR DELETE USING (true)', 'POL-10 FAIL'],
    ['the rule for deleting cards was widened', 'ALTER POLICY "Authors can delete own cards" ON retro_cards USING (true)', 'POL-10 FAIL'],
    ['a guard has a condition', 'DROP TRIGGER guard_action_review ON retros; CREATE TRIGGER guard_action_review BEFORE INSERT OR UPDATE ON retros FOR EACH ROW WHEN (NEW.phase IS NULL) EXECUTE FUNCTION guard_action_review()', 'TRG-09 FAIL'],
    // 074
    ['votes go with the entry of a person', 'ALTER TABLE retro_votes DROP CONSTRAINT retro_votes_participant_id_fkey, ADD CONSTRAINT retro_votes_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES retro_participants(id) ON DELETE CASCADE', 'FK-29 FAIL'],
    ['cards go with the entry of a person', 'ALTER TABLE retro_cards DROP CONSTRAINT retro_cards_participant_id_fkey, ADD CONSTRAINT retro_cards_participant_id_fkey FOREIGN KEY (participant_id) REFERENCES retro_participants(id) ON DELETE CASCADE', 'FK-30 FAIL'],
    ['leaving deletes the entries again', `CREATE OR REPLACE FUNCTION cleanup_retro_participants_on_leave() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $x$ BEGIN DELETE FROM public.retro_participants WHERE user_id = OLD.user_id; RETURN OLD; END $x$`, 'FN-15 FAIL'],
    ['an entry alone opens a retro', `CREATE OR REPLACE FUNCTION takes_part_in_retro(p_retro_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $x$ SELECT EXISTS (SELECT 1 FROM public.retro_participants WHERE retro_id = p_retro_id AND user_id = p_user_id) $x$`, 'FN-32 FAIL'],
    ['a link admits everybody', `CREATE OR REPLACE FUNCTION retro_link_admits(p_retro_id uuid, p_user_id uuid) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $x$ SELECT true $x$`, 'FN-33 FAIL'],
    ['clients can ask who takes part', 'GRANT EXECUTE ON FUNCTION takes_part_in_retro(uuid, uuid) TO authenticated', 'SEC-01 FAIL'],
    ['clients can ask who still takes part', 'GRANT EXECUTE ON FUNCTION still_takes_part(uuid, uuid) TO authenticated', 'SEC-01 FAIL'],
    ['members cannot invite, because the guard may not ask', 'REVOKE EXECUTE ON FUNCTION hold_my_membership(uuid) FROM authenticated', 'EXE-40 FAIL'],
    ['a removal does not wait for a claim that is running', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('still_takes_part(uuid,uuid)'::regprocedure), 'FOR KEY SHARE', ''); END $x$`, 'FN-39 FAIL'],
    ['an invitation carries the start of its transaction', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('guard_new_invite()'::regprocedure), 'clock_timestamp()', 'now()'); END $x$`, 'FN-36 FAIL'],
    ['a retro can be created in another name', 'DROP TRIGGER guard_new_retro ON retros', 'TRG-13 FAIL'],
    ['the guard of the invitations is disabled', 'ALTER TABLE invite_links DISABLE TRIGGER guard_new_invite', 'TRG-14 FAIL'],
    ['an owner can add anybody', 'ALTER POLICY "Owners can add members" ON team_members WITH CHECK (is_team_owner(team_id))', 'POL-14 FAIL'],
    ['members can add others to a retro', 'CREATE POLICY more ON retro_participants FOR INSERT WITH CHECK (true)', 'POL-14 FAIL'],
    ['a member can change a membership', 'CREATE POLICY more ON team_members FOR UPDATE USING (true)', 'POL-14 FAIL'],
    ['who left can still delete cards', 'ALTER POLICY "Authors can delete own cards" ON retro_cards USING (author_id = auth.uid())', 'POL-10 FAIL'],
    ['the address in a profile can be changed', 'GRANT UPDATE (email) ON users TO authenticated', 'PRIV-31 FAIL'],
    ['who left can be read', 'GRANT SELECT ON team_departures TO authenticated; CREATE POLICY more ON team_departures FOR SELECT USING (true)', 'PRS-02 WARN'],
    // 075
    ['actions can be rewritten', 'DROP TRIGGER guard_action_items ON action_items', 'TRG-15 FAIL'],
    ['finished retros can be regrouped', 'ALTER TABLE retro_cards DISABLE TRIGGER protect_cards_by_phase', 'TRG-16 FAIL'],
    ['groups change in every phase', 'DROP TRIGGER guard_groups ON retro_groups', 'TRG-17 FAIL'],
    ['a finished retro can be changed', 'DROP TRIGGER guard_retros_when_finished ON retros', 'TRG-18 FAIL'],
    ['a guard runs as its owner, and so refuses nobody', 'ALTER FUNCTION guard_action_items() SECURITY DEFINER', 'FN-41 FAIL'],
    ['who left can still change templates', 'ALTER POLICY "Template creator can update" ON retro_templates USING (auth.uid() = created_by)', 'POL-15 FAIL'],
    ['another rule opens the templates', 'CREATE POLICY more ON retro_templates FOR DELETE USING (true)', 'POL-15 FAIL'],
    // 076 to 080
    ['the check-in shows its distribution while it is open', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('retro_mood(uuid)'::regprocedure), '''counts'', NULL', '''counts'', (SELECT jsonb_object_agg(m.mood, 1) FROM public.retro_moods m)'); END $x$`, 'FN-45 FAIL'],
    ['the totals are given out from one answer on', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('finish_poll(uuid)'::regprocedure), '>= 3', '>= 1'); END $x$`, 'FN-55 FAIL'],
    ['answers can be read', 'GRANT SELECT ON retro_moods TO authenticated', 'PRS-14 WARN'],
    ['who reacted can be read', 'GRANT SELECT ON retro_card_reactions TO anon', 'PRS-16 WARN'],
    ['the check-in stays open when the retro starts', 'ALTER TABLE retros DISABLE TRIGGER close_mood_check_in', 'TRG-19 FAIL'],
    ['polls stay open in a finished retro', 'DROP TRIGGER close_polls_with_retro ON retros', 'TRG-20 FAIL'],
    ['the design of a card can be read from the table', 'GRANT SELECT (theme) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the design of a card can be guessed', 'GRANT UPDATE (theme) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the board gives the designs of others to everybody', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('board_cards_themed(uuid)'::regprocedure), 'b.content <> ''''', 'true'); END $x$`, 'FN-59 FAIL'],
    ['strangers get the state of a retro', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('playful_state(uuid,text[],uuid[])'::regprocedure), 'IF NOT public.may_see_retro(p_retro_id)', 'IF false'); END $x$`, 'FN-60 FAIL'],
    ['two polls can be open', 'DROP INDEX retro_polls_one_open', 'KEY-10 FAIL'],
    ['clients can close any poll', 'GRANT EXECUTE ON FUNCTION finish_poll(uuid) TO authenticated', 'SEC-01 FAIL'],
    ['old answers are not deleted any more', `SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-expired-moods'`, 'KEEP-01 FAIL'],
    ['the deletion was switched off', `UPDATE cron.job SET active = false WHERE jobname = 'delete-expired-poll-answers'`, 'KEEP-01 FAIL'],
    ['answers are kept longer', `ALTER TABLE retro_moods ALTER expires_at SET DEFAULT now() + interval '30 days'`, 'KEEP-02 FAIL'],
    ['answers that have ended are counted', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('finish_poll(uuid)'::regprocedure), 'a.expires_at > clock_timestamp()', 'true'); END $x$`, 'FN-55 FAIL'],
    ['clients can delete old answers', 'GRANT EXECUTE ON FUNCTION delete_expired_moods() TO authenticated', 'SEC-01 FAIL'],
    // 081
    ['deleting a team takes its retros along', 'ALTER TABLE retros DROP CONSTRAINT retros_team_id_fkey, ADD CONSTRAINT retros_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE CASCADE', 'FK-04 FAIL'],
    ['deleting a team leaves its retros without one', 'ALTER TABLE retros DROP CONSTRAINT retros_team_id_fkey, ADD CONSTRAINT retros_team_id_fkey FOREIGN KEY (team_id) REFERENCES teams(id) ON DELETE SET NULL', 'FK-04 FAIL'],
    ['retros do not belong to teams any more', 'ALTER TABLE retros DROP CONSTRAINT retros_team_id_fkey', 'FK-04 FAIL'],
    ['anybody can delete an empty team', 'CREATE POLICY "Owners can delete teams" ON teams FOR DELETE USING (true)', 'POL-16 FAIL'],
    ['another rule deletes teams', 'CREATE POLICY more ON teams FOR ALL USING (true)', 'POL-16 FAIL'],
    ['a rule lets people delete retros', 'CREATE POLICY more ON retros FOR DELETE USING (created_by = auth.uid())', 'POL-16 FAIL'],
    // 083
    ['looking at a closed retro leaves an entry', 'DROP TRIGGER guard_new_participant ON retro_participants', 'TRG-21 FAIL'],
    ['running retros open without an entry', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('my_retro_ids()'::regprocedure), ' AND (r.phase = ''summary'' OR r.archived_at IS NOT NULL)', ''); END $x$`, 'POL-07 FAIL'],
    ['their results open without an entry', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('may_see_retro(uuid)'::regprocedure), ' AND (r.phase = ''summary'' OR r.archived_at IS NOT NULL)', ''); END $x$`, 'FN-65 FAIL'],
    ['visitors can react', 'GRANT EXECUTE ON FUNCTION set_card_reaction(uuid, text, boolean) TO anon', 'EXE-50 WARN'],
    // 086 to 088
    ['the sticker of a card can be read from the table', 'GRANT SELECT (sticker) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['a new card can bring its own total', 'GRANT INSERT ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['a name can be put on a card', 'GRANT UPDATE (shown_author) ON retro_cards TO authenticated', 'PRIV-30 FAIL'],
    ['the board gives the stickers of others to everybody', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('board_cards_styled(uuid)'::regprocedure), 'CASE WHEN b.content <> '''' THEN c.sticker END', 'c.sticker'); END $x$`, 'FN-91 FAIL'],
    ['the look changes after writing', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('save_card(uuid,text,text,text,text,text)'::regprocedure), 'WHEN v_writing', 'WHEN true'); END $x$`, 'FN-92 FAIL'],
    ['who said "same here" can be read', 'GRANT SELECT ON retro_card_same TO authenticated', 'PRS-31 WARN'],
    ['names stay after the discussion', 'DROP TRIGGER take_shown_authors_off ON retros', 'TRG-31 FAIL'],
    ['the end of voting chooses no topic', 'ALTER TABLE retros DISABLE TRIGGER set_first_topic', 'TRG-32 FAIL'],
    ['another rule gives out the votes', 'CREATE POLICY more ON retro_votes FOR SELECT USING (retro_id IN (SELECT my_retro_ids()))', 'POL-31 FAIL'],
    ['votes are open while people vote', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('my_counted_retro_ids()'::regprocedure), '''discuss'', ''summary''', '''vote'', ''discuss'', ''summary'''); END $x$`, 'FN-97 FAIL'],
    ['clients can ask which topic leads', 'GRANT EXECUTE ON FUNCTION first_topic(uuid) TO authenticated', 'SEC-01 FAIL'],
    ['an action can be taken from somebody', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('volunteer_for_action(uuid)'::regprocedure), 'a.assigned_to_user_id IS NULL AND', ''); END $x$`, 'FN-100 FAIL'],
    // 089 and 090
    ['the rocket says that one person wrote everything', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('build_reached(uuid,integer)'::regprocedure), 'x.people < 3', 'x.people < 1'); END $x$`, 'FN-101 FAIL'],
    ['it flies in a room of two', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('build_stage(uuid)'::regprocedure), 'b.cohort >= 5 AND', ''); END $x$`, 'FN-104 FAIL'],
    ['the row of a retro tells its step to the whole team', `CREATE OR REPLACE FUNCTION build_step(retros) RETURNS smallint LANGUAGE sql STABLE SET search_path = '' AS $x$ SELECT b.stage FROM public.retro_builds b WHERE b.retro_id = $1.id $x$`, 'FN-113 FAIL'],
    ['how many people write can be read', 'GRANT SELECT ON retro_builds TO authenticated', 'PRS-32 WARN'],
    ['who chose which word can be read', 'GRANT SELECT ON retro_words TO authenticated', 'PRS-33 WARN'],
    ['a word can be changed', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('choose_word(uuid,text)'::regprocedure), 'WHERE s.expires_at <= clock_timestamp()', ''); END $x$`, 'FN-108 FAIL'],
    ['people write the numbers themselves', 'DROP TRIGGER write_words ON retros', 'TRG-35 FAIL'],
    ['the last retro is told to people who may not open it', `DO $x$ BEGIN EXECUTE replace(pg_get_functiondef('team_recap(uuid)'::regprocedure), 'WHERE public.may_see_retro(l.id)', ''); END $x$`, 'FN-111 FAIL'],
    ['words of forgotten lobbies stay', `SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'delete-expired-words'`, 'KEEP-01 FAIL'],
  ])('notices when %s', (_what, change, ...problem) => inTransaction(async (c) => {
    await c.query(change)
    expect(await problemsIn(c)).toEqual([...problem, 'TRG-07 WARN'].sort())
  }, 'review_062'))
})

describe('fresh installation (RN-031)', () => {
  const memberReads = async (name: string) => {
    const db = dbs[name]
    await reset(db)
    db.user = MEMBER
    return ((await (db.client() as unknown as { from: (t: string) => { select: () => Promise<{ error: { message: string } | null }> } }).from('retros').select()).error?.message ?? 'ok')
  }
  it('001-028 then 030-062: a member can read retros', async () => {
    expect([await memberReads('review_058'), await memberReads('review_062')]).toEqual(['ok', 'ok'])
  })
  it('029-062: known defect that predates 059 — reads fail with a recursive policy', async () => {
    const recursion = 'infinite recursion detected in policy for relation "retro_participants"'
    expect([await memberReads('baseline_058'), await memberReads('baseline_062')]).toEqual([recursion, recursion])
  })
})
