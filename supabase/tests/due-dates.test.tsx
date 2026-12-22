// @vitest-environment jsdom
/** The review screen writing due dates to a real PostgreSQL, each request on its own connection. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import ReviewPhase from '@/components/retro/phases/review-phase'
import { useRetroStore } from '@/lib/store/retro-store'
import { A, actionOf, CUR, reset, resolver, successorsOf } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const h = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => (h.db as PgReviewDb).client() }))
vi.mock('@/app/actions/retro', () => ({ resolvePreviousActionItem: vi.fn() }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

let db: PgReviewDb
beforeAll(async () => { h.db = db = await createReviewDb() })
beforeEach(() => reset(db))
afterAll(async () => { cleanup(); await db.pool.end() })

it.each([['a date', '2026-03-01'], ['no date', '']])('the last entry (%s) is what the database keeps when the first request is slow', async (_what, last) => {
  await resolver(() => db)(A, 'carried')
  const [copy] = await successorsOf(db, A)
  const store = useRetroStore.getState()
  store.reset()
  store.setRetro((await db.rows('retros')).find((r) => r.id === CUR) as never)
  store.setActionItems([copy] as never)
  await act(async () => { render(<ReviewPhase />) })
  const enter = (value: string) => act(async () => { fireEvent.change(screen.getByLabelText(`Due date for ${A}`), { target: { value } }) })

  db.before({ op: 'update', table: 'action_items' }, () => new Promise((r) => setTimeout(r, 300)))
  await enter('2026-02-01')
  await enter(last)
  await act(() => new Promise((r) => setTimeout(r, 900)))
  expect((await actionOf(db, copy.id as string))!.due_date).toBe(last || null)
  expect(useRetroStore.getState().actionItems[0].due_date).toBe(last || null)
  cleanup()
})
