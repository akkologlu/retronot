/**
 * The review screen and answers that arrive late (RN-009, scenario 10).
 * PR 6. ReviewPhase and the store are the real ones; the server
 * action answers when the test says so. All data is synthetic.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ReviewPhase from '@/components/retro/phases/review-phase'
import { parseRetroConfig } from '@/lib/schemas'
import { useRetroStore } from '@/lib/store/retro-store'
import type { Database } from '@/types/supabase'

type RetroRow = Database['public']['Tables']['retros']['Row']
const h = vi.hoisted(() => ({ resolve: vi.fn(), toastError: vi.fn(), changed: { data: [] as unknown[] | null, error: null as unknown }, save: null as null | ((id: string, date: string | null) => Promise<unknown>) }))
const ME = 'user-1'

vi.mock('@/app/actions/retro', () => ({ resolvePreviousActionItem: h.resolve }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => {
    const answer = h.changed
    const request = { eq: () => request, select: async () => answer }
    return {
      auth: { getUser: async () => ({ data: { user: { id: 'user-1' } } }) },
      from: () => ({
        update: (values: { due_date: string | null }) =>
          h.save ? { eq: (_: string, id: string) => ({ select: () => h.save!(id, values.due_date) }) } : request,
        delete: () => request,
      }),
    }
  },
}))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.toastError } }))

type Status = 'pending' | 'done' | 'carried' | 'dropped'
const config = (retroName: string, items: Record<string, Status>) => ({
  allowGuests: false,
  voteLimit: 5,
  previousActionReview: {
    retroName,
    items: Object.entries(items).map(([id, status]) => ({ id, content: id, assignedToName: null, cardContent: null, status })),
  },
})
const retro = (id: string, value: unknown) =>
  ({ id, team_id: 'team-1', name: id, phase: 'review', moderator_id: ME, created_by: ME, config: value }) as unknown as RetroRow
const stored = () => {
  const row = useRetroStore.getState().retro!
  const review = parseRetroConfig(row.config).previousActionReview!
  return { id: row.id, retroName: review.retroName, ...Object.fromEntries(review.items.map((i) => [i.id, i.status])) }
}

/** Opens retro A's review and drops its first action; returns how to answer. */
async function dropFirst() {
  let answer!: (value: unknown) => void
  h.resolve.mockReturnValue(new Promise((resolve) => { answer = resolve }))
  useRetroStore.getState().setRetro(retro('retro-a', config('Sprint 1', { first: 'pending', second: 'pending' })))
  await act(async () => { render(<ReviewPhase />) })
  await act(async () => { fireEvent.click(screen.getByLabelText('Drop first')) })
  expect(h.resolve).toHaveBeenCalledWith('retro-a', 'first', 'dropped')
  return (value: unknown) => act(async () => { answer(value) })
}

beforeEach(() => {
  h.resolve.mockReset()
  h.toastError.mockReset()
  h.save = null
  useRetroStore.getState().reset()
})
afterEach(cleanup)

it('guard: the answer updates the review it belongs to', async () => {
  const answer = await dropFirst()
  await answer({ success: true, config: config('Sprint 1', { first: 'dropped', second: 'pending' }) })
  expect(stored()).toEqual({ id: 'retro-a', retroName: 'Sprint 1', first: 'dropped', second: 'pending' })
})

it('10. an answer for the previous retro does not touch the retro now open', async () => {
  const answer = await dropFirst()
  act(() => useRetroStore.getState().setRetro(retro('retro-b', config('Other team sprint', { other: 'pending' }))))
  await answer({ success: true, config: config('Sprint 1', { first: 'dropped', second: 'pending' }) })
  expect(stored()).toEqual({ id: 'retro-b', retroName: 'Other team sprint', other: 'pending' })
})

it('10. a failure for the previous retro is not reported in the retro now open', async () => {
  const answer = await dropFirst()
  act(() => useRetroStore.getState().setRetro(retro('retro-b', config('Other team sprint', { other: 'pending' }))))
  await answer({ error: 'Wrong phase' })
  expect(h.toastError).not.toHaveBeenCalled()
})

