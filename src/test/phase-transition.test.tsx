/**
 * RN-012: phase transitions from several tabs, late answers and late events.
 * The real server actions on in-memory tables, the real controls and store.
 * What the database itself enforces is tested in supabase/tests/phase-consistency.test.ts.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PhaseControls } from '@/components/retro/phase-controls'
import { useRetroStore } from '@/lib/store/retro-store'
import { createReviewDb } from '@/test/helpers/review-db'
import type { ReviewDb } from '@/test/helpers/review-db-core'

const h = vi.hoisted(() => ({ db: null as unknown, advance: null as null | ((...a: unknown[]) => Promise<unknown>), toast: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({ createClient: async () => (h.db as ReviewDb).client() }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: h.toast, info: vi.fn(), success: vi.fn() } }))
// The controls call this module; a test can put its own answer in the place of the server's.
vi.mock('@/app/actions/retro', async (original) => {
  const real = await original<typeof import('@/app/actions/retro')>()
  return { ...real, advancePhase: (...a: Parameters<typeof real.advancePhase>) => (h.advance ? h.advance(...a) : real.advancePhase(...a)) }
})
const { adjustPhaseTimer, advancePhase, goToPreviousPhase, setDiscussionCard } = await import('@/app/actions/retro')

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const [RETRO, MOD, NEXT_MOD, CARD] = [id(100), id(1), id(2), id(50)]
const REVIEWED = { previousActionReview: { retroName: 'Before', items: [] } }
const START = '2026-01-01T10:00:00.000Z'
const LATER = '2026-01-01T10:20:00.000Z'
let db: ReviewDb
const row = async () => (await db.rows('retros')).find((r) => r.id === RETRO)!
const put = (values: Record<string, unknown>) => db.patch('retros', RETRO, values)

beforeEach(async () => {
  h.db = db = await createReviewDb()
  h.advance = null
  h.toast.mockReset()
  await db.clear()
  db.user = MOD
  await db.seed('retros', [{
    id: RETRO, team_id: null, name: 'R', phase: 'write', created_by: MOD, moderator_id: MOD, config: REVIEWED,
    phase_started_at: START, current_discussion_card_id: null, archived_at: null,
  }])
})
afterEach(() => { cleanup(); useRetroStore.getState().reset() })

describe('the server actions', () => {
  it('guard: two tabs that advance together move one phase only', async () => {
    db.gate({ op: 'select', table: 'retros' }, 2)
    await Promise.all([advancePhase(RETRO, 'write'), advancePhase(RETRO, 'write')])
    expect((await row()).phase).toBe('group')
  })
  it('guard: a repeated request for a phase that is over changes nothing', async () => {
    await advancePhase(RETRO, 'write')
    expect(await advancePhase(RETRO, 'write')).toEqual({ success: true, stale: true })
    expect((await row()).phase).toBe('group')
  })
  it('the request that lost against an opposite one does not claim that it moved the retro', async () => {
    db.gate({ op: 'select', table: 'retros' }, 2)
    const [forward, back] = await Promise.all([advancePhase(RETRO, 'write'), goToPreviousPhase(RETRO, 'write')])
    const moved = (await row()).phase
    expect(['group', 'review']).toContain(moved)
    const claims = [(forward as { nextPhase?: string }).nextPhase, (back as { previousPhase?: string }).previousPhase].filter(Boolean)
    expect(claims).toEqual([moved])
  })
  it.each([['advance', advancePhase], ['back', goToPreviousPhase]] as const)(
    '%s: a delayed request does not act on a later visit of the same phase', async (_name, action) => {
      // While it was on its way, the retro moved on and came back to writing.
      db.before({ op: 'update', table: 'retros' }, () => put({ phase: 'write', phase_started_at: LATER }))
      await action(RETRO, 'write')
      expect(await row()).toMatchObject({ phase: 'write', phase_started_at: LATER })
    })
  it('guard: a timer change does not reach the next phase', async () => {
    db.before({ op: 'update', table: 'retros' }, () => put({ phase: 'group', phase_started_at: LATER }))
    expect(await adjustPhaseTimer(RETRO, 5)).toMatchObject({ error: expect.any(String) })
    expect((await row()).config).toEqual(REVIEWED)
  })
  it('a timer change of somebody who has just handed over the role is not saved', async () => {
    db.before({ op: 'update', table: 'retros' }, () => put({ moderator_id: NEXT_MOD }))
    expect(await adjustPhaseTimer(RETRO, 5)).toMatchObject({ error: expect.any(String) })
    expect((await row()).config).toEqual(REVIEWED)
  })
  it.each([['the phase is over', { phase: 'vote' }], ['the role was handed over', { moderator_id: NEXT_MOD }]])(
    'a card is not put up for discussion once %s', async (_name, change) => {
      await put({ phase: 'discuss' })
      db.before({ op: 'update', table: 'retros' }, () => put(change))
      expect(await setDiscussionCard(RETRO, CARD)).toMatchObject({ error: expect.any(String) })
      expect((await row()).current_discussion_card_id).toBeNull()
    })
})

describe('CR-04: writes for one visit only', () => {
  it.each([['advance', advancePhase], ['back', goToPreviousPhase]] as const)(
    '%s: a request sent in an earlier visit changes nothing', async (_name, action) => {
      await put({ phase_started_at: LATER })
      expect(await action(RETRO, 'write', START)).toEqual({ success: true, stale: true })
      expect(await action(RETRO, 'write', null)).toEqual({ success: true, stale: true })
      expect((await row()).phase).toBe('write')
      // Pages opened before the deployment do not name the visit.
      expect(await action(RETRO, 'write')).not.toHaveProperty('stale')
    })
  it.each([['advance', advancePhase], ['back', goToPreviousPhase]] as const)(
    '%s: not after the role was handed over in between', async (_name, action) => {
      db.before({ op: 'update', table: 'retros' }, () => put({ moderator_id: NEXT_MOD }))
      expect(await action(RETRO, 'write', START)).toEqual({ success: true, stale: true })
      expect((await row()).phase).toBe('write')
    })
  it('a retro without a start or a named moderator moves as before', async () => {
    await put({ phase_started_at: null, moderator_id: null })
    expect(await advancePhase(RETRO, 'write', null)).toEqual({ success: true, nextPhase: 'group' })
  })
  it('timer and discussion card of an earlier visit are refused, those of this visit saved', async () => {
    await put({ phase_started_at: LATER })
    expect(await adjustPhaseTimer(RETRO, 5, START)).toMatchObject({ error: expect.any(String) })
    expect((await row()).config).toEqual(REVIEWED)
    expect(await adjustPhaseTimer(RETRO, 5, LATER)).toEqual({ success: true })
    // The review the retro started with stays, with everything else in the config.
    expect((await row()).config).toMatchObject(REVIEWED)
    await put({ phase: 'discuss' })
    expect(await setDiscussionCard(RETRO, CARD, START)).toMatchObject({ error: expect.any(String) })
    expect((await row()).current_discussion_card_id).toBeNull()
    expect(await setDiscussionCard(RETRO, CARD, LATER)).toEqual({ success: true })
    expect((await row()).current_discussion_card_id).toBe(CARD)
  })
  it('the start of the next visit is never before that of the one it follows', async () => {
    const ahead = new Date(Date.now() + 20_000).toISOString() // set by a server whose clock is ahead
    await put({ phase_started_at: ahead })
    await advancePhase(RETRO, 'write', ahead)
    expect(Date.parse((await row()).phase_started_at as string)).toBeGreaterThan(Date.parse(ahead))
  })
})

describe('the controls', () => {
  const at = (phase: string) =>
    ({ id: RETRO, phase, config: {}, phase_started_at: START }) as unknown as Parameters<typeof PhaseControls>[0]['retro']
  const confirm = async () => {
    fireEvent.click(screen.getByText('Next Phase'))
    await act(async () => { fireEvent.click(screen.getByText('Continue')) })
  }
  const usable = () => !(screen.getByText(/^(Cancel|Close)$/) as HTMLButtonElement).disabled

  it('guard: a double click sends one request', async () => {
    h.advance = vi.fn(() => new Promise(() => {}))
    render(<PhaseControls retro={at('write')} isModerator />)
    fireEvent.click(screen.getByText('Next Phase'))
    const button = screen.getByText('Continue')
    fireEvent.click(button)
    fireEvent.click(button)
    expect(h.advance).toHaveBeenCalledTimes(1)
  })
  it('guard: a refused move can be repeated or cancelled', async () => {
    h.advance = async () => ({ error: 'no' })
    render(<PhaseControls retro={at('write')} isModerator />)
    await confirm()
    expect(usable()).toBe(true)
  })
  it('a lost connection does not lock the controls until the page is reloaded', async () => {
    // Handled here, as the browser does with an event handler's promise.
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      h.advance = () => Promise.reject(new TypeError('Failed to fetch'))
      render(<PhaseControls retro={at('write')} isModerator />)
      await confirm()
      await new Promise((r) => setTimeout(r, 20))
      expect(usable()).toBe(true)
      expect(h.toast).toHaveBeenCalled()
    } finally { process.off('unhandledRejection', unhandled) }
  })
})

describe('late events', () => {
  const store = () => useRetroStore.getState()
  const at = (phase: string, started: string, more: object = {}) => ({ id: RETRO, phase, phase_started_at: started, config: {}, ...more }) as never

  it('a delayed realtime event does not take the screen back to the phase before', () => {
    store().setRetro(at('write', START))
    store().applyRetroSnapshot(at('group', LATER), store().beginRetroSnapshot()) // the poll was faster
    store().applyServerRetro(at('write', START, { config: { phaseTimers: { write: 9 } } })) // a timer change from before
    expect(store().retro?.phase).toBe('group')
  })
  it('guard: going back is applied', () => {
    store().setRetro(at('group', START))
    store().applyServerRetro(at('write', LATER))
    expect(store().retro?.phase).toBe('write')
  })
  it('guard: a poll that was read before a newer event does not undo it', () => {
    store().setRetro(at('write', START))
    const version = store().beginRetroSnapshot()
    store().applyServerRetro(at('group', LATER))
    expect(store().applyRetroSnapshot(at('write', START), version)).toBe(false)
    expect(store().retro?.phase).toBe('group')
  })

  it.each([
    ['moderator', { moderator_id: NEXT_MOD }],
    ['timer', { config: { phaseTimers: { write: 9 } } }],
    ['discussion card', { current_discussion_card_id: CARD }],
  ])('CR-02: a change of the %s within the phase is applied', (_what, more) => {
    store().setRetro(at('write', START))
    expect(store().applyServerRetro(at('write', START.replace('.000Z', '+00:00'), more))).toBe(true)
    expect(store().retro).toMatchObject(more)
  })
  it('CR-02: starts that are missing', () => {
    store().setRetro(at('lobby', null as never))
    expect(store().applyServerRetro(at('lobby', null as never, { name: 'new' }))).toBe(true)
    expect(store().applyServerRetro(at('write', START))).toBe(true)
    expect(store().applyServerRetro(at('lobby', null as never))).toBe(false) // the lobby comes before any start
    expect(store().applyServerRetro({ id: RETRO, phase: 'group' } as never)).toBe(true) // says nothing about it
    expect(store().retro?.phase).toBe('group')
  })
  it('CR-02: only the start counts, not the order of the phases', () => {
    store().setRetro(at('review', LATER)) // went back from writing
    expect(store().applyServerRetro(at('discuss', START))).toBe(false)
    expect(store().retro?.phase).toBe('review')
  })
  it('CR-02: another retro is not compared with this one', () => {
    store().setRetro(at('group', LATER))
    expect(store().applyServerRetro({ ...(at('write', START) as object), id: id(101) } as never)).toBe(true)
  })
  it('CR-02: of two reads, the one that began first does not undo the other', () => {
    store().setRetro(at('write', START))
    const poll = store().beginRetroSnapshot()
    const check = store().beginRetroSnapshot()
    expect(store().applyRetroSnapshot(at('group', LATER), check)).toBe(true)
    expect(store().applyRetroSnapshot(at('write', START), poll)).toBe(false)
    expect(store().retro?.phase).toBe('group')
  })
  it('CR-02: a late event does not make a read that is under way invalid', () => {
    store().setRetro(at('group', START))
    const version = store().beginRetroSnapshot()
    store().applyServerRetro(at('write', null as never))
    expect(store().applyRetroSnapshot(at('vote', LATER), version)).toBe(true)
  })
})
