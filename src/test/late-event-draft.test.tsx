/** CR-02: the text somebody is writing survives late events; the real board, write phase and store. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import RetroBoardPage from '@/app/retro/[id]/board/page'
import { useRetroStore } from '@/lib/store/retro-store'

vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } }) }))
vi.mock('@/app/actions/retro', () => ({}))
vi.mock('@/app/actions/card', () => ({}))
vi.mock('@/components/retro/phases/review-phase', () => ({ default: () => <p>review</p> }))
vi.mock('@/components/retro/phases/group-phase', () => ({ default: () => <p>group</p> }))
vi.mock('@/components/retro/phases/vote-phase', () => ({ default: () => null }))
vi.mock('@/components/retro/phases/discuss-phase', () => ({ default: () => null }))
vi.mock('@/components/retro/phase-transition-overlay', () => ({ PhaseTransitionOverlay: () => null }))

const START = '2026-01-01T10:20:00.000Z'
const EARLIER = '2026-01-01T10:00:00.000Z'
const LATER = '2026-01-01T10:40:00.000Z'
const row = (phase: string, phase_started_at: string | null, more: object = {}) =>
  ({ id: 'r1', phase, phase_started_at, template_type: 'start-stop-continue', moderator_id: 'u2', created_by: 'u2', config: {}, ...more }) as never
const receive = (r: never) => act(async () => { useRetroStore.getState().applyServerRetro(r); await new Promise((d) => setTimeout(d, 30)) })
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const TEXT = 'Not sent yet'

beforeEach(async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  useRetroStore.getState().setRetro(row('write', START))
  await act(async () => { render(<RetroBoardPage />) })
  fireEvent.click(screen.getAllByText('Add Card')[0])
  fireEvent.change(box()!, { target: { value: TEXT } })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); useRetroStore.getState().reset() })

it.each([
  ['the phase before', () => row('review', EARLIER)],
  ['the lobby', () => row('lobby', null)],
  ['a phase further on, visited earlier', () => row('group', EARLIER)],
  ['an earlier visit of this phase', () => row('write', EARLIER)],
  ['this visit (a new timer and moderator)', () => row('write', START, { moderator_id: 'u3', config: { phaseTimers: { write: 9 } } })],
])('an event of %s leaves the text alone', async (_name, late) => {
  const before = box()
  await receive(late())
  expect(box()).toBe(before)
  expect(box()?.value).toBe(TEXT)
})

it('guard: a real move does change the screen', async () => {
  await receive(row('group', LATER))
  await vi.waitFor(() => expect(screen.getByText('group')).toBeTruthy())
})
