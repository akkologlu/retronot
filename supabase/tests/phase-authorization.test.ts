/**
 * Migration 068: what phase-rules.test.ts leaves open. Which requests are
 * refused, that everything the application does still works (this version and
 * the one from before 059), and that applying, repeating and undoing it changes
 * no data. On the history production has (see phase-consistency.test.ts).
 */
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as retroActions from '@/app/actions/retro'
import { getPreviousPhase, NEXT_PHASE, PHASE_ORDER, type Phase } from '@/lib/phases'
import { A, api, B, C, CUR, MEMBER, MOD, NEXT, OPEN, OUTSIDER, pending, PREV, reset, review, settings, TEAM, voteActions } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ voteRatelimit: { limit: async () => ({ success: true }) } })) // for the old application
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const M068 = read('migrations/068_retro_changes_follow_the_rules.sql')
const UNDO = read('operations/rollback_068_phase_rules.sql')
const PREFLIGHT = read('checks/993_phase_rules_preflight.sql')
/** The files bring their own transaction; here they run inside one that is rolled back. */
const inside = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, '')

const START = '2026-01-01T10:00:00+00:00'
const [CARD, OTHER_CARD] = ['00000000-0000-4000-8000-000000000070', '00000000-0000-4000-8000-000000000071']
const decided = review({ [A]: 'done', [B]: 'done', [C]: 'done' })
const OLD = process.env.OLD_APP_DIR

let db: PgReviewDb
beforeAll(async () => { h.db = db = await createReviewDb('review_062') })
afterAll(() => db.pool.end())
async function prepare() {
  await reset(db)
  await db.seed('retro_cards', [[CARD, CUR], [OTHER_CARD, NEXT]].map(([id, retro_id]) => ({ id, retro_id, content: 'card', column_name: 'x', author_id: MOD })))
  await db.patch('retros', CUR, { phase: 'write', config: decided, phase_started_at: START })
}
beforeEach(prepare)

const row = async (id = CUR) => (await db.rows('retros')).find((r) => r.id === id)!
const votes = () => db.rows('retro_votes')
const direct = (user: string, values: object, id = CUR) => api(db, user).from('retros').update(values).eq('id', id)
const rpc = (user: string, fn: string, args: object = {}) => api(db, user).rpc(fn, { p_retro_id: CUR, ...args })
const entry = async (user = MEMBER, retroId = CUR) => (await db.rows('retro_participants')).find((p) => p.retro_id === retroId && p.user_id === user)!.id as string
const cast = async (values: object = {}, user = MEMBER) =>
  api(db, user).from('retro_votes').insert({ retro_id: CUR, card_id: CARD, participant_id: await entry(user), ...values })
const takeBack = (id: unknown, user = MEMBER) => api(db, user).from('retro_votes').delete().eq('id', id)

/** `first` holds its rows in an open transaction while `second` starts; then `first` commits. */
async function overlapping<T>(user: string, first: string, second: () => PromiseLike<T>) {
  const c = await db.pool.connect()
  try {
    await c.query('BEGIN; SET LOCAL ROLE authenticated')
    await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user })])
    await c.query(first)
    let done = false
    const answer = Promise.resolve(second()).finally(() => { done = true })
    await new Promise((r) => setTimeout(r, 200))
    const waited = !done
    await c.query('COMMIT')
    return { waited, answer: await answer }
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally { c.release() }
}