it('10. an answer older than the retro row realtime delivered does not bring decisions back', async () => {
  const answer = await dropFirst()
  // Another tab decided "second" after this answer was computed; its row arrives first.
  act(() => useRetroStore.getState().applyServerRetro(retro('retro-a', config('Sprint 1', { first: 'dropped', second: 'done' }))))
  await answer({ success: true, config: config('Sprint 1', { first: 'dropped', second: 'pending' }) })
  expect(stored()).toMatchObject({ first: 'dropped', second: 'done' })
})

it('a refused decision reports why and shows the outcome on record', async () => {
  const answer = await dropFirst()
  await answer({ error: 'This action item was already marked as done', config: config('Sprint 1', { first: 'done', second: 'pending' }) })
  expect(h.toastError).toHaveBeenCalledWith('This action item was already marked as done')
  expect(stored()).toMatchObject({ first: 'done', second: 'pending' })
})

it('a lost answer leaves the action pending and the buttons usable', async () => {
  h.resolve.mockRejectedValue(new Error('network'))
  useRetroStore.getState().setRetro(retro('retro-a', config('Sprint 1', { first: 'pending' })))
  await act(async () => { render(<ReviewPhase />) })
  await act(async () => { fireEvent.click(screen.getByLabelText('Drop first')) })
  expect(h.toastError).toHaveBeenCalledWith('Failed to update action item')
  expect(stored()).toMatchObject({ first: 'pending' })
  expect(screen.getByLabelText('Drop first')).toBeEnabled()
})

it('a decision still being saved in the previous retro does not block the retro now open', async () => {
  const answer = await dropFirst()
  act(() => useRetroStore.getState().setRetro(retro('retro-b', config('Other', { other: 'pending' }))))
  expect(screen.getByLabelText('Drop other')).toBeEnabled()
  await answer({ success: true })
})

it('an answer keeps newer settings of the retro', async () => {
  const answer = await dropFirst()
  const newer = { ...config('Sprint 1', { first: 'pending', second: 'pending' }), phaseTimers: { write: 9 } }
  act(() => useRetroStore.getState().applyServerRetro(retro('retro-a', newer)))
  await answer({ success: true, config: config('Sprint 1', { first: 'dropped', second: 'pending' }) })
  expect(useRetroStore.getState().retro!.config).toMatchObject({ phaseTimers: { write: 9 } })
  expect(stored()).toMatchObject({ first: 'dropped' })
})

it('a poll that read the retro before the decision does not bring "pending" back', async () => {
  const answer = await dropFirst()
  const version = useRetroStore.getState().beginRetroSnapshot()
  await answer({ success: true, config: config('Sprint 1', { first: 'dropped', second: 'pending' }) })
  const old = retro('retro-a', config('Sprint 1', { first: 'pending', second: 'pending' }))
  expect(useRetroStore.getState().applyRetroSnapshot(old, version)).toBe(false)
  expect(stored()).toMatchObject({ first: 'dropped' })
})

const carried = { id: 'copy', retro_id: 'retro-a', content: 'Copy', carried_over_from: 'first', due_date: '2026-01-10', assigned_to_user_id: null } as unknown as
  Database['public']['Tables']['action_items']['Row']
const openWithCopy = async () => {
  useRetroStore.getState().setRetro(retro('retro-a', config('Sprint 1', { first: 'carried' })))
  useRetroStore.getState().setActionItems([carried])
  await act(async () => { render(<ReviewPhase />) })
}

it.each([
  ['matched no row', { data: [], error: null }],
  ['failed', { data: null, error: { message: 'no' } }],
])('a carried item stays on screen when deleting it %s', async (_label, result) => {
  h.changed = result
  await openWithCopy()
  await act(async () => { fireEvent.click(screen.getByLabelText('Delete Copy')) })
  expect(useRetroStore.getState().actionItems).toEqual([carried])
  expect(h.toastError).toHaveBeenCalledWith('Failed to delete action item')
})

