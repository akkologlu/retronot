/**
 * The adaptive poll schedule (poll-schedule.ts) on its own: every mode, their
 * precedence, the drift window, coalescing of retro checks into full
 * reconciliations and the placeholder deadline.
 */
import { describe, expect, it } from 'vitest'
import {
  DRIFT_WINDOW_MS,
  POLL_INTERVALS,
  nextPoll,
  pollMode,
  type PollMode,
  type PollModeInput,
} from '@/lib/realtime/poll-schedule'

const base: PollModeInput = {
  online: true,
  visible: true,
  subscribed: true,
  driftUntil: 0,
  now: 1_000_000,
  phase: 'write',
  archived: false,
}
const mode = (over: Partial<PollModeInput>) => pollMode({ ...base, ...over })

describe('poll mode', () => {
  it('healthy when subscribed, visible and online', () => {
    expect(mode({})).toBe('healthy')
  })

  it.each([
    ['offline beats everything', { online: false, visible: false, subscribed: false, driftUntil: Infinity, phase: 'summary' }, 'offline'],
    ['hidden beats disconnected, drift and summary', { visible: false, subscribed: false, driftUntil: Infinity, phase: 'summary' }, 'hidden'],
    ['disconnected beats summary', { subscribed: false, phase: 'summary' }, 'degraded'],
    ['drift beats summary', { driftUntil: base.now + 1, archived: true }, 'degraded'],
    ['summary phase', { phase: 'summary' }, 'summary'],
    ['archived retro in any phase', { phase: 'discuss', archived: true }, 'summary'],
  ] as const)('%s', (_name, over, expected) => {
    expect(mode(over as Partial<PollModeInput>)).toBe(expected)
  })

  it('drift lasts until driftUntil, then healthy again', () => {
    const driftUntil = base.now + DRIFT_WINDOW_MS
    expect(mode({ driftUntil, now: driftUntil - 1 })).toBe('degraded')
    expect(mode({ driftUntil, now: driftUntil })).toBe('healthy')
  })

  it('a backward transition out of the summary phase leaves the summary mode', () => {
    expect(mode({ phase: 'summary' })).toBe('summary')
    expect(mode({ phase: 'review' })).toBe('healthy')
  })
})

describe('next poll', () => {
  const at = (m: PollMode, over: Partial<Parameters<typeof nextPoll>[0]> = {}) =>
    nextPoll({ mode: m, now: 0, lastFullAt: 0, lastRetroAt: 0, placeholderDueAt: null, ...over })

  it('offline: none', () => {
    expect(at('offline')).toBeNull()
  })

  it.each([
    ['degraded', POLL_INTERVALS.degradedFullMs],
    ['hidden', POLL_INTERVALS.hiddenFullMs],
    ['summary', POLL_INTERVALS.summaryFullMs],
  ] as const)('%s: full reconciliations only, every %i ms', (m, every) => {
    expect(at(m)).toEqual({ at: every, scope: 'full' })
  })

  it('healthy: a retro check first, then the full reconciliation instead of a second retro check', () => {
    expect(at('healthy')).toEqual({ at: 10_000, scope: 'retro' })
    expect(at('healthy', { now: 10_000, lastRetroAt: 10_000 })).toEqual({ at: 20_000, scope: 'full' })
  })

  it('healthy, simulated for 10 minutes: 30 retro checks and 30 full reconciliations, never both at once', () => {
    let now = 0
    let lastFullAt = 0
    let lastRetroAt = 0
    const polls: { at: number; scope: string }[] = []
    while (now < 600_000) {
      const next = nextPoll({ mode: 'healthy', now, lastFullAt, lastRetroAt, placeholderDueAt: null })!
      now = next.at
      if (now > 600_000) break
      polls.push(next)
      if (next.scope === 'full') lastFullAt = now
      lastRetroAt = now
    }
    expect(polls.filter((p) => p.scope === 'full')).toHaveLength(30)
    expect(polls.filter((p) => p.scope === 'retro')).toHaveLength(30)
    expect(new Set(polls.map((p) => p.at)).size).toBe(polls.length)
  })

  it('a placeholder deadline earlier than the next poll brings a full reconciliation forward', () => {
    expect(at('healthy', { placeholderDueAt: 4_000 })).toEqual({ at: 4_000, scope: 'full' })
    expect(at('summary', { placeholderDueAt: 15_000 })).toEqual({ at: 15_000, scope: 'full' })
    expect(at('healthy', { placeholderDueAt: 30_000 })).toEqual({ at: 10_000, scope: 'retro' })
  })

  it('a hidden tab does not poll early for placeholders', () => {
    expect(at('hidden', { placeholderDueAt: 4_000 })).toEqual({ at: POLL_INTERVALS.hiddenFullMs, scope: 'full' })
  })

  it('an overdue poll is due now, never in the past', () => {
    expect(at('degraded', { now: 60_000 })).toEqual({ at: 60_000, scope: 'full' })
  })
})
