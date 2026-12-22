/**
 * The application from before 059 and the current one on the same database:
 * during a deployment, after a rollback, and after deploying again.
 *
 * OLD_APP_DIR holds the old source, inside this checkout so that its imports
 * resolve (docs/database-readiness.md, section 11). Its server actions are the
 * real ones; without the variable these tests are skipped.
 */
import fs from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as retroActions from '@/app/actions/retro'
import * as teamActions from '@/app/actions/team'
import {
  A, actionOf, api, B, C, CUR, everything, FOREIGN, MEMBER, MOD, NEXT, OPEN, OTHER_TEAM, pending, PREV, reset, resolver, retro, review, statusOf,
  successorsOf, UNFINISHED, X,
} from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as PgReviewDb).client() }))
vi.mock('@/lib/ratelimit', () => ({ inviteRatelimit: { limit: async () => ({ success: true }) } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const OLD = process.env.OLD_APP_DIR
const script = (name: string) => fs.readFileSync(`supabase/operations/${name}_action_review.sql`, 'utf8')
const M060 = fs.readFileSync('supabase/migrations/060_backfill_action_item_resolution.sql', 'utf8')
const DECISIONS = ['done', 'carried', 'dropped'] as const
type Decision = (typeof DECISIONS)[number]
const [LATER, FIRST] = ['00000000-0000-4000-8000-000000000330', '00000000-0000-4000-8000-000000000331']

describe.skipIf(!OLD)('old and new application', () => {
  let db: PgReviewDb
  let old: typeof retroActions & typeof teamActions
  const app = { ...retroActions, ...teamActions }
  const resolve = resolver(() => db)
  const pause = () => db.sql(script('pause'))
  const resume = () => db.sql(script('resume'))
  const phaseOf = async (id: string) => (await db.rows('retros')).find((r) => r.id === id)!.phase
  const resolutions = async () => (await db.rows('action_items')).map((a) => [a.id, a.completed, a.resolution, a.carried_over_from])
  /** Outcome and review never contradict each other, and nothing was carried twice. */
  const consistent = async (item: string) => {
    const action = (await actionOf(db, item))!
    const copies = await successorsOf(db, item)
    expect(copies.length).toBe(action.resolution === 'carried' ? 1 : 0)
    if (action.resolution) expect(action.completed).toBe(action.resolution === 'done')
    return action
  }

  beforeAll(async () => {
    h.db = db = await createReviewDb('review_ops')
    old = { ...(await import(/* @vite-ignore */ `${OLD}/src/app/actions/retro.ts`)), ...(await import(/* @vite-ignore */ `${OLD}/src/app/actions/team.ts`)) }
  })
  beforeEach(async () => { await resume(); await reset(db) })
  afterAll(async () => { await resume(); await db.pool.end() })

  it('really runs the old code: it does not know the function of 059', () => {
    expect(String(old.resolvePreviousActionItem)).not.toContain('resolve_previous_action_item')
    expect(String(app.resolvePreviousActionItem)).toContain('resolve_previous_action_item')
  })

  describe('an old instance is still running after 062', () => {
    it.each(DECISIONS.flatMap((first) => DECISIONS.map((second) => [first, second] as const)))(
      'new "%s", then old "%s" based on an earlier read: the first one stands', async (first, second) => {
        db.before({ op: 'write' }, async () => void (await resolve(A, first)))
        const answer = await old.resolvePreviousActionItem(CUR, A, second)
        // "dropped" again writes what is already there, so there is nothing to refuse.
        expect(answer).toMatchObject(first === 'dropped' && second === 'dropped' ? { success: true } : { error: expect.any(String) })
        expect((await consistent(A)).resolution).toBe(first)
        expect(await statusOf(db, A)).toBe(first)
      })
    it.each(DECISIONS)('old "%s" is refused, and changes nothing at all', async (decision) => {
      const before = await everything(db)
      expect(await old.resolvePreviousActionItem(CUR, A, decision)).toMatchObject({ error: expect.any(String) })
      expect(await everything(db)).toEqual(before)
    })
    it.each(DECISIONS)('old "done" after a new "%s" that it has not seen changes nothing', async (first) => {
      let decided: unknown
      db.before({ op: 'update', table: 'action_items' }, async () => { await resolve(A, first); decided = await everything(db) })
      expect(await old.resolvePreviousActionItem(CUR, A, 'done')).toMatchObject({ error: expect.any(String) })
      expect(await everything(db)).toEqual(decided)
    })
    it('others can still complete an action on the team page, and the review follows', async () => {
      await db.patch('retros', NEXT, { phase: 'write' })
      expect((await api(db, MEMBER).from('action_items').update({ completed: true }).eq('id', A).select('id')).data).toHaveLength(1)
      expect((await resolve(A, 'carried')).data).toMatchObject({ status: 'done', conflict: true })
    })
    it('the moderator is told to decide it in the review', async () => {
      db.user = MOD
      expect(await app.toggleActionItem(A, true)).toMatchObject({ error: expect.stringMatching(/review you are moderating/) })
      expect(await actionOf(db, A)).toMatchObject({ completed: false })
      await resolve(A, 'dropped'); await resolve(B, 'dropped'); await resolve(C, 'dropped')
      expect(await app.toggleActionItem(UNFINISHED, true)).toEqual({ success: true })
    })
    it('old and new decisions at the same moment, 15 rounds', async () => {
      for (let i = 0; i < 15; i++) {
        await reset(db)
        const pick = (n: number): Decision => DECISIONS[(i + n) % 3]
        const results = await Promise.all([A, B, C].flatMap((item, n) => [
          old.resolvePreviousActionItem(CUR, item, pick(n)), app.resolvePreviousActionItem(CUR, item, pick(n + 1)),
        ]))
        for (const [n, item] of [A, B, C].entries()) {
          expect(results[n * 2]).toMatchObject({ error: expect.any(String) })
          expect(await statusOf(db, item)).toBe((await consistent(item)).resolution)
        }
      }
    })
    it('it cannot offer actions that are already resolved', async () => {
      await resolve(A, 'dropped')
      const before = await everything(db)
      expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.any(String) })
      expect(await everything(db)).toEqual(before)
    })
  })

  describe('reviews are paused', () => {
    it.each(['old', 'new'])('the %s application: a retro with something to review waits in the lobby, the others start', async (version) => {
      const version_ = version === 'old' ? old : app
      await resolve(A, 'dropped')
      await pause()
      const before = await everything(db)
      expect(await version_.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/paused.*waits in the lobby.*try again later/i) })
      for (const phase of ['write', 'group', 'summary'])
        expect((await api(db).from('retros').update({ phase }).eq('id', OPEN)).error?.message).toMatch(/paused/)
      expect(await everything(db)).toEqual(before)

      // Only resolved actions left. The old application would list them again.
      await resume(); await resolve(B, 'carried'); await resolve(C, 'done'); await pause()
      const decided = await resolutions()
      expect(await version_.advancePhase(OPEN, 'lobby')).toMatchObject({ success: true })
      expect(await phaseOf(OPEN)).toBe('write')
      expect(await statusOf(db, B, OPEN).catch(() => 'no review')).toBe('no review')
      expect(await resolutions()).toEqual(decided)
    })
    it('a retro that waited starts its review after the pause, with everything', async () => {
      await pause()
      expect(await app.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.any(String) })
      await resume()
      expect(await app.advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
      expect([await statusOf(db, A, OPEN), await statusOf(db, B, OPEN), await statusOf(db, C, OPEN)]).toEqual(['pending', 'pending', 'pending'])
    })
    it.each(['old', 'new'].flatMap((v) => DECISIONS.map((d) => [v, d] as const)))('%s "%s" is refused, and changes nothing at all', async (version, decision) => {
      await resolve(B, 'dropped')
      await pause()
      const before = await everything(db)
      for (const item of [A, B])
        expect(await (version === 'old' ? old : app).resolvePreviousActionItem(CUR, item, decision))
          .toMatchObject(version === 'new' && item === B && decision === 'dropped' ? { success: true } : { error: expect.any(String) })
      expect(await everything(db)).toEqual(before)
    })
    it('a new decision is not mistaken for an old one that is finishing', async () => {
      await db.patch('action_items', A, { completed: true })
      await pause()
      const before = await everything(db)
      for (const item of [A, B]) for (const decision of DECISIONS) expect((await resolve(item, decision)).error?.message).toMatch(/paused/)
      expect(await everything(db)).toEqual(before)
    })
    it('completing on the team page: not what a running review lists, whoever asks; everything else yes', async () => {
      await db.seed('action_items', [{ id: LATER, retro_id: PREV, content: 'not under review' }])
      await pause()
      const tick = (item: string, user: string) => api(db, user).from('action_items').update({ completed: true }).eq('id', item).select('id')
      for (const user of [MOD, MEMBER]) expect((await tick(A, user)).error?.message).toMatch(/paused/)
      expect((await tick(LATER, MEMBER)).data).toHaveLength(1)
      expect((await api(db).from('action_items').update({ due_date: '2026-09-09' }).eq('id', A).select('id')).data).toHaveLength(1)
    })
    it('nothing goes around it: direct writes, new retros, going back to a review', async () => {
      await db.patch('retros', OPEN, { phase: 'write', config: pending() })
      await pause()
      const before = await everything(db)
      for (const request of [
        api(db).from('retros').update({ phase: 'review' }).eq('id', OPEN),
        api(db).from('retros').update({ config: review({ [A]: 'done' }) }).eq('id', CUR),
        api(db).from('action_items').insert({ retro_id: CUR, content: 'x', carried_over_from: A }),
        api(db).from('action_items').update({ carried_over_from: B }).eq('id', A),
      ]) expect((await request).error).not.toBeNull()
      expect((await resolve(A, 'done')).error?.message).toMatch(/paused/)
      expect(await everything(db)).toEqual(before)
    })
    it('waits for a decision that is being saved, without a deadlock', async () => {
      const other = await db.pool.connect()
      await other.query('BEGIN')
      await other.query(`SELECT id FROM retros WHERE id = '${CUR}' FOR UPDATE`)
      const decision = resolve(A, 'carried') // waits for the row
      const waiting = async (n: number) => {
        for (let i = 0; i < 100; i++) {
          const [{ blocked }] = await db.sql(`SELECT count(*)::int AS blocked FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)
          if ((blocked as number) >= n) return
          await new Promise((r) => setTimeout(r, 20))
        }
      }
      await waiting(1)
      const paused = pause()
      await new Promise((r) => setTimeout(r, 100))
      await other.query('COMMIT')
      other.release()
      const { error } = await decision
      await paused
      // Either the decision was complete before the pause, or it did not happen at all.
      expect((await consistent(A)).resolution).toBe(error ? null : 'carried')
      expect(await statusOf(db, A)).toBe(error ? 'pending' : 'carried')
      expect((await resolve(B, 'done')).error?.message).toMatch(/paused/)
    })
    it('under load, 10 rounds: every decision is complete or absent', async () => {
      for (let i = 0; i < 10; i++) {
        await resume(); await reset(db)
        const [r1, r2, r3] = await Promise.all([resolve(A, 'carried'), resolve(B, 'dropped'), resolve(C, 'done'), pause()])
        for (const [item, result] of [[A, r1], [B, r2], [C, r3]] as const) {
          expect(result.error?.code).not.toBe('40P01')
          expect((await consistent(item)).resolution).toBe(result.error ? null : result.data!.status)
          expect(await statusOf(db, item)).toBe(result.error ? 'pending' : result.data!.status)
        }
      }
    })
    it('both scripts can be repeated', async () => {
      await pause(); await pause(); await resume(); await resume()
      expect((await resolve(A, 'done')).error).toBeNull()
    })
    it('is not lifted while a guard is missing or off', async () => {
      await pause()
      for (const [breakIt, fixIt] of [
        ['ALTER TABLE retros DISABLE TRIGGER guard_action_review', 'ALTER TABLE retros ENABLE TRIGGER guard_action_review'],
        ['ALTER TRIGGER guard_action_item_resolution ON action_items RENAME TO gone', 'ALTER TRIGGER gone ON action_items RENAME TO guard_action_item_resolution'],
        ['ALTER INDEX action_items_one_successor RENAME TO gone', 'ALTER INDEX gone RENAME TO action_items_one_successor'],
      ]) {
        await db.sql(breakIt)
        await expect(resume()).rejects.toThrow(/Not resumed/)
        await db.sql('ROLLBACK').catch(() => {})
        await db.sql(fixIt)
        expect((await resolve(A, 'done')).error?.message).toMatch(/paused/)
      }
    })
  })

  it('rollback and new deployment: decisions survive, and what was to be reviewed still is', async () => {
    await resolve(A, 'dropped')
    await resolve(B, 'carried')
    const [copy] = await successorsOf(db, B)
    await db.seed('retros', [retro(FIRST, OTHER_TEAM, 'lobby', MOD)])
    await db.seed('team_members', [{ team_id: OTHER_TEAM, user_id: MOD }])

    // Rollback, as documented: pause, then the old application. Nothing is moved on.
    await pause()
    const before = await everything(db)
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/paused/) })
    expect(await old.advancePhase(CUR, 'review')).toMatchObject({ error: expect.any(String) })
    for (const decision of DECISIONS) expect(await old.resolvePreviousActionItem(CUR, C, decision)).toMatchObject({ error: expect.any(String) })
    for (const item of [A, B, C]) expect(await old.toggleActionItem(item, true)).toMatchObject({ error: expect.any(String) })
    expect(await everything(db)).toEqual(before)
    // Work that needs no review goes on: a team without open actions runs a whole retro.
    await db.patch('action_items', X, { completed: true })
    expect(await old.advancePhase(FIRST, 'lobby')).toMatchObject({ success: true })
    expect(await old.adjustPhaseTimer(FIRST, 7)).toEqual({ success: true })
    for (const phase of ['write', 'group', 'vote', 'discuss'] as const) expect(await old.advancePhase(FIRST, phase)).toMatchObject({ success: true })
    expect(await phaseOf(FIRST)).toBe('summary')
    expect(await old.toggleActionItem(copy.id as string, true)).toEqual({ success: true })

    // The new application again.
    const decided = (await resolutions()).filter(([, , resolution]) => resolution)
    await db.sql(M060)
    expect((await resolutions()).filter(([, , resolution]) => resolution)).toEqual(decided)
    await resume()
    // The retro that waited reviews what was left, and the interrupted review goes on.
    expect(await app.advancePhase(OPEN, 'lobby')).toEqual({ success: true, nextPhase: 'review' })
    expect([await statusOf(db, A, OPEN), await statusOf(db, C, OPEN)]).toEqual([undefined, 'pending'])
    expect([await statusOf(db, A), await statusOf(db, B), await statusOf(db, C)]).toEqual(['dropped', 'carried', 'pending'])
    expect(await app.resolvePreviousActionItem(CUR, A, 'carried')).toMatchObject({ error: 'This action item was already marked as dropped' })
    expect(await app.resolvePreviousActionItem(CUR, C, 'carried')).toMatchObject({ success: true })
    expect(await app.advancePhase(CUR, 'review')).toMatchObject({ success: true })
    expect(await app.resolvePreviousActionItem(OPEN, C, 'dropped')).toMatchObject({ error: 'This action item was already marked as carried' })
    expect(await app.advancePhase(OPEN, 'review')).toMatchObject({ success: true })
    for (const item of [A, B, C]) await consistent(item)
  })

  it('a retro that is past its review keeps it: the timer works while paused, going back only afterwards', async () => {
    for (const item of [A, B, C]) await resolve(item, 'dropped')
    expect(await app.advancePhase(CUR, 'review')).toMatchObject({ success: true })
    await pause()
    expect(await old.adjustPhaseTimer(CUR, 7)).toEqual({ success: true })
    for (const version of [old, app]) expect(await version.goToPreviousPhase(CUR, 'write')).toMatchObject({ error: expect.stringMatching(/paused/) })
    await resume()
    expect(await app.goToPreviousPhase(CUR, 'write')).toMatchObject({ success: true })
    expect([await statusOf(db, A), await statusOf(db, B), await statusOf(db, C)]).toEqual(['dropped', 'dropped', 'dropped'])
  })

  it('a long rollback: a team that cannot wait has its decisions recorded by an administrator', async () => {
    await db.patch('retros', CUR, { phase: 'write', config: {} })
    await db.patch('retros', NEXT, { phase: 'write', config: {} })
    await pause()
    expect(await old.toggleActionItem(A, true)).toEqual({ success: true }) // no running review lists it
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/paused/) })
    // The statement of section 10.
    await db.sql(`UPDATE public.action_items SET resolution = 'dropped', completed = ('dropped' = 'done'), resolved_at = now() WHERE id = ANY ('{${B},${C}}') AND resolution IS NULL`)
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ success: true })
    expect(await phaseOf(OPEN)).toBe('write')
    await resume()
    expect(await resolutions()).toEqual(expect.arrayContaining([[A, true, null, null], [B, false, 'dropped', null], [C, false, 'dropped', null]]))
  })

  it('why the guards stay: without them, as first planned, the old application contradicts a decision', async () => {
    await resolve(A, 'dropped')
    await db.sql('ALTER TABLE action_items DISABLE TRIGGER guard_action_item_resolution; ALTER TABLE retros DISABLE TRIGGER guard_action_review')
    try {
      expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ nextPhase: 'review' })
      db.user = MOD
      expect(await old.resolvePreviousActionItem(OPEN, A, 'carried')).toMatchObject({ success: true })
      expect(await actionOf(db, A)).toMatchObject({ resolution: 'dropped' })
      expect(await successorsOf(db, A)).toHaveLength(1)
    } finally {
      await db.sql('ALTER TABLE action_items ENABLE TRIGGER guard_action_item_resolution; ALTER TABLE retros ENABLE TRIGGER guard_action_review')
    }
  })
})

/** A script of supabase/operations on its own connection: a failure rolls all of it back. */
const operate = async (db: PgReviewDb, name: string) => {
  const c = await db.pool.connect()
  try { await c.query(script(name)) } catch (e) { await c.query('ROLLBACK'); throw e } finally { c.release() }
}

/** Step 3 of the rollout: the old application is live, and nothing of 059-062 exists yet. */
describe.skipIf(!OLD)('pausing the old application on the old schema', () => {
  let db: PgReviewDb
  let old: typeof retroActions
  const pause = () => operate(db, 'pause')
  // "If a rollout is abandoned before 059", section 10.
  const unpause = () => db.sql(`DROP TRIGGER IF EXISTS action_review_paused ON public.action_items;
    DROP TRIGGER IF EXISTS action_review_paused ON public.retros;
    DROP FUNCTION IF EXISTS public.action_review_paused(), public.action_item_review_paused();`)
  const isPaused = async () => (await db.sql(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = 'action_review_paused'`))[0].n === 2
  const as = (user: string, retroId: string, item: string, decision: Decision) => {
    db.user = user
    return old.resolvePreviousActionItem(retroId, item, decision)
  }
  const phaseOf = async (id: string) => (await db.rows('retros')).find((r) => r.id === id)!.phase
  /** The fixture has two running reviews. */
  const noActiveReviews = async () => { for (const id of [CUR, NEXT]) await db.patch('retros', id, { phase: 'write', config: {} }) }
  /** Refused, and neither data nor schema changed. */
  const blocked = async () => {
    const before = await everything(db)
    await expect(pause()).rejects.toThrow(/Not paused.*in their review phase/)
    expect(await everything(db)).toEqual(before)
    expect(await isPaused()).toBe(false)
  }
  /** Allowed, and no data changed. */
  const allowed = async () => {
    const before = await everything(db)
    await pause()
    expect(await everything(db)).toEqual(before)
    expect(await isPaused()).toBe(true)
  }
  /** Both requests of an old decision were saved, or neither. */
  const whole = async (result: { error?: string }, item: string, decision: Decision, retroId: string) => {
    const saved = !result.error
    expect(await statusOf(db, item, retroId)).toBe(saved ? decision : 'pending')
    expect((await actionOf(db, item))!.completed).toBe(saved && decision === 'done')
    expect(await successorsOf(db, item)).toHaveLength(saved && decision === 'carried' ? 1 : 0)
  }

  beforeAll(async () => {
    h.db = db = await createReviewDb('review_ops_058')
    old = await import(/* @vite-ignore */ `${OLD}/src/app/actions/retro.ts`)
  })
  beforeEach(async () => { h.db = db; await unpause(); await reset(db) })
  afterAll(async () => { await unpause(); await db.pool.end() })

  it('is blocked by an active review', blocked)
  it.each([
    ['no config', null],
    ['no review', {}],
    ['a JSON null', { previousActionReview: null }],
    ['a text', { previousActionReview: 'gone' }],
    ['items that are not a list', { previousActionReview: { retroName: 'Previous', items: { 0: 1 } } }],
    ['every item decided', review({ [A]: 'done', [B]: 'dropped' })],
  ])('is blocked by a retro in its review phase with %s', async (_what, config) => {
    await noActiveReviews()
    await db.patch('retros', CUR, { phase: 'review', config })
    await blocked()
    const preflight = await db.sql(fs.readFileSync('supabase/checks/994_action_item_review_preflight.sql', 'utf8'))
    expect(preflight.find((r) => r.check_id === 'P-12')).toMatchObject({ sample_ids: [CUR] })
  })
  it('is blocked by one in another team, or an archived one', async () => {
    await noActiveReviews()
    await db.seed('retros', [{ ...retro(FIRST, OTHER_TEAM, 'review', MOD), archived_at: '2026-01-01' }])
    await blocked()
  })
  it('is allowed once every review is completed in the old application', async () => {
    await db.patch('retros', NEXT, { phase: 'write', config: {} })
    for (const [item, decision] of [[A, 'done'], [B, 'carried'], [C, 'dropped']] as const) {
      await blocked()
      expect(await as(MOD, CUR, item, decision)).toMatchObject({ success: true })
    }
    await blocked() // everything decided, but the retro has not moved on
    expect(await old.advancePhase(CUR, 'review')).toMatchObject({ success: true })
    await allowed()
  })
  it('can be repeated', async () => {
    await noActiveReviews()
    await allowed()
    await allowed()
  })
  it('leaves historical records alone: unconfirmed, contradicting, and from another team', async () => {
    await noActiveReviews()
    await db.seed('action_items', [{ retro_id: CUR, content: A, carried_over_from: A }, { retro_id: NEXT, content: B, carried_over_from: B }])
    await db.patch('action_items', C, { completed: true })
    await db.patch('retros', CUR, { config: review({ [A]: 'pending', [B]: 'dropped', [C]: 'pending' }) })
    await db.patch('retros', NEXT, { phase: 'summary', config: review({ [B]: 'pending', [C]: 'carried' }) })
    await db.patch('retros', FOREIGN, { config: review({ [A]: 'pending', [B]: 'pending', [C]: 'pending' }) })
    await allowed()
  })

  it.each(['done', 'carried'] as const)('an old "%s" between its two requests keeps the window closed', async (decision) => {
    await db.patch('retros', NEXT, { phase: 'write', config: {} })
    db.before({ op: 'update', table: 'retros' }, async () => {
      expect([(await actionOf(db, A))!.completed, (await successorsOf(db, A)).length]).toEqual(decision === 'done' ? [true, 0] : [false, 1])
      await blocked()
    })
    const result = await as(MOD, CUR, A, decision)
    expect(result).toMatchObject({ success: true })
    await whole(result, A, decision, CUR)
  })
  it.each(DECISIONS)('an old "%s" before its first request keeps it closed as well', async (decision) => {
    db.before({ op: 'write' }, blocked)
    const result = await as(MOD, CUR, A, decision)
    expect(result).toMatchObject({ success: true })
    await whole(result, A, decision, CUR)
  })
  it('a review that is being started is waited for, and then blocks', async () => {
    await noActiveReviews()
    const other = await db.pool.connect()
    await other.query('BEGIN')
    await other.query(`UPDATE retros SET phase = 'review' WHERE id = '${OPEN}'`)
    const result = pause().then(() => 'paused', (e: Error) => e.message)
    for (let i = 0; i < 100; i++) {
      const [{ n }] = await db.sql(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)
      if (n) break
      await new Promise((r) => setTimeout(r, 20))
    }
    await other.query('COMMIT')
    other.release()
    expect(await result).toMatch(/Not paused/)
    expect(await isPaused()).toBe(false)
  })
  it('a review that starts after the pause is refused', async () => {
    await noActiveReviews()
    db.user = MOD
    db.before({ op: 'update', table: 'retros' }, pause)
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/waits in the lobby/) })
    expect(await phaseOf(OPEN)).toBe('lobby')
  })
  it('30 rounds of starting a review against a pause at a random moment: never both', async () => {
    for (let i = 0; i < 30; i++) {
      await unpause(); await reset(db); await noActiveReviews()
      db.user = MOD
      const starting = old.advancePhase(OPEN, 'lobby')
      const paused = new Promise((r) => setTimeout(r, i * 2)).then(pause).then(() => true, () => false)
      const [started, isOn] = [!(await starting).error, await paused]
      expect(started).toBe(!isOn)
      expect([await phaseOf(OPEN), await isPaused()]).toEqual(isOn ? ['lobby', true] : ['review', false])
    }
  })
  it('20 rounds of old decisions against a pause: every decision is saved, whole', async () => {
    for (let i = 0; i < 20; i++) {
      await unpause(); await reset(db)
      const decisions = Promise.all([as(MOD, CUR, A, 'done'), as(MEMBER, NEXT, B, 'carried')])
      await new Promise((r) => setTimeout(r, i % 10))
      await expect(pause()).rejects.toThrow(/Not paused/)
      const [first, second] = await decisions
      expect([first, second]).toEqual([expect.objectContaining({ success: true }), expect.objectContaining({ success: true })])
      await whole(first, A, 'done', CUR)
      await whole(second, B, 'carried', NEXT)
    }
  })
  it('while paused, a finished review cannot be edited or reopened', async () => {
    await noActiveReviews()
    await db.patch('retros', CUR, { config: review({ [A]: 'dropped' }) })
    await allowed()
    const change = (values: object) => api(db).from('retros').update(values).eq('id', CUR)
    for (const values of [{ config: review({ [A]: 'done' }) }, { config: {} }, { phase: 'review' }])
      expect((await change(values)).error?.message).toMatch(/paused/)
    expect(await as(MOD, CUR, A, 'done')).toMatchObject({ error: 'Wrong phase' })
  })
  it('a retro with open actions waits in the lobby, others start', async () => {
    await noActiveReviews()
    await pause()
    db.user = MOD
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ error: expect.stringMatching(/waits in the lobby/) })
    for (const item of [A, B, C]) await db.patch('action_items', item, { completed: true })
    expect(await old.advancePhase(OPEN, 'lobby')).toMatchObject({ success: true })
    expect(await phaseOf(OPEN)).toBe('write')
  })
})

