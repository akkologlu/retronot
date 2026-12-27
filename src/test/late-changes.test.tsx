/**
 * Changes the database refuses because the retro has moved on (075): the pages say so,
 * and show what is saved instead of what was tried. All data is synthetic.
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import GroupPhase from '@/components/retro/phases/group-phase'
import { refusalText, retroMovedOn } from '@/lib/refusal'
import { useRetroStore } from '@/lib/store/retro-store'
import type { Database } from '@/types/supabase'

type Tables = Database['public']['Tables']
type Answer = { data: unknown; error: { message: string; hint?: string } | null }

const ME = '00000000-0000-4000-8000-0000000000aa'
const LATE = { data: null, error: { message: 'Cards can only be moved while grouping', hint: 'phase' } }
const h = vi.hoisted(() => ({
  toastError: vi.fn(), rpc: vi.fn(async () => ({ error: null })), drops: new Map<string, { drop: (item: { id: string; groupId?: string }, monitor: unknown) => void }>(),
  answer: (() => ({ data: null, error: null })) as (table: string, op: string, id?: string) => unknown,
}))

vi.mock('sonner', () => ({ toast: { error: h.toastError, success: vi.fn() } }))
vi.mock('@/app/actions/retro', () => ({ setDiscussionCard: vi.fn(async () => ({ success: true })), revealCardAuthor: vi.fn() }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
// Dragging does not exist in jsdom: the test calls what a drop calls.
vi.mock('react-dnd', () => ({
  DndProvider: ({ children }: { children: React.ReactNode }) => children,
  useDragLayer: () => false,
  useDrag: () => [{ isDragging: false }, () => {}, () => {}],
  useDrop: (spec: () => never, [target]: string[]) => { h.drops.set(target, spec()); return [{ isOver: false }, () => {}] },
}))
vi.mock('react-dnd-multi-backend', () => ({ MultiBackend: {}, TouchTransition: {}, MouseTransition: {}, Preview: () => null, usePreview: () => ({ display: false }) }))
vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: { id: ME } } }) },
    rpc: h.rpc,
    from: (table: string) => {
      let op = '', id: string | undefined
      const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown, no: (e: unknown) => unknown) => Promise.resolve(h.answer(table, op, id)).then(ok, no) }
      for (const m of ['insert', 'update', 'delete', 'select', 'single', 'eq']) q[m] = (...a: string[]) => { if (m === 'eq') id = a[1]; else if (!op) op = m; return q }
      return q
    },
  }),
}))

const card = (id: string, group_id: string | null = null) =>
  ({ id, retro_id: 'r', author_id: null, participant_id: null, content: `Card ${id}`, column_name: 'Start', group_id, author_revealed: false, created_at: '2026-01-01T00:00:00Z' }) as Tables['retro_cards']['Row']
const open = (phase: string, more: object) => {
  useRetroStore.getState().reset()
  useRetroStore.setState({ retro: { id: 'r', team_id: 't', name: 'R', template_type: 'x', config: { customColumns: ['Start'] }, phase, created_by: ME, moderator_id: ME, archived_at: null, phase_started_at: null, current_discussion_card_id: 'a' } as unknown as Tables['retros']['Row'], ...more })
}
const groupsOf = () => Object.fromEntries(useRetroStore.getState().cards.map((c) => [c.id, c.group_id]))

beforeEach(() => { h.toastError.mockReset(); h.rpc.mockClear(); h.drops.clear() })
afterEach(() => { cleanup(); useRetroStore.getState().reset() })

/** Drops card a, which is in a group, on card b, which is not. */
async function merge(answer: (table: string, op: string, id?: string) => Answer) {
  h.answer = answer
  open('group', { cards: [card('a', 'old'), card('b')], groups: [{ id: 'old', retro_id: 'r', name: 'Old', created_at: '' }] })
  await act(async () => { render(<GroupPhase />) })
  await act(async () => { h.drops.get('b')!.drop({ id: 'a', groupId: 'old' }, { getSourceClientOffset: () => null, didDrop: () => false }) })
}
const made = { id: 'new', retro_id: 'r', name: 'Group', created_at: '' }
const saved = { data: null, error: null }

it('only a refusal because of the phase is told in the words of the database', () => {
  expect([retroMovedOn(LATE.error), retroMovedOn({ message: 'x' }), retroMovedOn(null)]).toEqual([true, false, false])
  expect(refusalText(LATE.error, 'Failed')).toBe('Cards can only be moved while grouping')
  expect(refusalText({ message: 'permission denied for table retro_cards' }, 'Failed')).toBe('Failed')
})

it('two cards become a group when everything is saved', async () => {
  await merge((table) => (table === 'retro_groups' ? { data: made, error: null } : saved))
  expect(groupsOf()).toEqual({ a: 'new', b: 'new' })
  expect(h.rpc).toHaveBeenCalledWith('dissolve_group_if_empty', { p_group_id: 'old' })
  expect(h.toastError).not.toHaveBeenCalled()
})
it.each([
  ['the group', (table: string) => (table === 'retro_groups' ? LATE : saved), { a: 'old', b: null }],
  ['both cards', (table: string) => (table === 'retro_groups' ? { data: made, error: null } : LATE), { a: 'old', b: null }],
  ['one of the cards', (table: string, _op: string, id?: string) => (table === 'retro_groups' ? { data: made, error: null } : id === 'a' ? LATE : saved), { a: 'old', b: 'new' }],
])('dropped too late, only what was saved is shown: refused is %s', async (_what, answer, shown) => {
  await merge(answer)
  expect(groupsOf()).toEqual(shown)
  expect(h.toastError).toHaveBeenCalledTimes(1)
  expect(h.toastError).toHaveBeenCalledWith('Cards can only be moved while grouping')
  expect(h.rpc).not.toHaveBeenCalled()
})

it('an action whose deletion is refused stays on screen', async () => {
  const action = { id: 'x', retro_id: 'r', card_id: 'a', content: 'Do it', completed: false, resolution: null, assigned_to_user_id: null, due_date: null, created_at: '2026-01-01T00:00:00Z' } as unknown as Tables['action_items']['Row']
  h.answer = (_table, op) => (op === 'delete' ? { data: null, error: { message: 'Action items can no longer be deleted: the retro has moved on', hint: 'phase' } } : { data: null, error: null })
  open('discuss', { cards: [card('a')], actionItems: [action] })
  await act(async () => { render(<DiscussPhase />) })
  await act(async () => { fireEvent.click(screen.getByLabelText(/^Delete/)) })
  expect(useRetroStore.getState().actionItems).toEqual([action])
  expect(h.toastError).toHaveBeenCalledWith('Action items can no longer be deleted: the retro has moved on')
})
