// Discussion phase ordering and moderator navigation, observed through the
// rendered component with the real retro store. Supabase, server actions and
// the phase controls are mocked; all data is synthetic.
import { StrictMode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DiscussPhase from '@/components/retro/phases/discuss-phase'
import { useRetroStore } from '@/lib/store/retro-store'
import type { Database } from '@/types/supabase'

type Tables = Database['public']['Tables']
type Card = Tables['retro_cards']['Row']
type Vote = Tables['retro_votes']['Row']
type Group = Tables['retro_groups']['Row']
type Retro = Tables['retros']['Row']

const mocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  setDiscussionCard: vi.fn(),
  revealCardAuthor: vi.fn(),
}))

vi.mock('@/lib/supabase/client', () => ({
  createClient: () => ({ auth: { getUser: mocks.getUser }, from: vi.fn() }),
}))
vi.mock('@/app/actions/retro', () => ({
  setDiscussionCard: mocks.setDiscussionCard,
  revealCardAuthor: mocks.revealCardAuthor,
}))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))

const MODERATOR = '00000000-0000-4000-8000-0000000000aa'
const PARTICIPANT = '00000000-0000-4000-8000-0000000000bb'

const card = (id: string, groupId: string | null = null): Card => ({
  id,
  retro_id: 'retro-1',
  author_id: null,
  participant_id: null,
  content: `Card ${id}`,
  column_name: 'Went well',
  group_id: groupId,
  author_revealed: false,
  created_at: '2026-01-01T00:00:00Z',
})

let voteSeq = 0
const votesFor = (cardId: string, count: number): Vote[] =>
  Array.from({ length: count }, () => ({
    id: `vote-${++voteSeq}`,
    retro_id: 'retro-1',
    card_id: cardId,
    participant_id: `p-${voteSeq}`,
    created_at: '2026-01-01T00:00:00Z',
  }))

const group = (id: string): Group => ({ id, retro_id: 'retro-1', name: `Group ${id}`, created_at: '2026-01-01T00:00:00Z' })

const retro = (current: string | null = null): Retro =>
  ({
    id: 'retro-1',
    team_id: 'team-1',
    name: 'Synthetic retro',
    template_type: 'start_stop',
    config: {},
    phase: 'discuss',
    created_by: MODERATOR,
    moderator_id: MODERATOR,
    created_at: '2026-01-01T00:00:00Z',
    current_discussion_card_id: current,
    archived_at: null,
    phase_started_at: null,
  }) as Retro

function setup({
  cards,
  votes,
  groups = [],
  current = null,
  userId = MODERATOR,
  strict = false,
  allRead = true,
}: {
  cards: Card[]
  votes: Vote[]
  groups?: Group[]
  current?: string | null
  userId?: string
  strict?: boolean
  allRead?: boolean
}) {
  useRetroStore.getState().reset()
  useRetroStore.setState({ retro: retro(current), cards, votes, groups, votesComplete: allRead })
  mocks.getUser.mockResolvedValue({ data: { user: { id: userId } } })
  return render(strict ? <StrictMode><DiscussPhase /></StrictMode> : <DiscussPhase />)
}

const ALL_IDS = ['a', 'b', 'c', 'd', 'x', 'y', 'z', 'g1', 'g2', 's']

/** Ids of the cards currently shown as the discussion topic. */
const topic = () => ALL_IDS.filter((id) => screen.queryByText(`Card ${id}`)).join('+')
const position = () => screen.queryByText(/^Topic \d+ of \d+$/)?.textContent
const current = () => useRetroStore.getState().retro?.current_discussion_card_id ?? null
const nextButton = () => screen.queryByRole('button', { name: 'Next' })
const previousButton = () => screen.queryByRole('button', { name: 'Previous' })

/** Waits until the moderator has selected a first card and the controls are idle. */
async function waitForModeratorStart() {
  await waitFor(() => expect(mocks.setDiscussionCard).toHaveBeenCalled())
  await waitFor(() => expect(previousButton()).not.toBeNull())
  await waitFor(() => expect(nextButton()?.hasAttribute('disabled') ?? false).toBe(false))
}

/** Clicks Next until the last topic and returns every topic visited, in order. */
async function walkForward() {
  const visited = [topic()]
  while (nextButton()) {
    const before = topic()
    fireEvent.click(nextButton()!)
    await waitFor(() => expect(topic()).not.toBe(before))
    await waitFor(() => expect(nextButton()?.hasAttribute('disabled') ?? false).toBe(false))
    visited.push(topic())
  }
  return visited
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 30)))

