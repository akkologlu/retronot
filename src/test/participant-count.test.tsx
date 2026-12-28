/** RN-011: every place that shows a number of participants, over the same store: three have joined, one is online. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { Suspense } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transferModerator } from '@/app/actions/retro'
import LobbyPage from '@/app/retro/[id]/lobby/page'
import { ParticipantsButton, ParticipantsSidebar } from '@/components/retro/participants-sidebar'
import WritePhase from '@/components/retro/phases/write-phase'
import { usePresenceStore } from '@/lib/store/presence-store'
import { useRetroStore } from '@/lib/store/retro-store'

vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } }) }))
vi.mock('@/app/actions/retro', () => ({ transferModerator: vi.fn() }))
vi.mock('@/app/actions/team', () => ({ createInviteLink: vi.fn() }))
vi.mock('@/app/actions/card', () => ({}))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }))
vi.mock('next-themes', () => ({ useTheme: () => ({ theme: 'light', setTheme: vi.fn() }) }))

const retro = (phase: string) => ({ id: 'r1', phase, template_type: 'start-stop-continue', moderator_id: 'u1', created_by: 'u1', config: {} })
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  usePresenceStore.setState({ presence: 'synced' })
  useRetroStore.setState({
    userId: 'u1',
    participants: ['u1', 'u2', 'u3'].map((user_id, i) => ({
      id: `p${i}`, user_id, online: i === 0, joined_at: `2026-01-01T00:0${i}:00Z`, users: { full_name: user_id },
    })) as never,
  })
})
afterEach(() => { cleanup(); usePresenceStore.setState(usePresenceStore.getInitialState()); vi.mocked(transferModerator).mockReset(); vi.unstubAllGlobals(); useRetroStore.getState().reset() })
const show = (ui: React.ReactElement) => act(async () => { render(<Suspense>{ui}</Suspense>) })

it('the write phase says how many are online, not how many ever joined', async () => {
  useRetroStore.setState({ retro: retro('write') as never })
  await show(<WritePhase />)
  expect(screen.getByText(/^Participants/).textContent).toBe('Participants (1/3 online)')
})

it('the two "Participants (n)" headings of the lobby show the same number', async () => {
  useRetroStore.setState({ retro: retro('lobby') as never })
  await show(<><ParticipantsSidebar /><LobbyPage params={Promise.resolve({ id: 'r1' })} /></>)
  const numbers = screen.getAllByText(/^Participants \(/).map((e) => e.textContent)
  expect(numbers.length).toBeGreaterThan(1)
  expect(new Set(numbers).size).toBe(1)
})

it('guard: the mobile button counts who is online', async () => {
  useRetroStore.setState({ retro: retro('write') as never })
  await show(<ParticipantsButton />)
  expect(screen.getByLabelText('Show participants').textContent).toBe('1Participants')
})

it('while voting, how many votes are left is shown for oneself only', async () => {
  useRetroStore.setState({ retro: { ...retro('vote'), config: { voteLimit: 4 } } as never, votes: [{ id: 'v1', participant_id: 'p0', card_id: 'c1' }] as never })
  await show(<ParticipantsSidebar />)
  const dots = [...document.querySelectorAll('.rounded-full.h-1\\.5')]
  expect(dots.map((d) => d.className.includes('bg-primary'))).toEqual([true, true, true, false, true, true, true, false]) // beside the board, and in the drawer of a phone
})

describe('somebody who has left the team (their profile cannot be read any more)', () => {
  const inTeam = (phase: string, more: object = {}) => useRetroStore.setState((s) => ({
    retro: { ...retro(phase), team_id: 't1', ...more } as never,
    participants: s.participants.map((p) => (p.user_id === 'u3' ? { ...p, users: null } : p)) as never,
  }))
  it.each(['lobby', 'write'])('is not listed or counted while the retro is running: %s', async (phase) => {
    inTeam(phase)
    usePresenceStore.setState({ presence: 'disconnected' })
    await show(phase === 'lobby' ? <><ParticipantsSidebar /><ParticipantsButton /><LobbyPage params={Promise.resolve({ id: 'r1' })} /></> : <><ParticipantsSidebar /><ParticipantsButton /><WritePhase /></>)
    for (const e of screen.getAllByText(/^Participants \(/)) expect(e.textContent).toMatch(/^Participants \(2\)/)
    expect(screen.getByLabelText('Show participants').textContent).toBe('2Participants')
    expect(screen.getAllByText('u2').length).toBeGreaterThan(0)
    expect(screen.queryByText(/u3|Former member|Anonymous/)).toBeNull()
    expect(screen.queryByText('User')).toBeNull()
  })
  it.each([['finished', 'summary', {}], ['archived', 'discuss', { archived_at: '2026-01-02T00:00:00Z' }]])('still counts in a retro that is %s', async (_what, phase, more) => {
    inTeam(phase, more)
    await show(<ParticipantsSidebar />)
    expect(screen.getAllByText(/^Participants \(/)[0].textContent).toBe('Participants (1/3 online)')
    expect(screen.getAllByText('Former member').length).toBeGreaterThan(0)
  })
  it('guard: guests, rows without a profile and retros without a team stay as they are', async () => {
    inTeam('write')
    useRetroStore.setState((s) => ({ participants: [
      s.participants[0], { ...s.participants[1], users: undefined }, { ...s.participants[2], user_id: null, guest_name: 'Guest', users: null },
    ] as never }))
    await show(<ParticipantsSidebar />)
    expect(screen.getAllByText(/^Participants \(/)[0].textContent).toBe('Participants (1/3 online)')
    expect(screen.getAllByText('Guest').length).toBeGreaterThan(0)
    cleanup()
    inTeam('write', { team_id: null })
    await show(<ParticipantsSidebar />)
    expect(screen.getAllByText(/^Participants \(/)[0].textContent).toBe('Participants (1/3 online)')
  })
})

describe.each([['connecting', 'Connecting…'], ['disconnected', 'Reconnecting…']] as const)('%s', (presence, label) => {
  beforeEach(() => usePresenceStore.setState({ presence, presentUserIds: [] }))

  it('lobby, sidebar and write phase give the number who joined and the state of the connection', async () => {
    useRetroStore.setState({ retro: retro('lobby') as never })
    await show(<><ParticipantsSidebar /><LobbyPage params={Promise.resolve({ id: 'r1' })} /><WritePhase /></>)
    const texts = screen.getAllByText(/^Participants \(/).map((e) => e.textContent)
    expect(texts.length).toBe(4) // sidebar (mobile and desktop), lobby, write phase
    expect(new Set(texts)).toEqual(new Set([`Participants (3) ${label}`]))
  })
  it('nobody is called online or offline, and everybody who joined is listed', async () => {
    useRetroStore.setState({ retro: retro('lobby') as never })
    await show(<><ParticipantsSidebar /><LobbyPage params={Promise.resolve({ id: 'r1' })} /></>)
    expect(screen.queryByText(/^(Online|Offline)$/)).toBeNull()
    for (const name of ['u1', 'u2', 'u3']) expect(screen.getAllByText(name)).toHaveLength(3)
    expect(document.querySelector('.bg-green-500')).toBeNull()
  })
  it('the moderator role is offered to nobody', async () => {
    useRetroStore.setState({ retro: retro('write') as never })
    await show(<ParticipantsSidebar />)
    expect(screen.queryByLabelText(/^Make /)).toBeNull()
    fireEvent.click(screen.getAllByText('Leave session')[0])
    expect(screen.getByRole('dialog').textContent).toMatch(/not known who else is online/)
  })
})

describe('handing over the role', () => {
  // u2 has just left: still counted as online for a moment, but not there.
  beforeEach(() => {
    useRetroStore.setState((s) => ({ retro: retro('write') as never, participants: s.participants.map((p) => ({ ...p, online: true })) }))
    usePresenceStore.setState({ presence: 'synced', presentUserIds: ['u1', 'u3'] })
  })

  it('is offered only to people who are there', async () => {
    await show(<ParticipantsSidebar />)
    expect(screen.getAllByLabelText(/^Make /).map((e) => e.ariaLabel ?? e.getAttribute('aria-label'))).toEqual(['Make u3 moderator', 'Make u3 moderator'])
    fireEvent.click(screen.getAllByText('Leave session')[0])
    expect(screen.getByRole('dialog').textContent).toMatch(/pass to u3/)
  })
  it('a lost connection while leaving does not lock the dialog', async () => {
    vi.mocked(transferModerator).mockRejectedValue(new TypeError('Failed to fetch'))
    await show(<ParticipantsSidebar />)
    fireEvent.click(screen.getAllByText('Leave session')[0])
    fireEvent.click(screen.getByText('Leave'))
    await waitFor(() => expect(transferModerator).toHaveBeenCalledWith('r1', 'u3'))
    await waitFor(() => expect((screen.getByText('Cancel') as HTMLButtonElement).disabled).toBe(false))
  })
  // The database refuses a handover there (migration 068); leaving must not depend on it.
  it.each([['finished', { phase: 'summary' }], ['archived', { archived_at: '2026-01-02T00:00:00Z' }]])('is not offered in a retro that is %s, and leaving does not try it', async (what, values) => {
    useRetroStore.setState({ retro: { ...retro('write'), ...values } as never })
    await show(<ParticipantsSidebar />)
    expect(screen.queryByLabelText(/^Make /)).toBeNull()
    if (what === 'finished') return // has no "Leave session"
    fireEvent.click(screen.getAllByText('Leave session')[0])
    expect(screen.getByRole('dialog').textContent).not.toMatch(/moderator/)
    await act(async () => { fireEvent.click(screen.getByText('Leave')) })
    expect(transferModerator).not.toHaveBeenCalled()
  })
})
