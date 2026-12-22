import { render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import InvitePage from '@/app/invite/[token]/page'

const h = vi.hoisted(() => ({ rpc: vi.fn(), getUser: vi.fn(), from: vi.fn() }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({ rpc: h.rpc, from: h.from, auth: { getUser: h.getUser } }),
}))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))

const open = async (retroId?: string) =>
  render(await InvitePage({ params: Promise.resolve({ token: 'code-1' }), searchParams: Promise.resolve({ retroId }) }))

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
    ['unknown or expired code', { data: null, error: null }],
    ['failed lookup', { data: null, error: { message: 'x' } }],
  ])('%s: offers no way to join', async (_, answer) => {
    h.rpc.mockResolvedValue(answer)
    await open()
    expect(screen.getByText('Invalid or expired invite link')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Join/ })).toBeNull()
  })
})