beforeEach(() => {
  voteSeq = 0
  mocks.setDiscussionCard.mockReset().mockResolvedValue({ success: true })
  mocks.getUser.mockReset()
})

afterEach(() => {
  cleanup()
  useRetroStore.getState().reset()
})

describe('discussion order', () => {
  it('starts with the most voted card and follows descending vote counts', async () => {
    setup({
      cards: [card('a'), card('b'), card('c')],
      votes: [...votesFor('a', 1), ...votesFor('b', 3), ...votesFor('c', 2)],
    })
    await waitForModeratorStart()

    expect(await walkForward()).toEqual(['b', 'c', 'a'])
  })

  it('orders equal vote counts the same way regardless of input order', async () => {
    const orders: string[][] = []
    for (const ids of [['x', 'y', 'z'], ['z', 'x', 'y']]) {
      setup({ cards: ids.map((id) => card(id)), votes: ids.flatMap((id) => votesFor(id, 1)) })
      await waitForModeratorStart()
      orders.push(await walkForward())
      cleanup()
    }

    expect(orders[0]).toHaveLength(3)
    expect(orders[1]).toEqual(orders[0])
  })

  it('ranks a group by the combined votes of its cards', async () => {
    // Each grouped card has fewer votes than the single card, but together more.
    setup({
      cards: [card('g1', 'grp'), card('g2', 'grp'), card('s')],
      votes: [...votesFor('g1', 2), ...votesFor('g2', 2), ...votesFor('s', 3)],
      groups: [group('grp')],
    })
    await waitForModeratorStart()

    expect(result()).toBe('Group grp2 cards, voted on together4 votes')
    // Voted on before they were put together: these votes are not hidden.
    expect(screen.getAllByText('2 of 4')).toHaveLength(2)
    expect(await walkForward()).toEqual(['g1+g2', 's'])
  })

  const result = () => screen.queryByTestId('group-result')?.textContent
  const badges = () => screen.queryAllByText(/^\d+ votes?$/).length
  it.each([0, 1, 19])('says once that a group has %i votes, before its first card', async (count) => {
    // As the page saves them: for the oldest card, which stands for the group.
    setup({ cards: [card('g1', 'grp'), card('g2', 'grp')], votes: votesFor('g1', count), groups: [group('grp')] })
    await waitFor(() => expect(result()).toBe(`Group grp2 cards, voted on together${count} ${count === 1 ? 'vote' : 'votes'}`))
    expect(badges()).toBe(1)
    expect(screen.queryByText(/ of \d+$/, { selector: 'span' })).toBeNull()
    expect(screen.getByTestId('group-result').compareDocumentPosition(screen.getByText('Card g1')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
  it('the moderator and a participant read the same, and a single card keeps its own votes', async () => {
    const read = async (as?: string) => {
      setup({ cards: [card('g1', 'grp'), card('g2', 'grp'), card('s')], votes: [...votesFor('g1', 3), ...votesFor('s', 3)], groups: [group('grp')], ...(as ? { userId: as } : {}) })
      await settle()
      const seen = [result(), topic(), badges()]
      cleanup()
      return seen
    }
    const seen = await read()
    expect(seen).toEqual(['Group grp2 cards, voted on together3 votes', 'g1+g2', 1]) // a tie: the group stands first
    expect(await read(PARTICIPANT)).toEqual(seen)
    setup({ cards: [card('s')], votes: votesFor('s', 3) })
    await settle()
    expect([result(), badges()]).toEqual([undefined, 1])
  })

  it('keeps the established order when votes change during the discussion', async () => {
    const cards = [card('a'), card('b'), card('c')]
    setup({ cards, votes: [...votesFor('a', 3), ...votesFor('b', 2), ...votesFor('c', 1)] })
    await waitForModeratorStart()
    expect(topic()).toBe('a')

    act(() => {
      useRetroStore.setState({ votes: [...useRetroStore.getState().votes, ...votesFor('c', 5)] })
    })
    await settle()

    expect(topic()).toBe('a')
    expect(position()).toBe('Topic 1 of 3')
    expect(await walkForward()).toEqual(['a', 'b', 'c'])
  })

  it('initializes once cards arrive after an empty start, then keeps that order', async () => {
    setup({ cards: [], votes: [] })
    expect(await screen.findByText('No cards to discuss.')).toBeTruthy()
    await settle()
    expect(mocks.setDiscussionCard).not.toHaveBeenCalled()

    act(() => {
      useRetroStore.setState({ cards: [card('a'), card('b')], votes: [...votesFor('a', 1), ...votesFor('b', 2)] })
    })
    await waitForModeratorStart()
    expect(mocks.setDiscussionCard).toHaveBeenCalledWith('retro-1', 'b')

    act(() => {
      useRetroStore.setState({ votes: [...useRetroStore.getState().votes, ...votesFor('a', 4)] })
    })
    await settle()
    expect(await walkForward()).toEqual(['b', 'a'])
  })
})

describe('moderator initialization', () => {
  it('selects the first card exactly once when no card is current', async () => {
    setup({ cards: [card('a'), card('b')], votes: [...votesFor('a', 2), ...votesFor('b', 1)] })
    await waitForModeratorStart()
    expect(mocks.setDiscussionCard).toHaveBeenCalledTimes(1)
    expect(mocks.setDiscussionCard).toHaveBeenCalledWith('retro-1', 'a')
    expect(current()).toBe('a')

    // Later renders, including a cleared current card, do not initialize again.
    act(() => {
      useRetroStore.setState({ votes: [...useRetroStore.getState().votes, ...votesFor('b', 3)] })
    })
    act(() => {
      useRetroStore.setState({ retro: retro(null) })
    })
    await settle()
    expect(mocks.setDiscussionCard).toHaveBeenCalledTimes(1)
  })

  it('never selects or changes the card for a non-moderator', async () => {
    setup({
      cards: [card('a'), card('b')],
      votes: [...votesFor('a', 2), ...votesFor('b', 1)],
      userId: PARTICIPANT,
    })
    expect(await screen.findByText('Waiting for moderator to navigate...')).toBeTruthy()

    act(() => {
      useRetroStore.setState({ votes: [...useRetroStore.getState().votes, ...votesFor('b', 3)] })
    })
    await settle()

    expect(mocks.setDiscussionCard).not.toHaveBeenCalled()
    expect(current()).toBeNull()
    expect(nextButton()).toBeNull()
    expect(previousButton()).toBeNull()
  })

  it('respects a card that is already current', async () => {
    setup({
      cards: [card('a'), card('b'), card('c')],
      votes: [...votesFor('a', 3), ...votesFor('b', 2), ...votesFor('c', 1)],
      current: 'b',
    })
    expect(await screen.findByText('Topic 2 of 3')).toBeTruthy()
    await waitFor(() => expect(nextButton()).not.toBeNull())
    await settle()

    expect(topic()).toBe('b')
    expect(mocks.setDiscussionCard).not.toHaveBeenCalled()
  })
})

describe('navigation', () => {
  it('moves forward and back through the frozen order', async () => {
    setup({ cards: [card('a'), card('b'), card('c')], votes: [...votesFor('a', 3), ...votesFor('b', 2), ...votesFor('c', 1)] })
    await waitForModeratorStart()

    act(() => {
      useRetroStore.setState({ votes: [...useRetroStore.getState().votes, ...votesFor('c', 9)] })
    })
    expect(await walkForward()).toEqual(['a', 'b', 'c'])

    fireEvent.click(previousButton()!)
    await waitFor(() => expect(topic()).toBe('b'))
    expect(mocks.setDiscussionCard).toHaveBeenLastCalledWith('retro-1', 'b')
  })
})

describe('React Strict Mode', () => {
  it('renders without a render loop and initializes the first card once', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    setup({ cards: [card('a'), card('b')], votes: [...votesFor('a', 1), ...votesFor('b', 2)], strict: true })
    await waitForModeratorStart()
    await settle()

    expect(topic()).toBe('b')
    expect(mocks.setDiscussionCard).toHaveBeenCalledTimes(1)
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/Too many re-renders|Maximum update depth/)
    errors.mockRestore()
  })
})

describe('a card change that is refused', () => {
  const START = '2026-01-01T10:00:00.000Z'
  const LATER = '2026-01-01T10:20:00.000Z'
  const send = vi.fn(async () => 'ok')
  let refuse: () => void
  beforeEach(async () => {
    setup({ cards: [card('a'), card('b')], votes: [...votesFor('a', 2), ...votesFor('b', 1)], current: 'a' })
    act(() => useRetroStore.setState({ retro: { ...retro('a'), phase_started_at: START }, realtimeChannel: { send } as never }))
    await waitFor(() => expect(nextButton()).not.toBeNull())
    mocks.setDiscussionCard.mockImplementation(() => new Promise((resolve) => { refuse = () => resolve({ error: 'changed' }) }))
    fireEvent.click(nextButton()!)
    expect(current()).toBe('b')
    send.mockClear()
  })

  it('names the visit, and goes back to the card before', async () => {
    expect(mocks.setDiscussionCard).toHaveBeenLastCalledWith('retro-1', 'b', START)
    await act(async () => refuse())
    expect(current()).toBe('a')
    expect(send).toHaveBeenCalledOnce()
  })
  it.each([
    ['a card the new moderator has chosen', { current_discussion_card_id: 'c' }],
    ['a later discussion', { phase_started_at: LATER, current_discussion_card_id: 'b' }],
  ])('does not undo %s, here or for the others', async (_name, change) => {
    act(() => useRetroStore.setState((s) => ({ retro: { ...s.retro!, ...change } })))
    await act(async () => refuse())
    expect(current()).toBe(change.current_discussion_card_id)
    expect(send).not.toHaveBeenCalled()
  })
})

describe('until all votes are read', () => {
  const visible = (text: RegExp) => [...document.querySelectorAll('main, div, span')].some((e) => !e.children.length && text.test(e.textContent ?? '') && !e.closest('.invisible'))
  it('tells no total and no place, and nobody can go on from the own votes', async () => {
    const all = [...votesFor('a', 1), ...votesFor('b', 3)]
    setup({ cards: [card('a'), card('b'), card('c')], votes: all.slice(0, 1), current: 'b', allRead: false })
    await waitFor(() => expect(previousButton()).not.toBeNull())
    expect(topic()).toBe('b')
    expect([visible(/votes?$/), document.querySelector('.invisible')?.textContent]).toEqual([false, 'Topic 2 of 3'])
    expect([nextButton()?.hasAttribute('disabled'), previousButton()?.hasAttribute('disabled')]).toEqual([true, true])

    act(() => useRetroStore.setState({ votes: all, votesComplete: true }))
    expect(document.querySelector('.invisible')).toBeNull()
    expect([position(), document.body.textContent?.includes('3 votes')]).toEqual(['Topic 1 of 3', true])
    expect(nextButton()?.hasAttribute('disabled')).toBe(false)
  })
  it('the last place of the own votes does not offer to finish the retro', async () => {
    setup({ cards: [card('a'), card('b')], votes: votesFor('a', 1), current: 'b', allRead: false })
    await waitFor(() => expect(previousButton()).not.toBeNull())
    expect(nextButton()?.hasAttribute('disabled')).toBe(true) // in its place: Finish
  })
})

describe('the name on a revealed card', () => {
  const onCard = { selector: 'span.text-amber-700' } // the name is also in the list of assignees
  const late = { id: 'p-late', retro_id: 'retro-1', user_id: PARTICIPANT, users: { full_name: 'Late Comer', email: 'late@example.test', avatar_url: null } }
  const show = (revealed: boolean, participants: object[]) => {
    setup({ cards: [{ ...card('a'), author_id: PARTICIPANT, author_revealed: revealed }], votes: [], current: 'a' })
    // As the page opened, only the moderator was there.
    act(() => useRetroStore.setState({ participants: participants as never, participantUsers: { [MODERATOR]: { fullName: 'Mod Erator', avatarUrl: null } } }))
  }
  it('is shown for somebody who joined after this page was opened', async () => {
    show(true, [late])
    expect(await screen.findByText('Late Comer', onCard)).toBeTruthy()
  })
  it('appears as soon as their entry is known', async () => {
    show(true, [])
    expect(screen.queryByText('Late Comer', onCard)).toBeNull()
    act(() => useRetroStore.setState({ participants: [late] as never }))
    expect(await screen.findByText('Late Comer', onCard)).toBeTruthy()
  })
  it('is not shown before they reveal the card', async () => {
    show(false, [late])
    await settle()
    expect(screen.queryByText('Late Comer', onCard)).toBeNull()
  })
})