describe('refused: changing a retro', () => {
  const COLUMNS = {
    name: 'other', template_type: 'other', phase_started_at: '2020-01-01T00:00:00+00:00', current_discussion_card_id: CARD,
    config: { ...decided, voteLimit: 99 }, moderator_id: MEMBER, created_by: MEMBER, created_at: '2020-01-01T00:00:00+00:00', phase: 'group', id: PREV.replace('20', '99'),
  }
  it('knows every column, so a new one has to be thought about', async () => {
    expect(Object.keys(await row()).sort()).toEqual([...Object.keys(COLUMNS), 'archived_at', 'team_id'].sort())
  })
  it.each(Object.entries(COLUMNS))('a member who does not moderate cannot change "%s"', async (column, value) => {
    const before = await row()
    expect((await direct(MEMBER, { [column]: value })).error?.code).toBe('42501')
    expect(await row()).toEqual(before)
  })
  it('a member cannot archive, nor can the moderator who did not create it; the creator can, both ways', async () => {
    await db.patch('retros', CUR, { moderator_id: MEMBER })
    expect((await direct(MEMBER, { archived_at: START })).error?.code).toBe('42501')
    expect((await direct(MOD, { archived_at: START })).error).toBeNull()
    expect((await direct(MEMBER, { archived_at: null })).error?.code).toBe('42501')
    expect((await direct(MOD, { archived_at: null })).error).toBeNull()
  })
  it('the creator who handed over changes nothing else, not even together with archiving', async () => {
    await db.patch('retros', CUR, { moderator_id: MEMBER })
    expect((await direct(MOD, { archived_at: START, name: 'other' })).error?.code).toBe('42501')
    expect((await direct(MOD, { phase_started_at: null })).error?.code).toBe('42501')
    expect(await row()).toMatchObject({ archived_at: null, config: decided })
  })
  it('nobody changes an archived retro, neither its moderator nor its creator; the creator brings it back first', async () => {
    await db.patch('retros', CUR, { archived_at: START, moderator_id: MEMBER })
    const before = await row()
    for (const [column, value] of Object.entries(COLUMNS))
      for (const user of [MEMBER, MOD]) {
        const { error } = await direct(user, { [column]: column === 'moderator_id' ? OUTSIDER : value })
        expect([column, user, error?.code]).toEqual([column, user, '42501'])
      }
    expect((await direct(MEMBER, { name: 'other' })).error?.message).toBe('This retro is archived')
    expect((await direct(MOD, { archived_at: null, name: 'other' })).error?.message).toBe('This retro is archived')
    expect(await row()).toEqual(before)
    expect((await direct(MOD, { archived_at: null })).error).toBeNull()
    expect((await direct(MEMBER, { name: 'other' })).error).toBeNull()
  })
  it.each(PHASE_ORDER)('an archived retro does not leave the phase "%s"', async (from) => {
    await db.sql(`UPDATE action_items SET completed = true WHERE retro_id = '${PREV}'`)
    await db.patch('retros', CUR, { phase: from, archived_at: START })
    for (const to of [NEXT_PHASE[from], getPreviousPhase({ phase: from, config: decided })]) if (to)
      expect((await direct(MOD, { phase: to })).error?.code).toBe('42501')
    expect((await row()).phase).toBe(from)
  })
  it('a change that waits while the retro is being archived is refused', async () => {
    const { waited, answer } = await overlapping(MOD, `UPDATE retros SET archived_at = now() WHERE id = '${CUR}'`, () => direct(MOD, { phase: 'group' }))
    expect([waited, answer.error?.message, (await row()).phase]).toEqual([true, 'This retro is archived', 'write'])
  })
  it('nobody is the moderator of a retro without moderator and creator', async () => {
    await db.patch('retros', CUR, { moderator_id: null, created_by: null })
    for (const user of [MOD, MEMBER]) for (const values of [{ name: 'other' }, { archived_at: START }])
      expect((await direct(user, values)).error?.code).toBe('42501')
  })
  it('somebody of another team, and somebody who is not signed in, reach nothing', async () => {
    const before = await row()
    await direct(OUTSIDER, { name: 'other' })
    await direct('', { name: 'other' })
    expect(await row()).toEqual(before)
  })
})

describe('phases move exactly as in src/lib/phases.ts', () => {
  const pairs = PHASE_ORDER.flatMap((from) => PHASE_ORDER.filter((to) => to !== from).map((to) => [from, to] as [Phase, Phase]))
  // With a review that is decided, and nothing left to review: the order alone decides.
  it.each(pairs)('%s to %s', async (from, to) => {
    await db.patch('retros', CUR, { phase: from })
    await db.sql(`UPDATE action_items SET completed = true WHERE retro_id = '${PREV}'`)
    const allowed = NEXT_PHASE[from] === to || getPreviousPhase({ phase: from, config: decided }) === to
    expect((await direct(MOD, { phase: to })).error?.code).toBe(allowed ? undefined : '42501')
    expect((await row()).phase).toBe(allowed ? to : from)
  })
})

