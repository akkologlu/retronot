/** Ideas for a first card: only on this page, never in the text, and nothing that was written gets lost. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import WritePhase from '@/components/retro/phases/write-phase'
import { endRest, motionState } from '@/lib/engagement/motion'
import { BUBBLES, createDeck, PROMPTS } from '@/lib/engagement/prompts'
import { STICKERS } from '@/lib/engagement/catalog'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ create: vi.fn(), send: vi.fn(), rpc: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: h.rpc, auth: { getUser: async () => ({ data: { user: { id: 'u1' } } }) } }) }))
vi.mock('@/app/actions/card', () => ({ createCard: h.create, updateCardContent: () => new Promise(() => {}), deleteCard: () => new Promise(() => {}) }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))

const card = (id: string, author_id: string | null) => ({ id, retro_id: 'r1', column_name: 'Start', content: author_id ? 'Mine' : '', author_id, group_id: null, author_revealed: false, participant_id: null, created_at: '2026-01-01T00:00:00Z' })
const box = () => screen.queryByPlaceholderText('Type your thought...') as HTMLTextAreaElement | null
const columnOf = (el: Element) => el.closest('.rounded-xl')!.querySelector('h3')!.textContent
const ideas = () => screen.getAllByRole('button', { name: 'Need an idea?' })
const button = (name: string) => screen.getByRole('button', { name })
const thoughts = () => BUBBLES.map((b) => screen.queryByRole('button', { name: b.label })).filter((b) => b !== null)
const shown = () => screen.getByRole('group', { name: 'An idea for a card' }).querySelector('p')!.textContent!
const network = () => [h.create.mock.calls.length, h.send.mock.calls.length, h.rpc.mock.calls.length]

async function open(cards: object[] = [], userId: string | null = 'u1') {
  cleanup()
  useRetroStore.getState().reset()
  useRetroStore.getState().beginCardSync('r1')
  useRetroStore.setState({
    userId, cards: cards as never, realtimeChannel: { state: 'joined', send: h.send } as never,
    retro: { id: 'r1', phase: 'write', template_type: 'start-stop-continue', moderator_id: 'u1', created_by: 'u1', config: {}, phase_started_at: '2026-01-01T10:00:00.000Z' } as never,
  })
  await act(async () => { render(<WritePhase />) })
}
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('min-width'), addEventListener() {}, removeEventListener() {} }))
  useEngagementStore.setState(emptyEngagement, true)
  sessionStorage.clear()
  h.create.mockReset().mockReturnValue(new Promise(() => {}))
})
afterEach(() => { cleanup(); endRest(); vi.clearAllMocks(); vi.unstubAllGlobals(); useRetroStore.getState().reset() })

describe('the deck', () => {
  it('has at least sixty different questions, among them those of the bubbles', () => {
    expect(new Set(PROMPTS.map((p) => p.toLowerCase())).size).toBe(PROMPTS.length)
    expect(PROMPTS.length).toBeGreaterThanOrEqual(60)
    PROMPTS.forEach((p) => { expect(p).toMatch(/^[A-Z].*\?$/); expect(p.length).toBeLessThanOrEqual(90) })
    BUBBLES.forEach((b) => expect(PROMPTS).toContain(b.prompt))
  })
  it('repeats nothing before all were drawn, nor over the end of a round', () => {
    for (let round = 0; round < 20; round++) {
      const draw = createDeck(['a', 'b', 'c'])
      const all = Array.from({ length: 30 }, draw)
      for (let i = 0; i < 30; i += 3) expect(new Set(all.slice(i, i + 3)).size).toBe(3)
      all.slice(1).forEach((x, i) => expect(x).not.toBe(all[i]))
    }
  })
  it('draws, opens the box of its column and shows the question beside the text, not in it', async () => {
    await open()
    fireEvent.click(ideas()[1])
    const first = shown()
    fireEvent.click(button('Draw another'))
    const second = shown()
    expect(second).not.toBe(first)
    expect(box()).toBeNull()
    fireEvent.click(button('Write about it'))
    expect(columnOf(box()!)).toBe('Stop')
    expect(box()).toHaveFocus()
    expect(box()!.value).toBe('')
    expect(screen.getByTestId('idea-note').textContent).toContain(second)
    expect(network()).toEqual([0, 0, 0])
    fireEvent.change(box()!, { target: { value: 'My own words' } })
    await act(async () => { fireEvent.keyDown(box()!, { key: 'Enter' }) })
    expect(h.create.mock.calls.map((c) => c.slice(0, 3))).toEqual([['r1', 'My own words', 'Stop']])
    expect(JSON.stringify([h.create.mock.calls, h.send.mock.calls])).not.toContain(second.slice(0, 20))
    fireEvent.click(screen.getAllByText('Add Card')[1])
    expect(screen.queryByTestId('idea-note')).toBeNull()
  })
  it('an open box keeps its text, its column, its look and the place of the cursor', async () => {
    await open()
    fireEvent.click(screen.getAllByText('Add Card')[0])
    fireEvent.change(box()!, { target: { value: 'half a thought' } })
    fireEvent.click(button('Card style'))
    fireEvent.click(button(STICKERS.crown))
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    const el = box()!
    el.focus(); el.setSelectionRange(4, 4)
    fireEvent.click(ideas()[0]) // of another column: the open box has none
    fireEvent.click(button('Write about it'))
    expect(box()).toBe(el)
    expect([el.value, el.selectionStart, columnOf(el)]).toEqual(['half a thought', 4, 'Start'])
    expect(el).toHaveFocus()
    expect(button(`Card style: ${STICKERS.crown}`)).toBeInTheDocument()
  })
  it('closes with Escape and leaves nothing behind', async () => {
    await open()
    fireEvent.click(ideas()[0])
    fireEvent.keyDown(button('Draw another'), { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'An idea for a card' })).toBeNull()
    expect(ideas()[0]).toHaveAttribute('aria-expanded', 'false')
  })
})

describe('thought bubbles', () => {
  it('are there for somebody who has not begun; one tap opens the box with the question', async () => {
    await open([card('c1', null)])
    expect(thoughts()).toHaveLength(3)
    fireEvent.click(thoughts()[1]!)
    expect(box()).toHaveFocus()
    expect(columnOf(box()!)).toBe('Stop')
    expect(screen.getByTestId('idea-note').textContent).toContain(BUBBLES[1].prompt)
    expect(thoughts()).toHaveLength(0)
    expect(network()).toEqual([0, 0, 0])
  })
  it('come back after a box that stayed empty, but not once something was typed', async () => {
    await open()
    fireEvent.click(thoughts()[0]!)
    fireEvent.click(button('Cancel'))
    expect(thoughts()).toHaveLength(3)
    fireEvent.click(thoughts()[0]!)
    fireEvent.change(box()!, { target: { value: 'x' } })
    fireEvent.click(button('Cancel'))
    expect(thoughts()).toHaveLength(0)
  })
  it.each([
    ['an own card is there', async () => { await open([card('c1', 'u1')]) }],
    ['it is not known who this is', async () => { await open([], null) }],
    ['they were put away', async () => { await open(); fireEvent.click(screen.getAllByRole('button', { name: 'Hide these ideas' })[0]) }],
    ['the deck was opened', async () => { await open(); fireEvent.click(ideas()[0]) }],
    ['an own card arrives from another window', async () => { await open(); act(() => useRetroStore.setState({ cards: [card('c1', 'u1')] as never })) }],
  ])('are gone when %s, and the deck stays', async (_, then) => {
    await then()
    expect(thoughts()).toHaveLength(0)
    expect(ideas()).toHaveLength(3)
  })
  it('rest while somebody points at them, and leave no clock running', async () => {
    await open()
    expect(motionState()).toMatchObject({ watched: 3, held: 0 })
    fireEvent.pointerEnter(thoughts()[0]!.parentElement!)
    expect(motionState()).toMatchObject({ waiting: false, held: 1 })
    fireEvent.click(thoughts()[0]!)
    fireEvent.change(box()!, { target: { value: '' } })
    cleanup()
    expect(motionState()).toMatchObject({ watched: 0, waiting: false })
  })
  it('do not move on a small screen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
    await open()
    expect(motionState().watched).toBe(0)
  })
})
