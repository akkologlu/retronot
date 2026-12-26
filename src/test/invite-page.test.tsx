import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { redirect } from 'next/navigation'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InvitePage from '@/app/invite/[token]/page'

const h = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc: h.rpc, from: h.from, auth: { getUser: h.getUser } }),
}))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const open = async (retroId?: string) =>
  render(await InvitePage({ params: Promise.resolve({ token: 'code-1' }), searchParams: Promise.resolve({ retroId }) }))

afterEach(cleanup)
beforeEach(() => {
  vi.clearAllMocks()
  h.rpc.mockResolvedValue({ data: 'Engineering', error: null })
  h.getUser.mockResolvedValue({ data: { user: { id: 'u1', email: 'u1@example.test' } } })
})

describe('invite page', () => {
  it('names the team of this one code and reads no table for it', async () => {
    await open()
    expect(screen.getByText('Engineering')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Join Team/ })).toBeInTheDocument()
    expect(h.rpc.mock.calls).toEqual([['invite_team_name', { p_token: 'code-1' }]])
    expect(h.from).not.toHaveBeenCalled()
  })

  it('sends visitors who are not signed in to the login and back', async () => {
    h.getUser.mockResolvedValue({ data: { user: null } })
    await open('r1')
    expect(screen.getByRole('link', { name: 'Login to Join' })).toHaveAttribute('href', '/login?next=/invite/code-1?retroId=r1')
  })

  it.each([
    ['refused', 'r1', { message: 'Invalid or expired invite token' }, '/invite/code-1?retroId=r1'],
    ['refused', undefined, { message: 'Invalid or expired invite token' }, '/invite/code-1'],
    ['accepted', undefined, null, '/dashboard'],
    ['accepted', 'r1', null, '/retro/r1'],
  ])('joining is %s (retro %s)', async (_, retroId, error, target) => {
    await open(retroId)
    expect(h.rpc).toHaveBeenCalledTimes(1) // looking makes nobody a member
    h.rpc.mockResolvedValue({ data: null, error })
    fireEvent.click(screen.getByRole('button', { name: /Join/ }))
    await waitFor(() => expect(redirect).toHaveBeenCalledWith(target))
    expect(vi.mocked(redirect).mock.calls[0]).toEqual([target]) // the real one ends the action here
    expect(h.from).not.toHaveBeenCalled() // opening the retro decides whether somebody takes part
  })

  it.each([
    ['unknown or expired code', { data: null, error: null }],
    ['failed lookup', { data: null, error: { message: 'x' } }],
  ])('%s: offers no way to join', async (_, answer) => {
    h.rpc.mockResolvedValue(answer)
    await open()
    expect(screen.getByText('Invalid or expired invite link')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Join/ })).toBeNull()
  })
})