describe('refused: votes', () => {
  beforeEach(() => db.patch('retros', CUR, { phase: 'vote' }))
  it('a vote for a card of another retro, which would get around the phase', async () => {
    // NEXT is not voting; MEMBER takes part in both.
    expect((await cast({ card_id: OTHER_CARD })).error?.code).toBe('42501')
    expect((await cast({ card_id: null })).error?.code).toBe('42501')
    expect(await votes()).toEqual([])
  })
  it('a vote in a retro one does not take part in, with an entry of another one', async () => {
    await db.sql(`DELETE FROM retro_participants WHERE retro_id = '${CUR}' AND user_id = '${MEMBER}'`)
    const vote = { retro_id: CUR, card_id: CARD, participant_id: await entry(MEMBER, NEXT) }
    expect((await api(db, MEMBER).from('retro_votes').insert(vote)).error?.code).toBe('42501')
    expect(await votes()).toEqual([])
  })
  it('a vote with the entry of somebody else', async () => {
    expect((await cast({ participant_id: await entry(MOD) })).error?.code).toBe('42501')
  })
  it.each(['lobby', 'review', 'write', 'group', 'discuss', 'summary'])('neither a new vote nor taking one back in the phase "%s"', async (phase) => {
    expect((await cast()).error).toBeNull()
    const [{ id }] = await votes()
    await db.patch('retros', CUR, { phase })
    expect((await cast()).error?.message).toBe('Voting is not open right now')
    expect((await takeBack(id)).error?.message).toBe('Voting is not open right now')
    expect(await votes()).toHaveLength(1)
  })
  it('neither a new vote nor taking one back in an archived retro, until it is brought back', async () => {
    expect((await cast()).error).toBeNull()
    const [{ id }] = await votes()
    expect((await direct(MOD, { archived_at: START })).error).toBeNull()
    expect((await cast()).error?.message).toBe('Voting is not open right now')
    expect((await takeBack(id)).error?.message).toBe('Voting is not open right now')
    expect((await direct(MOD, { archived_at: null })).error).toBeNull()
    expect((await takeBack(id)).error).toBeNull()
    expect((await cast()).error).toBeNull()
  })
  it('a vote that arrives while the retro is being archived', async () => {
    const { waited, answer } = await overlapping(MOD, `UPDATE retros SET archived_at = now() WHERE id = '${CUR}'`, () => cast())
    expect([waited, answer.error?.message, await votes()]).toEqual([true, 'Voting is not open right now', []])
  })
  it('a vote that arrives while the end of voting is being saved', async () => {
    const { waited, answer } = await overlapping(MOD, `UPDATE retros SET phase = 'discuss' WHERE id = '${CUR}'`, () => cast())
    expect([waited, answer.error?.code]).toEqual([true, '42501'])
    expect(await votes()).toEqual([])
  })
  it('the other way round: the end of voting waits for a vote that is being saved', async () => {
    const vote = `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${CARD}', '${await entry()}')`
    const { waited, answer } = await overlapping(MEMBER, vote, () => direct(MOD, { phase: 'discuss' }))
    expect([waited, answer.error]).toEqual([true, null])
    expect(await votes()).toHaveLength(1)
  })
  it('votes do not wait for each other', async () => {
    const vote = `INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${CARD}', '${await entry()}')`
    const { waited, answer } = await overlapping(MEMBER, vote, () => cast({}, MOD))
    expect([waited, answer.error]).toEqual([false, null])
  })
  it('the question behind it answers about the caller only, and not at all without signing in', async () => {
    const args = { p_retro_id: CUR, p_card_id: CARD, p_participant_id: await entry() }
    const ask = async (user: string) => (await api(db, user).rpc('voting_is_open', args)).data
    expect([await ask(MEMBER), await ask(MOD), await ask(OUTSIDER)]).toEqual([true, false, false])
    const grants = await db.sql(`SELECT has_function_privilege('anon', 'public.voting_is_open(uuid, uuid, uuid)', 'EXECUTE') AS anon`)
    expect(grants).toEqual([{ anon: false }])
  })
})

describe('refused: another moderator for a retro that is over', () => {
  const OVER = 'This retro is finished or archived'
  const handOver = (to = MEMBER, by = MOD) => rpc(by, 'transfer_moderator', { p_new_user_id: to })
  it.each([['finished', { phase: 'summary' }], ['archived', { archived_at: START }], ['both', { phase: 'summary', archived_at: START }]])('%s', async (_what, values) => {
    await db.patch('retros', CUR, values)
    expect((await rpc(MEMBER, 'claim_moderator')).error?.message).toBe(OVER)
    expect((await handOver()).error?.message).toBe(OVER)
    expect((await handOver(MEMBER, MEMBER)).error?.message).toBe('Not authorized')
    expect((await rpc(MOD, 'claim_moderator')).error).toBeNull() // already is, nothing changes
    expect((await row()).moderator_id).toBe(MOD)
  })
  it.each([
    ['claim', 'finished', `phase = 'summary'`], ['claim', 'archived', 'archived_at = now()'],
    ['handover', 'finished', `phase = 'summary'`], ['handover', 'archived', 'archived_at = now()'],
  ])('also when a %s waits while the retro is being %s', async (what, _how, change) => {
    await db.patch('retros', CUR, { phase: 'discuss' })
    const { waited, answer } = await overlapping(MOD, `UPDATE retros SET ${change} WHERE id = '${CUR}'`, () => what === 'claim' ? rpc(MEMBER, 'claim_moderator') : handOver())
    expect([waited, answer.error?.message, (await row()).moderator_id]).toEqual([true, OVER, MOD])
  })
  it('brought back, it can be handed over and taken over again', async () => {
    await db.patch('retros', CUR, { archived_at: START })
    expect((await direct(MOD, { archived_at: null })).error).toBeNull()
    expect((await handOver()).error).toBeNull()
    expect((await rpc(MOD, 'claim_moderator')).error).toBeNull()
    expect((await row()).moderator_id).toBe(MOD)
  })
  it.each(['lobby', 'review', 'write', 'group', 'vote', 'discuss'])('works in the phase "%s", only by the moderator and only to somebody who takes part', async (phase) => {
    await db.patch('retros', CUR, { phase })
    expect((await handOver(OUTSIDER)).error?.message).toBe('User is not a retro participant')
    expect((await handOver(MEMBER, MEMBER)).error?.message).toBe('Not authorized')
    expect((await row()).moderator_id).toBe(MOD)
    expect((await handOver()).error).toBeNull()
    expect((await handOver()).error?.message).toBe('Not authorized') // the former moderator
    expect((await row()).moderator_id).toBe(MEMBER)
  })
  it('a member of the team who has not joined the retro cannot get the role', async () => {
    await db.sql(`DELETE FROM retro_participants WHERE retro_id = '${CUR}' AND user_id = '${MEMBER}'`)
    expect((await handOver()).error?.message).toBe('User is not a retro participant')
  })
  it('handed to somebody who is not there, the retro is not stuck: anybody who takes part can take the role', async () => {
    await rpc(MOD, 'touch_participant')
    expect((await handOver()).error).toBeNull() // MEMBER has no sign of life
    expect((await rpc(MOD, 'claim_moderator')).error).toBeNull()
    await rpc(MEMBER, 'touch_participant')
    expect((await handOver()).error).toBeNull() // now MEMBER is there
    expect((await rpc(MOD, 'claim_moderator')).error?.message).toBe('A moderator is already active')
  })
})

