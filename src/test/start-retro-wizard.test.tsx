/** Starting a retro twice by accident must not create two of them: the attempts carry one id. */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import StartRetroWizard from '@/components/dashboard/start-retro-wizard'

const h = vi.hoisted(() => ({ create: vi.fn() }))
vi.mock('@/app/actions/retro', () => ({ createRetro: h.create }))
vi.mock('@/app/actions/team', () => ({ createTeam: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('@/lib/supabase/client', () => {
  const query = { select: () => query, eq: () => query, in: () => query, order: async () => ({ data: [] }), then: (ok: (v: unknown) => void) => ok({ data: [] }) }
  return { createClient: () => ({ from: () => query, auth: { getUser: async () => ({ data: { user: null } }) } }) }
})

const next = () => fireEvent.click(screen.getByRole('button', { name: /^(Next|Continue)$/ }))
const start = () => fireEvent.click(screen.getByRole('button', { name: 'Start Retro' }))
const ids = () => h.create.mock.calls.map(([form]) => (form as FormData).get('requestId'))
const fill = () => {
  fireEvent.click(screen.getByText('Falcon'))
  next()
  next()
  fireEvent.change(screen.getByLabelText('Retro name'), { target: { value: 'Sprint 24' } })
  next()
}

beforeEach(() => h.create.mockReset().mockResolvedValue({ error: 'no answer' }))

it('keeps the id for another attempt, and takes a new one after closing', async () => {
  render(<StartRetroWizard teams={[{ id: 't1', name: 'Falcon' }, { id: 't2', name: 'Orion' }]} open onOpenChange={() => {}} />)
  fill()
  start()
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start Retro' })).toBeEnabled())
  start()
  await waitFor(() => expect(h.create).toHaveBeenCalledTimes(2))
  await waitFor(() => expect(screen.getByRole('button', { name: 'Start Retro' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  fill()
  start()
  await waitFor(() => expect(h.create).toHaveBeenCalledTimes(3))
  const [first, second, third] = ids()
  expect(first).toMatch(/^[0-9a-f-]{36}$/)
  expect(second).toBe(first)
  expect(third).not.toBe(first)
})