it('a due date that matched no row is put back', async () => {
  h.changed = { data: [], error: null }
  await openWithCopy()
  await act(async () => { fireEvent.change(screen.getByLabelText('Due date for Copy'), { target: { value: '2026-02-01' } }) })
  expect(useRetroStore.getState().actionItems[0].due_date).toBe('2026-01-10')
  expect(h.toastError).toHaveBeenCalledWith('Failed to update due date')
})

it('putting a due date back keeps other changes that arrived meanwhile', async () => {
  let finish!: (result: unknown) => void
  h.changed = new Promise((resolve) => { finish = resolve }) as never
  await openWithCopy()
  await act(async () => { fireEvent.change(screen.getByLabelText('Due date for Copy'), { target: { value: '2026-02-01' } }) })
  act(() => useRetroStore.getState().updateActionItem({ ...useRetroStore.getState().actionItems[0], assigned_to_user_id: 'user-2' }))
  await act(async () => { finish({ data: [], error: null }) })
  expect(useRetroStore.getState().actionItems[0]).toMatchObject({ due_date: '2026-01-10', assigned_to_user_id: 'user-2' })
})

describe('two due dates entered quickly', () => {
  const edit = async (date: string) => {
    let finish!: (result: unknown) => void
    h.changed = new Promise((resolve) => { finish = resolve }) as never
    await act(async () => { fireEvent.change(screen.getByLabelText('Due date for Copy'), { target: { value: date } }) })
    return (ok: boolean) => act(async () => { finish(ok ? { data: [{ id: 'copy' }], error: null } : { data: [], error: null }) })
  }
  const shown = () => useRetroStore.getState().actionItems[0].due_date

  it('the first one failing late does not undo the second', async () => {
    await openWithCopy()
    const first = await edit('2026-02-01')
    const second = await edit('2026-03-01')
    await second(true)
    await first(false)
    expect(shown()).toBe('2026-03-01')
  })
  it('both failing puts back the date that was saved, not the first unsaved one', async () => {
    await openWithCopy()
    const first = await edit('2026-02-01')
    const second = await edit('2026-03-01')
    await first(false)
    await second(false)
    expect(shown()).toBe('2026-01-10')
  })
  it('a failure does not undo a date someone else set meanwhile', async () => {
    await openWithCopy()
    const first = await edit('2026-02-01')
    act(() => useRetroStore.getState().updateActionItem({ ...useRetroStore.getState().actionItems[0], due_date: '2026-05-05' }))
    await first(false)
    expect(shown()).toBe('2026-05-05')
  })
})

