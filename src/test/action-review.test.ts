import { describe, expect, it, vi } from 'vitest'
import { averageCompletion, type RetroHealthPoint } from '@/components/dashboard/team-health-charts'
import { isDecision, mergeReviewDecisions } from '@/lib/action-review'

vi.mock('recharts', () => ({}))

const config = (statuses: Record<string, string>, more = {}) => ({
  ...more,
  previousActionReview: {
    retroName: 'Sprint 1',
    items: Object.entries(statuses).map(([id, status]) => ({ id, content: id, assignedToName: null, cardContent: null, status })),
  },
})

describe('mergeReviewDecisions', () => {
  it('takes new decisions and keeps every other setting', () => {
    const current = config({ a: 'pending', b: 'done' }, { voteLimit: 3, custom: 'kept' })
    expect(mergeReviewDecisions(current, config({ a: 'carried', b: 'pending' }))).toEqual(
      config({ a: 'carried', b: 'done' }, { voteLimit: 3, custom: 'kept' }),
    )
  })
  it('returns the same object when there is nothing new, so nothing re-renders', () => {
    const current = config({ a: 'done' })
    for (const answer of [config({ a: 'pending' }), config({ a: 'dropped' }), undefined, null, {}])
      expect(mergeReviewDecisions(current, answer)).toBe(current)
  })
})

it('isDecision accepts only the three decisions', () => {
  expect(['done', 'carried', 'dropped', 'pending', '', null, 1].map(isDecision)).toEqual([true, true, true, false, false, false, false])
})

it('averageCompletion ignores retros without a rate, and is N/A without any', () => {
  const at = (completionRate: number | null) => ({ completionRate }) as RetroHealthPoint
  expect(averageCompletion([at(100), at(null), at(0)])).toBe('50%')
  expect(averageCompletion([at(null)])).toBe('N/A')
})