describe('everything else works as before', () => {
  // The version that is live has the same server actions as this one; the other is from before 059.
  const versions = OLD ? ['this version', 'the version from before 059'] : ['this version']
  it.each(versions)('a whole retro without a review, there and back: %s', async (version) => {
    const app = version === 'this version' ? { ...retroActions, ...voteActions(() => db) } : {
      ...(await import(/* @vite-ignore */ `${OLD}/src/app/actions/retro.ts`)), ...(await import(/* @vite-ignore */ `${OLD}/src/app/actions/vote.ts`)),
    } as typeof retroActions & ReturnType<typeof voteActions>
    if (version !== 'this version') { // 070 shuts it out: it reads the texts of cards from the table
      const full = db
      h.db = db = await createReviewDb('review_069')
      onTestFinished(async () => { const old = db; h.db = db = full; await old.pool.end() })
      await prepare()
    }
    await db.sql(`UPDATE action_items SET completed = true WHERE retro_id = '${PREV}'`)
    await db.patch('retros', CUR, { phase: 'lobby', config: settings, phase_started_at: null })
    const phase = async () => (await row()).phase
    const forward = async () => { db.user = MOD; expect(await app.advancePhase(CUR, (await phase()) as Phase)).toMatchObject({ success: true }) }
    const back = async () => { db.user = MOD; expect(await app.goToPreviousPhase(CUR, (await phase()) as Phase)).toMatchObject({ success: true }) }

    await forward() // write
    expect(await app.adjustPhaseTimer(CUR, 5)).toEqual({ success: true })
    expect(await app.goToPreviousPhase(CUR, 'write')).toHaveProperty('error') // no review to go back to
    await forward(); await back(); await forward(); await forward() // group, write, group, vote
    expect(await phase()).toBe('vote')
    expect(await app.adjustPhaseTimer(CUR, 3)).toEqual({ success: true })

    db.user = MEMBER
    const given = [await app.createVote(CUR, CARD), await app.createVote(CUR, CARD), await app.createVote(CUR, CARD)]
    expect(given.map((g) => g.error)).toEqual([undefined, undefined, undefined])
    expect((await app.createVote(CUR, CARD)).error).toMatch(/Vote limit exceeded \(limit: 3\)/)
    expect(await app.removeVote((given[0].vote as { id: string }).id)).toEqual({ success: true })
    expect((await app.createVote(CUR, CARD)).error).toBeUndefined()
    db.user = MOD
    await app.removeVote((given[1].vote as { id: string }).id) // somebody else's: it stays
    expect(await votes()).toHaveLength(3)

    await forward() // discuss
    expect(await app.setDiscussionCard(CUR, CARD)).toEqual({ success: true })
    await back(); expect(await phase()).toBe('vote')
    db.user = MEMBER
    expect(await app.removeVote((given[1].vote as { id: string }).id)).toEqual({ success: true })
    await forward()
    expect(await app.setDiscussionCard(CUR, null)).toEqual({ success: true })
    await forward()
    expect(await phase()).toBe('summary')
    db.user = MEMBER
    expect((await app.createVote(CUR, CARD)).error).toBe('Voting is not open right now')
    db.user = MOD
    expect(await app.goToPreviousPhase(CUR, 'summary')).toEqual({ error: 'No previous phase' })
    expect(await app.archiveRetro(CUR)).toEqual({})
    expect((await row()).archived_at).not.toBeNull()
    expect(await app.unarchiveRetro(CUR)).toEqual({})
    expect(await votes()).toHaveLength(2)
  })

  it('a whole retro with a review, decided item by item, with a handover on the way', async () => {
    const { advancePhase, goToPreviousPhase, resolvePreviousActionItem, transferModerator, archiveRetro, adjustPhaseTimer } = retroActions
    await db.seed('retro_participants', [MOD, MEMBER].map((user_id) => ({ retro_id: OPEN, user_id })))
    await db.patch('retros', CUR, { config: settings }) // no other retro has decided them
    db.user = MOD
    expect(await advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
    expect(await advancePhase(OPEN, 'review')).toEqual({ error: 'Review all action items before continuing' })
    expect((await direct(MOD, { phase: 'write' }, OPEN)).error?.message).toMatch(/Review all action items/)
    expect(await resolvePreviousActionItem(OPEN, A, 'done')).toMatchObject({ success: true })
    expect(await resolvePreviousActionItem(OPEN, B, 'carried')).toMatchObject({ success: true })
    expect(await transferModerator(OPEN, MEMBER)).toEqual({ success: true })
    expect(await resolvePreviousActionItem(OPEN, C, 'dropped')).toHaveProperty('error')
    db.user = MEMBER
    expect(await resolvePreviousActionItem(OPEN, C, 'dropped')).toMatchObject({ success: true })
    expect(await advancePhase(OPEN, 'review')).toEqual({ success: true, nextPhase: 'write' })
    expect(await adjustPhaseTimer(OPEN, 5)).toEqual({ success: true })
    expect(await goToPreviousPhase(OPEN, 'write')).toEqual({ success: true, previousPhase: 'review' })
    expect(await advancePhase(OPEN, 'review')).toEqual({ success: true, nextPhase: 'write' })
    expect(await archiveRetro(OPEN)).toEqual({ error: 'Not authorized' })
    db.user = MOD
    expect(await advancePhase(OPEN, 'write')).toEqual({ error: 'Not authorized' })
    expect(await archiveRetro(OPEN)).toEqual({}) // the creator, though MEMBER moderates
  })

  it('a participant takes over from a moderator who left, and then leads', async () => {
    expect((await rpc(MEMBER, 'claim_moderator')).error).toBeNull()
    db.user = MEMBER
    expect(await retroActions.advancePhase(CUR, 'write')).toEqual({ success: true, nextPhase: 'group' })
    db.user = MOD
    expect(await retroActions.advancePhase(CUR, 'group')).toEqual({ error: 'Not authorized' })
  })

  it('somebody who takes part without being in the team cannot vote; in a retro without a team they can', async () => {
    await db.seed('retro_participants', [{ retro_id: CUR, user_id: OUTSIDER }])
    await db.patch('retros', CUR, { phase: 'vote' })
    expect((await cast({}, OUTSIDER)).error?.code).toBe('42501') // since 074
    await db.patch('retros', CUR, { team_id: null })
    expect((await cast({}, OUTSIDER)).error).toBeNull()
    expect((await takeBack((await votes())[0].id, OUTSIDER)).error).toBeNull()
    expect(await votes()).toEqual([])
  })

  it('what the database does by itself is not a request: cards take their votes along, and what a member did stays', async () => {
    await db.patch('retros', CUR, { phase: 'vote' })
    for (const user of [MOD, MEMBER]) expect((await cast({}, user)).error).toBeNull()
    await db.patch('retros', CUR, { phase: 'summary', current_discussion_card_id: CARD })
    expect((await api(db, MEMBER).from('team_members').delete().eq('user_id', MEMBER)).error).toBeNull()
    expect(await votes()).toHaveLength(2) // since 074; before, the entry of the member went, and with it the vote
    expect((await api(db, MOD).from('retro_cards').delete().eq('id', CARD)).error).toBeNull()
    if ((await db.rows('retro_cards')).some((c) => c.id === CARD)) await db.remove('retro_cards', CARD)
    expect([await votes(), (await row()).current_discussion_card_id]).toEqual([[], null])
    await db.patch('retros', NEXT, { created_by: MOD })
    await db.sql(`DELETE FROM retro_participants WHERE user_id = '${MEMBER}'; DELETE FROM public.users WHERE id = '${MEMBER}'`)
    expect(await row(NEXT)).toMatchObject({ phase: 'review', moderator_id: null })
  })

  it('an administrator can still correct anything by hand', async () => {
    await db.patch('retros', CUR, { phase: 'summary' })
    await db.patch('retros', CUR, { phase: 'write', moderator_id: MEMBER, name: 'corrected' })
    await db.sql(`INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${CARD}', '${await entry()}')`)
    expect([(await row()).name, (await votes()).length]).toEqual(['corrected', 1])
  })
})

describe('applying, repeating and undoing it', () => {
  // 074 builds on 068 and replaces some of its functions: it has to be undone first, and is not here.
  let latest: PgReviewDb
  beforeAll(async () => { latest = db; h.db = db = await createReviewDb('review_073') })
  afterAll(async () => { const old = db; h.db = db = latest; await old.pool.end() })
  type Session = { query: (text: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> }
  async function inTransaction(fn: (c: Session) => Promise<void>, name = 'review_073') {
    const other = name === 'review_073' ? db : await createReviewDb(name)
    const c = await other.pool.connect()
    try { await c.query('BEGIN'); await fn(c) } finally {
      await c.query('ROLLBACK'); c.release()
      if (other !== db) await other.pool.end()
    }
  }
  /** Every row of every table, and every definition that the files could touch. */
  const data = async (c: Session) => (await c.query(`
    SELECT x.t, x.rows FROM (VALUES ('retros'), ('retro_votes'), ('retro_cards'), ('retro_groups'), ('retro_participants'), ('retro_presence'),
      ('action_items'), ('teams'), ('team_members'), ('users'), ('invite_links'), ('retro_templates')) AS n(t)
    CROSS JOIN LATERAL (SELECT n.t, query_to_xml(format('SELECT * FROM public.%I ORDER BY 1, 2', n.t), true, true, '')::text AS rows) x`)).rows
  const catalog = async (c: Session) => (await c.query(`
    SELECT 'function ' || p.oid::regprocedure AS what, pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') AS is FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
    UNION ALL SELECT 'trigger ' || tgrelid::regclass || tgname, pg_get_triggerdef(oid) || tgenabled::text FROM pg_trigger WHERE NOT tgisinternal
    UNION ALL SELECT 'policy ' || tablename || policyname, concat_ws('|', permissive, roles, cmd, qual, with_check) FROM pg_policies
    UNION ALL SELECT 'table ' || oid::regclass, coalesce(relacl::text, '') || relrowsecurity::text FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r'
    ORDER BY 1`)).rows
  const seedHistory = async () => {
    await db.patch('retros', CUR, { phase: 'vote' })
    await cast(); await cast({}, MOD)
    await db.patch('retros', CUR, { phase: 'summary', current_discussion_card_id: CARD, archived_at: START })
    await db.patch('retros', NEXT, { phase: 'discuss', moderator_id: null, phase_started_at: START })
    // What was possible before: a vote for a card of another retro, and more votes than allowed.
    await db.sql(`INSERT INTO retro_votes (retro_id, card_id, participant_id) VALUES ('${CUR}', '${OTHER_CARD}', '${await entry()}')`)
    await rpc(MOD, 'touch_participant')
  }
  const preflight = async (c: Session) =>
    Object.fromEntries((await c.query(PREFLIGHT)).rows.filter((r) => r.status !== 'ok').map((r) => [r.check_id, r.status]))

  it('undo restores exactly what was there, repeating changes nothing, and no row is touched by any of it', async () => {
    await seedHistory()
    await inTransaction(async (c) => {
      const [rows, applied] = [await data(c), await catalog(c)]
      expect(JSON.stringify(rows).length).toBeGreaterThan(2000)
      await c.query(inside(UNDO))
      const without = await catalog(c)
      const names = (from: typeof without, other: typeof without) =>
        from.filter((x) => other.find((y) => y.what === x.what)?.is !== x.is).map((x) => x.what)
      expect(names(applied, without)).toEqual([
        'function claim_moderator(uuid)', 'function guard_retro_changes()', 'function guard_votes()', 'function transfer_moderator(uuid,uuid)',
        'function voting_is_open(uuid,uuid,uuid)', 'trigger retro_votesa_guard_votes', 'trigger retrosguard_retro_changes'])
      expect(names(without, applied)).toEqual(['function claim_moderator(uuid)', 'function transfer_moderator(uuid,uuid)'])
      await c.query(inside(UNDO))
      expect(await catalog(c)).toEqual(without)
      await c.query(inside(M068))
      expect(await catalog(c)).toEqual(applied)
      await c.query(inside(M068))
      expect(await catalog(c)).toEqual(applied)
      expect(await data(c)).toEqual(rows)
    })
  })
  it.each(['claim_moderator(uuid)', 'transfer_moderator(uuid, uuid)'])('%s after undoing is the one that 058 created', (fn) => inTransaction(async (c) => {
    const text = `SELECT pg_get_functiondef(oid) || proacl::text AS f FROM pg_proc WHERE oid = 'public.${fn}'::regprocedure`
    await c.query(inside(UNDO))
    const undone = (await c.query(text)).rows[0].f
    const { pool } = await createReviewDb('review_058')
    const [{ f }] = (await pool.query(text)).rows
    await pool.end()
    const lines = (text: unknown) => String(text).replace(/\r/g, '') // a checkout may have other line ends
    expect(lines(undone)).toBe(lines(f))
  }))
  it('undone, everything that 068 refuses is possible again', () => inTransaction(async (c) => {
    await c.query(inside(UNDO))
    await c.query(`SELECT set_config('request.jwt.claims', '{"sub":"${MEMBER}"}', true)`)
    await c.query('SET LOCAL ROLE authenticated')
    await c.query(`UPDATE retros SET phase_started_at = now(), config = config || '{"voteLimit": 99}' WHERE id = '${CUR}'`)
    await c.query(`INSERT INTO retro_votes (retro_id, card_id, participant_id) SELECT '${CUR}', '${CARD}', id FROM retro_participants WHERE retro_id = '${CUR}' AND user_id = '${MEMBER}'`)
    await c.query('RESET ROLE')
    expect((await c.query(`SELECT config ->> 'voteLimit' AS n FROM retros WHERE id = '${CUR}'`)).rows).toEqual([{ n: '99' }])
  }))
  it('stops without changing anything where the guards of 062 are missing', () => inTransaction(async (c) => {
    const before = await catalog(c)
    await c.query('SAVEPOINT s')
    await expect(c.query(inside(M068))).rejects.toThrow(/Nothing was changed/)
    await c.query('ROLLBACK TO s')
    expect(await catalog(c)).toEqual(before)
  }, 'review_060'))
  it.each([
    ['a guard is switched off', 'ALTER TABLE retros DISABLE TRIGGER guard_moderator_id'],
    ['the trigger that counts the votes is missing', 'DROP TRIGGER enforce_vote_limit ON retro_votes'],
    ['a guard has the function of another one', 'DROP TRIGGER guard_action_review ON retros; CREATE TRIGGER guard_action_review BEFORE INSERT OR UPDATE ON retros FOR EACH ROW EXECUTE FUNCTION guard_moderator_id()'],
  ])('also stops when %s', (_what, change) => inTransaction(async (c) => {
    await c.query(inside(UNDO)); await c.query(change)
    await expect(c.query(inside(M068))).rejects.toThrow(/Nothing was changed/)
  }))
  it.each([['068', M068], ['the undo', UNDO]])('%s gives up after 5 seconds behind an open change, and changes nothing', async (_what, file) => {
    const [c, other] = [await db.pool.connect(), await db.pool.connect()]
    try {
      const before = await catalog(c)
      await other.query(`BEGIN; UPDATE retros SET name = 'busy' WHERE id = '${CUR}'`)
      await expect(c.query(file)).rejects.toThrow(/lock timeout/)
      await c.query('ROLLBACK')
      await other.query('ROLLBACK')
      expect(await catalog(c)).toEqual(before)
    } finally { c.release(); other.release() }
  })

  describe('the preflight', () => {
    it('says GO before 068, IN PLACE after it, and GO again after undoing it', async () => {
      await inTransaction(async (c) => {
        expect(await preflight(c)).toEqual({ 'Q-00': 'IN PLACE', 'Q-05': 'complete' })
        await c.query(inside(UNDO))
        expect(await preflight(c)).toEqual({ 'Q-00': 'GO', 'Q-05': 'not there' })
      })
    })
    it('changes nothing: it runs in a read-only transaction', () => inTransaction(async (c) => {
      await c.query('SET TRANSACTION READ ONLY')
      expect((await c.query(PREFLIGHT)).rows).toHaveLength(16)
    }))
    it('says WAIT while a retro votes: moved lately, or somebody is there although it is old', async () => {
      await db.sql(`UPDATE retros SET phase = 'vote', phase_started_at = now() - interval '3 days' WHERE id = '${NEXT}'`)
      const answer = async () => {
        let found: Record<string, unknown> = {}
        await inTransaction(async (c) => { await c.query(inside(UNDO)); found = await preflight(c) })
        return [found['Q-00'], found['Q-10']]
      }
      expect(await answer()).toEqual(['GO', undefined])
      await api(db, MEMBER).rpc('touch_participant', { p_retro_id: NEXT })
      expect(await answer()).toEqual(['WAIT', 'wait'])
      await db.sql('DELETE FROM retro_presence')
      await db.sql(`UPDATE retros SET phase_started_at = now() WHERE id = '${NEXT}'`)
      expect(await answer()).toEqual(['WAIT', 'wait'])
      await db.patch('retros', NEXT, { archived_at: START })
      expect(await answer()).toEqual(['GO', undefined])
    })
    it('counts old votes that do not fit and says LOOK; more votes than allowed are only mentioned', async () => {
      await seedHistory()
      await db.patch('retros', CUR, { config: { ...settings, voteLimit: 1 } }) // MEMBER has two votes there
      await inTransaction(async (c) => {
        await c.query(inside(UNDO))
        expect(await preflight(c)).toEqual({ 'Q-00': 'LOOK', 'Q-05': 'not there', 'Q-12': 'unexpected' })
        expect((await c.query(PREFLIGHT)).rows.find((r) => r.check_id === 'Q-13')).toMatchObject({ rows: '1', details: [await entry()] })
      })
    })
    const REVIEW_TRIGGER = (options: string, fn = 'guard_action_review') =>
      `DROP TRIGGER guard_action_review ON retros; CREATE TRIGGER guard_action_review ${options} EXECUTE FUNCTION ${fn}()`
    it.each([
      // table and columns
      ['a table is missing', 'DROP TABLE retro_presence CASCADE', { 'Q-02': 'missing', 'Q-10': 'unknown' }],
      ['the votes are missing', 'DROP TABLE retro_votes CASCADE', { 'Q-02': 'missing', 'Q-04': 'missing', 'Q-12': 'unknown' }],
      ['a column is missing', 'ALTER TABLE retros DROP COLUMN archived_at CASCADE', { 'Q-02': 'missing' }],
      ['a column has another type', 'ALTER TABLE retro_presence ALTER COLUMN last_seen_at TYPE timestamp', { 'Q-02': 'unexpected' }],
      ['row level security is off', 'ALTER TABLE retro_votes DISABLE ROW LEVEL SECURITY', { 'Q-02': 'unexpected' }],
      // what 068 relies on
      ['a trigger is switched off', 'ALTER TABLE retros DISABLE TRIGGER guard_action_review', { 'Q-04': 'switched off' }],
      ['a trigger is missing', 'DROP TRIGGER enforce_vote_limit ON retro_votes', { 'Q-04': 'missing' }],
      ['a trigger runs another function', REVIEW_TRIGGER('BEFORE INSERT OR UPDATE ON retros FOR EACH ROW', 'guard_moderator_id'), { 'Q-04': 'unexpected' }],
      ['a trigger sees only a part of the changes', REVIEW_TRIGGER('BEFORE UPDATE ON retros FOR EACH ROW'), { 'Q-04': 'unexpected' }],
      ['a trigger has a condition', REVIEW_TRIGGER('BEFORE INSERT OR UPDATE ON retros FOR EACH ROW WHEN (NEW.phase IS NULL)'), { 'Q-04': 'unexpected' }],
      ['a trigger watches one column', REVIEW_TRIGGER('BEFORE INSERT OR UPDATE OF phase ON retros FOR EACH ROW'), { 'Q-04': 'unexpected' }],
      ['a function has another body', 'CREATE OR REPLACE FUNCTION check_vote_limit() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN RETURN NEW; END $$', { 'Q-03': 'unexpected' }],
      ['a function has other rights', 'ALTER FUNCTION guard_moderator_id() SECURITY DEFINER', { 'Q-03': 'unexpected' }],
      ['a function is missing', 'DROP FUNCTION check_vote_limit() CASCADE', { 'Q-03': 'missing', 'Q-04': 'missing' }],
      // 068 itself
      ['a function that 068 replaces is missing', 'DROP FUNCTION transfer_moderator(uuid, uuid)', { 'Q-05': 'missing' }],
      ['a function that 068 replaces was changed by hand', 'CREATE OR REPLACE FUNCTION claim_moderator(p_retro_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ SELECT $$', { 'Q-05': 'unexpected' }],
      ['there is a second one with other arguments', 'CREATE FUNCTION claim_moderator(p_retro_id text) RETURNS void LANGUAGE sql AS $$ SELECT $$', { 'Q-05': 'unexpected' }],
      ['something else has a name of 068', 'CREATE FUNCTION guard_votes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$', { 'Q-05': 'unexpected' }],
      ['one part of 068 is there', M068.slice(M068.indexOf('CREATE OR REPLACE FUNCTION public.guard_retro_changes'), M068.indexOf('CREATE OR REPLACE TRIGGER guard_retro_changes')), { 'Q-05': 'partial' }],
    ])('says STOP when %s', (_what, change, found) => inTransaction(async (c) => {
      await c.query(inside(UNDO)); await c.query(change)
      expect(await preflight(c)).toMatchObject({ 'Q-00': 'STOP', ...found })
    }))
    it.each([
      ['a part is gone', 'DROP TRIGGER a_guard_votes ON retro_votes', 'partial'],
      ['a part is switched off', 'ALTER TABLE retros DISABLE TRIGGER guard_retro_changes', 'unexpected'],
      ['the undo stopped halfway', 'DROP TRIGGER a_guard_votes ON retro_votes; DROP TRIGGER guard_retro_changes ON retros', 'partial'],
      ['a function was changed by hand', 'CREATE OR REPLACE FUNCTION guard_votes() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$', 'unexpected'],
    ])('says STOP, not IN PLACE, when after 068 %s, and lists the parts', (_what, change, status) => inTransaction(async (c) => {
      await c.query(change)
      expect(await preflight(c)).toMatchObject({ 'Q-00': 'STOP', 'Q-05': status })
      expect((await c.query(PREFLIGHT)).rows.find((r) => r.check_id === 'Q-05')!.details).toHaveLength(7)
    }))
    it.each([
      ['there is an unknown trigger', 'CREATE TRIGGER mine BEFORE UPDATE ON retro_votes FOR EACH ROW EXECUTE FUNCTION suppress_redundant_updates_trigger()', 'Q-07'],
      ['votes can be edited', 'CREATE POLICY edit ON retro_votes FOR UPDATE USING (true)', 'Q-08'],
      ['a phase is unknown', `ALTER TABLE retros DROP CONSTRAINT IF EXISTS retros_phase_check; UPDATE retros SET phase = 'other' WHERE id = '${NEXT}'`, 'Q-11'],
    ])('says LOOK when %s', (_what, change, id) => inTransaction(async (c) => {
      await c.query(inside(UNDO)); await c.query(change)
      expect(await preflight(c)).toEqual({ 'Q-00': 'LOOK', 'Q-05': 'not there', [id]: 'unexpected' })
    }))
    it('line ends of the pasted file do not matter', () => inTransaction(async (c) => {
      await c.query(inside(UNDO).replace(/\r?\n/g, '\r\n'))
      expect((await preflight(c))['Q-00']).toBe('GO')
      await c.query(inside(M068).replace(/\r?\n/g, '\r\n'))
      expect((await preflight(c))['Q-00']).toBe('IN PLACE')
    }))
  })
  it('a review in progress survives undoing and applying it', () => inTransaction(async (c) => {
    await c.query(inside(UNDO)); await c.query(inside(M068))
    expect((await c.query(`SELECT config FROM retros WHERE id = '${NEXT}'`)).rows[0].config).toEqual(pending())
    expect((await c.query(`SELECT count(*)::int AS n FROM team_members WHERE team_id = '${TEAM}'`)).rows).toEqual([{ n: 2 }])
  }))
})