/** CR-15: 058 with the old application, then the documented rollout. */
describe.skipIf(!OLD)('the first rollout around old decisions', () => {
  let admin: PgReviewDb
  let db: PgReviewDb
  let old: typeof retroActions
  const file = (path: string) => fs.readFileSync(`supabase/${path}`, 'utf8')
  const pause = () => operate(db, 'pause')
  const migrate = async () => {
    for (const name of fs.readdirSync('supabase/migrations').filter((f) => f >= '059').sort()) await db.sql(file(`migrations/${name}`))
  }
  const resume = () => operate(db, 'resume')
  const as = (app: typeof retroActions, item: string, decision: Decision, user = MOD, retroId = CUR) => {
    db.user = user
    return app.resolvePreviousActionItem(retroId, item, decision)
  }
  /** What a person has to settle, from the preflight. */
  const findings = async () => (await db.sql(file('checks/994_action_item_review_preflight.sql')))
    .filter((r) => r.severity !== 'info' && Number(r.rows) > 0).map((r) => r.check_id)
  const stateOf = async (item: string) => {
    const { completed, resolution } = (await actionOf(db, item))!
    return { completed, resolution, successors: (await successorsOf(db, item)).length, review: await statusOf(db, item) }
  }

  beforeAll(async () => {
    admin = await createReviewDb('postgres')
    old = await import(/* @vite-ignore */ `${OLD}/src/app/actions/retro.ts`)
  })
  beforeEach(async () => {
    await admin.sql('DROP DATABASE IF EXISTS review_rollout')
    await admin.sql('CREATE DATABASE review_rollout TEMPLATE review_058')
    h.db = db = await createReviewDb('review_rollout')
    await reset(db)
    await db.patch('retros', NEXT, { phase: 'write', config: {} }) // one running review is enough
  })
  afterEach(() => db.pool.end())
  afterAll(async () => { await admin.sql('DROP DATABASE IF EXISTS review_rollout'); await admin.pool.end() })

  it('active review, delayed second requests, completed review, pause, 059-062, new application', async () => {
    for (const [item, decision] of [[A, 'done'], [B, 'carried']] as const) {
      db.before({ op: 'update', table: 'retros' }, () => expect(pause()).rejects.toThrow(/Not paused/))
      expect(await as(old, item, decision)).toMatchObject({ success: true })
    }
    expect(await as(old, C, 'dropped')).toMatchObject({ success: true })
    expect(await old.advancePhase(CUR, 'review')).toMatchObject({ success: true })
    const before = await everything(db)
    await pause()
    expect(await everything(db)).toEqual(before)
    await migrate()
    expect(await stateOf(A)).toEqual({ completed: true, resolution: null, successors: 0, review: 'done' })
    expect(await stateOf(B)).toEqual({ completed: false, resolution: 'carried', successors: 1, review: 'carried' })
    expect(await stateOf(C)).toEqual({ completed: false, resolution: null, successors: 0, review: 'dropped' })
    expect(await findings()).toEqual(['P-11']) // "dropped" is only in the review: approved by a person
    await resume()
    expect(await retroActions.goToPreviousPhase(CUR, 'write')).toMatchObject({ success: true })
  })
  it('an interrupted "carried" is not repaired: the window stays closed, the preflight reports it', async () => {
    db.failNext({ op: 'update', table: 'retros' }, 'the instance was stopped')
    expect(await as(old, A, 'carried')).toMatchObject({ error: expect.any(String) })
    const before = await everything(db)
    await expect(pause()).rejects.toThrow(/Not paused/)
    expect(await everything(db)).toEqual(before)
    expect(await findings()).toEqual(['P-13'])
    // Documented: a person unlinks the copy, and the moderator decides again.
    await db.sql(`UPDATE public.action_items SET carried_over_from = NULL WHERE carried_over_from = '${A}'`)
    expect(await findings()).toEqual([])
    expect(await as(old, A, 'done')).toMatchObject({ success: true })
  })
  it('ambiguous history stays ambiguous through the pause and 059-062', async () => {
    await db.seed('action_items', [{ retro_id: CUR, content: A, carried_over_from: A }]) // P-13
    await db.patch('action_items', B, { completed: true })
    await db.patch('retros', CUR, { phase: 'write', config: review({ [A]: 'pending', [B]: 'carried', [C]: 'dropped' }) })
    await db.patch('retros', FOREIGN, { config: review({ [A]: 'carried', [C]: 'done' }) })
    const reviews = async () => (await db.rows('retros')).map((r) => [r.id, r.phase, r.config])
    const before = [await reviews(), await findings()]
    expect(before[1]).toContain('P-13')
    await pause(); await migrate()
    expect([await reviews(), await findings()]).toEqual(before)
    for (const item of [A, B, C]) expect((await actionOf(db, item))!.resolution).toBeNull()
  })
  it('a pause on the new schema works with a running review, and changes nothing', async () => {
    await db.patch('retros', CUR, { phase: 'write' })
    await pause(); await migrate(); await resume()
    await db.patch('action_items', A, { completed: true }) // on the team page
    await db.patch('retros', CUR, { phase: 'review' })
    const before = await everything(db)
    await pause()
    expect(await everything(db)).toEqual(before)
  })
  it.each([['done', 'P-04'], ['carried', 'P-03']] as const)(
    'KNOWN LIMITATION: "%s" is delayed while the same review is completed in another tab: reported by the preflight', async (decision, finding) => {
      let beforeMigrations: unknown[] = []
      db.before({ op: 'update', table: 'retros' }, async () => {
        for (const item of [A, B, C]) expect(await as(old, item, 'dropped')).toMatchObject({ success: true })
        expect(await old.advancePhase(CUR, 'review')).toMatchObject({ success: true })
        await pause()
        beforeMigrations = await findings()
        await migrate()
      })
      expect(await as(old, A, decision)).toMatchObject({ error: expect.any(String) })
      expect(beforeMigrations).toContain(finding)
      expect(await stateOf(A)).toEqual({ completed: decision === 'done', resolution: null, successors: decision === 'carried' ? 1 : 0, review: 'dropped' })
    })
  it('KNOWN LIMITATION: an old instance after the resume, and the moderator changes between its two requests', async () => {
    await db.patch('retros', CUR, { phase: 'write' })
    await pause(); await migrate(); await resume()
    await db.patch('retros', CUR, { phase: 'review' })
    db.before({ op: 'update', table: 'action_items' }, () => db.patch('retros', CUR, { moderator_id: MEMBER }))
    expect(await as(old, A, 'done')).toMatchObject({ error: expect.any(String) })
    expect(await stateOf(A)).toMatchObject({ completed: true, review: 'pending' })
    // It can be repaired in the application: any decision of the new moderator records "done".
    expect(await findings()).toEqual([])
    expect(await as(retroActions, A, 'dropped', MEMBER)).toMatchObject({ error: 'This action item was already marked as done' })
    expect(await stateOf(A)).toEqual({ completed: true, resolution: 'done', successors: 0, review: 'done' })
  })
})