describe('due dates are saved in the order they were entered', () => {
  // The server applies a date when its request is answered, in any order.
  type Request = { id: string; date: string | null; answer: (how: 'ok' | 'refused' | 'lost') => Promise<void> }
  let sent: Request[]
  let saved: Record<string, string | null>
  beforeEach(() => {
    sent = []
    saved = { copy: '2026-01-10', other: '2026-01-10' }
    h.save = (id, date) => new Promise((resolve, reject) => {
      sent.push({ id, date, answer: (how) => act(async () => {
        if (how === 'lost') return reject(new Error('network'))
        if (how === 'ok') saved[id] = date
        resolve({ data: how === 'ok' ? [{ id }] : [], error: null })
      }) })
    })
  })
  const enter = (date: string, name = 'Copy') =>
    act(async () => { fireEvent.change(screen.getByLabelText(`Due date for ${name}`), { target: { value: date } }) })
  const item = (id = 'copy') => useRetroStore.getState().actionItems.find((i) => i.id === id)
  const realtime = (due_date: string) => act(() => useRetroStore.getState().updateActionItem({ ...item()!, due_date }))
  /** Answers what is waiting, always the newest request first. */
  const answerNewestFirst = async (how: 'ok' | 'refused' | 'lost' = 'ok') => { while (sent.length) await sent.pop()!.answer(how) }

  it('two successes, answered in reverse order: the newest date is stored and shown', async () => {
    await openWithCopy()
    await enter('2026-02-01'); await enter('2026-03-01')
    await answerNewestFirst()
    expect([saved.copy, item()!.due_date]).toEqual(['2026-03-01', '2026-03-01'])
  })
  it.each(['refused', 'lost'] as const)('a success, then a newer date that is %s: the first one is stored and shown', async (how) => {
    await openWithCopy()
    await enter('2026-02-01'); await enter('2026-03-01')
    await sent.shift()!.answer('ok')
    await sent.shift()!.answer(how)
    expect([saved.copy, item()!.due_date]).toEqual(['2026-02-01', '2026-02-01'])
    expect(h.toastError).toHaveBeenCalledTimes(1)
  })
  it.each(['refused', 'lost'] as const)('a date that is %s, then a newer success: the newer one is stored and shown', async (how) => {
    await openWithCopy()
    await enter('2026-02-01'); await enter('2026-03-01')
    await sent.shift()!.answer(how)
    await sent.shift()!.answer('ok')
    expect([saved.copy, item()!.due_date]).toEqual(['2026-03-01', '2026-03-01'])
  })
  it('several changes, then no date: it stays empty', async () => {
    await openWithCopy()
    for (const date of ['2026-02-01', '2026-03-01', '2026-04-01', '']) await enter(date)
    await answerNewestFirst()
    expect([saved.copy, item()!.due_date]).toEqual([null, null])
  })
  it('a request that throws puts the date back, and the next one works', async () => {
    await openWithCopy()
    await enter('2026-02-01')
    await answerNewestFirst('lost')
    expect(item()!.due_date).toBe('2026-01-10')
    expect(h.toastError).toHaveBeenCalledWith('Failed to update due date')
    h.save = ((next) => (id: string, date: string | null) => { h.save = next; void id; void date; throw new Error('no client') })(h.save!)
    await enter('2026-02-02')
    expect(item()!.due_date).toBe('2026-01-10')
    await enter('2026-02-03')
    await answerNewestFirst()
    expect([saved.copy, item()!.due_date]).toEqual(['2026-02-03', '2026-02-03'])
  })
  it('the realtime echo of an earlier date does not stay on screen', async () => {
    await openWithCopy()
    await enter('2026-02-01'); await enter('2026-03-01')
    await sent.shift()!.answer('ok')
    realtime('2026-02-01')
    await answerNewestFirst()
    expect([saved.copy, item()!.due_date]).toEqual(['2026-03-01', '2026-03-01'])
  })
  it("someone else's later date stays on screen", async () => {
    await openWithCopy()
    await enter('2026-02-01')
    realtime('2026-05-05')
    await answerNewestFirst()
    expect(item()!.due_date).toBe('2026-05-05')
  })
  it('opening another retro still saves the newest date, and shows nothing there', async () => {
    await openWithCopy()
    await enter('2026-02-01'); await enter('2026-03-01')
    act(() => useRetroStore.getState().setRetro(retro('retro-b', config('Other', { x: 'pending' }))))
    cleanup()
    const before = useRetroStore.getState().actionItems
    await answerNewestFirst()
    expect(saved.copy).toBe('2026-03-01')
    expect(useRetroStore.getState().actionItems).toEqual(before)
    expect(h.toastError).not.toHaveBeenCalled()
  })
  it('another action does not wait', async () => {
    await openWithCopy()
    act(() => useRetroStore.getState().setActionItems([carried, { ...carried, id: 'other', content: 'Other' }]))
    await enter('2026-02-01'); await enter('2026-02-02', 'Other')
    expect(sent.map((r) => r.id)).toEqual(['copy', 'other'])
    await answerNewestFirst()
    expect(saved).toEqual({ copy: '2026-02-01', other: '2026-02-02' })
  })
  it('says nothing about an action that was deleted meanwhile', async () => {
    await openWithCopy()
    await enter('2026-02-01')
    act(() => useRetroStore.getState().removeActionItem('copy'))
    await answerNewestFirst('refused')
    expect(h.toastError).not.toHaveBeenCalled()
  })
})
