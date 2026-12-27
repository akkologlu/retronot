/** "Same here!", one's own name on a card, taking an action, how a card looks: one request each, and only for this retro. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SameHere } from '@/components/retro/engagement/same-here'
import { AuthorName, RevealMyself, useAppears } from '@/components/retro/engagement/author-reveal'
import { VolunteerButton } from '@/components/retro/engagement/volunteer-button'
import { StylePicker } from '@/components/retro/engagement/style-picker'
import { CardFace } from '@/components/retro/engagement/card-face'
import { TokenTray } from '@/components/retro/engagement/token-tray'
import { revealMyself } from '@/lib/engagement/actions'
import { EFFECTS, lookOf, PLAIN, STICKERS } from '@/lib/engagement/catalog'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ fetch: vi.fn(), rpc: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => ({ rpc: h.rpc }) }))
vi.mock('sonner', () => ({ toast: { error: h.error, success: h.success, info: h.info } }))

const store = () => useRetroStore.getState()
const CARD = { id: 'c1', retro_id: 'r1', content: 'Slow reviews', column_name: 'Stop', group_id: null, author_id: 'me', created_at: '2026-01-01T00:00:00Z', same_here: 2, same_rev: 10, same_mine: false }
const ITEM = { id: 'i1', retro_id: 'r1', card_id: 'c1', content: 'Morning slot', assigned_to_user_id: null, completed: false, resolution: null, created_at: '2026-01-01T00:00:00Z' }
const openRetro = (id = 'r1') => useRetroStore.setState({ retro: { id, phase: 'discuss', phase_started_at: '2026-01-01T01:00:00Z', archived_at: null } as never, cards: [CARD] as never, actionItems: [ITEM] as never })
const held = (mock: typeof h.fetch) => {
  const answers: ((v: unknown) => void)[] = []
  mock.mockImplementation(() => new Promise((r) => { answers.push(r) }))
  return (v: unknown) => act(async () => answers.shift()!(v))
}
const total = (n: number, mine: boolean, rev: number) => ({ ok: true, status: 200, json: async () => ({ card_id: 'c1', total: n, mine, rev }) })
const now = () => store().cards[0] as unknown as typeof CARD

beforeEach(() => { Object.values(h).forEach((m) => m.mockReset()); vi.stubGlobal('fetch', h.fetch); useEngagementStore.setState(emptyEngagement, true); openRetro() })
afterEach(() => { cleanup(); store().reset(); vi.unstubAllGlobals() })

describe('"Same here!"', () => {
  const Live = () => { const c = useRetroStore((s) => s.cards[0]) as unknown as typeof CARD | undefined; return c ? <SameHere cardId={c.id} total={c.same_here} mine={c.same_mine} /> : null }
  const tap = () => fireEvent.click(screen.getByRole('button'))
  it('counts at once, sends one request, and reads nothing afterwards', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    tap()
    expect(screen.getByRole('button').textContent).toContain('3')
    expect(screen.getByRole('button').getAttribute('aria-pressed')).toBe('true')
    expect(h.fetch.mock.calls.map(([url, o]) => [url, JSON.parse(o.body)])).toEqual([['/api/retro/r1/same', { card_id: 'c1', on: true }]])
    await answer(total(3, true, 11))
    expect(now()).toMatchObject({ same_here: 3, same_mine: true, same_rev: 11 })
    expect([h.fetch.mock.calls.length, h.rpc.mock.calls.length]).toEqual([1, 0])
  })
  it('of quick taps only the last is sent after the first, and says how it should be', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    for (let i = 0; i < 7; i++) tap()
    expect(h.fetch).toHaveBeenCalledTimes(1)
    await answer(total(3, true, 11))
    expect(h.fetch.mock.calls.map(([, o]) => JSON.parse(o.body).on)).toEqual([true, true])
    await answer(total(3, true, 11))
    expect(screen.getByRole('button').textContent).toContain('3')
  })
  it('a total that is older than the one on screen does not come back', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    tap()
    act(() => store().applyServerCard({ ...now(), same_here: 8, same_rev: 20 } as never))
    await answer(total(3, true, 11))
    expect(now()).toMatchObject({ same_here: 8, same_rev: 20 })
  })
  it('a refusal is told and taken back', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    tap()
    await answer({ ok: false, status: 403, json: async () => ({ message: 'Only while a card is discussed', hint: 'late' }) })
    expect(h.error).toHaveBeenCalledWith('Only while a card is discussed')
    expect(screen.getByRole('button').textContent).toContain('2')
  })
  it('an answer for a retro that is no longer open changes nothing', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    tap()
    act(() => { store().reset(); openRetro('r2') })
    await answer(total(99, true, 99))
    expect(now().same_here).toBe(2)
  })
  it('an answer for a deleted card brings nothing back', async () => {
    render(<Live />)
    const answer = held(h.fetch)
    tap()
    act(() => useRetroStore.setState({ cards: [] }))
    await answer(total(3, true, 11))
    expect(store().cards).toEqual([])
    expect(h.error).not.toHaveBeenCalled()
  })
})

describe('taking an action', () => {
  const Live = () => { const i = useRetroStore((s) => s.actionItems[0]); return i ? <VolunteerButton item={i} /> : null }
  const click = () => act(async () => { fireEvent.click(screen.getByRole('button')) })
  const answers = (data: unknown) => h.rpc.mockResolvedValue({ data, error: null, status: 200 })
  it('is one request however often it is clicked, and the action has a name from then on', async () => {
    render(<Live />)
    const answer = held(h.rpc)
    await click(); await click(); await click()
    expect(h.rpc.mock.calls).toEqual([['volunteer_for_action', { p_item_id: 'i1' }]])
    await answer({ data: { status: 'yours', name: 'Ada', item: { ...ITEM, assigned_to_user_id: 'me' } }, error: null, status: 200 })
    expect(store().actionItems[0].assigned_to_user_id).toBe('me')
    expect(screen.queryByRole('button')).toBeNull()
    expect(h.success).toHaveBeenCalledOnce()
  })
  it('when somebody was faster, says who, and shows it', async () => {
    answers({ status: 'taken', name: 'Ben', item: { ...ITEM, assigned_to_user_id: 'ben' } })
    render(<Live />); await click()
    expect(h.info).toHaveBeenCalledWith('Already taken by Ben')
    expect(store().actionItems[0].assigned_to_user_id).toBe('ben')
  })
  it('a refusal leaves the action open', async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: 'No longer in this team', hint: 'gone' }, status: 403 })
    render(<Live />); await click()
    expect(h.error).toHaveBeenCalledWith('No longer in this team')
    expect(screen.getByRole('button')).toBeInTheDocument()
  })
  it.each([['taken', { assigned_to_user_id: 'x' }], ['done', { completed: true }], ['settled in a review', { resolution: 'done' }]])('is not offered for an action that is %s', (_, more) => {
    const { container } = render(<VolunteerButton item={{ ...ITEM, ...more } as never} />)
    expect(container.innerHTML).toBe('')
  })
  it('is not offered by a database without it', () => {
    useEngagementStore.setState({ offers: ['mood'] })
    const { container } = render(<Live />)
    expect(container.innerHTML).toBe('')
  })
})

describe("one's own name", () => {
  const open = () => fireEvent.click(screen.getByRole('button', { name: /Reveal myself/ }))
  const ok = async () => null
  it('nothing is sent before the second step, and nothing after a cancel', () => {
    const reveal = vi.fn(ok), keep = vi.fn(ok)
    render(<RevealMyself name="Ada" onReveal={reveal} onKeep={keep} />)
    open()
    expect(screen.getByRole('dialog').textContent).toContain('until this discussion ends')
    expect(screen.getByRole('checkbox')).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect([reveal.mock.calls.length, keep.mock.calls.length]).toEqual([0, 0])
  })
  it('is shown for this discussion, and for good only when that is ticked, each time anew', async () => {
    const reveal = vi.fn(ok), keep = vi.fn(ok)
    render(<RevealMyself name="Ada" onReveal={reveal} onKeep={keep} />)
    const show = () => act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show my name' })) })
    open(); await show()
    expect([reveal.mock.calls.length, keep.mock.calls.length]).toEqual([1, 0])
    open(); fireEvent.click(screen.getByRole('checkbox')); fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    open(); expect(screen.getByRole('checkbox')).not.toBeChecked()
    fireEvent.click(screen.getByRole('checkbox')); await show()
    expect([reveal.mock.calls.length, keep.mock.calls.length]).toEqual([1, 1])
  })
  it('a database that can only do it for good: the window says so', async () => {
    const keep = vi.fn(ok)
    render(<RevealMyself name="Ada" onKeep={keep} />)
    open()
    expect(screen.getByRole('dialog').textContent).toContain("also in the summary. This can't be undone.")
    expect(screen.getByRole('dialog').textContent).not.toContain('until this discussion ends')
    expect(screen.queryByRole('checkbox')).toBeNull()
  })
  it('a refusal stays in the window', async () => {
    render(<RevealMyself name="Ada" onReveal={async () => 'The discussion is over'} onKeep={ok} />)
    open(); await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show my name' })) })
    expect(screen.getByRole('alert').textContent).toBe('The discussion is over')
  })
  it('names the visit it is for, and puts the answer on this card only', async () => {
    h.rpc.mockResolvedValue({ data: 'me', error: null, status: 200 })
    expect(await revealMyself({ rpc: h.rpc } as never, 'c1', '2026-01-01T01:00:00Z')).toBeNull()
    expect(h.rpc.mock.calls).toEqual([['reveal_myself', { p_card_id: 'c1', p_visit: '2026-01-01T01:00:00Z' }]])
    expect(store().cards[0]).toMatchObject({ shown_author: 'me' })
  })
  it('an answer after the page went on to another retro shows no name there', async () => {
    const answer = held(h.rpc)
    const wait = revealMyself({ rpc: h.rpc } as never, 'c1', 'v')
    store().reset(); openRetro('r2')
    await answer({ data: 'me', error: null, status: 200 }); await wait
    expect(store().cards[0]).not.toHaveProperty('shown_author')
  })
  it('a name that was there already does not appear again', () => {
    const Name = ({ shown }: { shown: boolean }) => { const appears = useAppears(shown); return shown ? <AuthorName name="Ada" appears={appears} /> : null }
    const first = render(<Name shown />)
    expect(screen.getByTestId('card-author')).not.toHaveAttribute('data-appears')
    first.unmount()
    const { rerender } = render(<Name shown={false} />)
    rerender(<Name shown />)
    expect(screen.getByTestId('card-author')).toHaveAttribute('data-appears')
  })
})

describe('how a card looks', () => {
  it('is chosen without any request', () => {
    const change = vi.fn()
    render(<StylePicker value={PLAIN} onChange={change} />)
    fireEvent.click(screen.getByRole('button', { name: /^Card style/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Wave' }))
    fireEvent.click(screen.getByRole('button', { name: STICKERS.coffee }))
    fireEvent.click(screen.getByRole('button', { name: /Unpopular opinion/ }))
    expect(change).toHaveBeenCalledTimes(3)
    expect([h.fetch.mock.calls.length, h.rpc.mock.calls.length]).toEqual([0, 0])
  })
  it('offers four effects and seven stickers, besides none', () => {
    expect([Object.keys(EFFECTS).length, Object.keys(STICKERS).length]).toEqual([5, 8])
  })
  it('a card without any of it is its text and nothing else', () => {
    const { container } = render(<CardFace card={{ id: 'a', content: 'Just text' }} />)
    expect(container.innerHTML).toBe('Just text')
  })
  it('what nobody knows is left out', () => {
    expect(lookOf({ theme: 'nope', effect: '<b>', sticker: 'x', kind: null } as never)).toEqual(PLAIN)
    const { container } = render(<CardFace card={{ id: 'a', content: '<img src=x>', effect: 'evil', sticker: 'evil', kind: 'evil' } as never} />)
    expect(container.textContent).toBe('<img src=x>')
    expect(container.children).toHaveLength(0)
  })
  it('its sticker has a name, and its label is text', () => {
    render(<CardFace card={{ id: 'a', content: 'Text', sticker: 'flame', kind: 'unpopular' }} />)
    expect(screen.getByRole('img', { name: `Sticker: ${STICKERS.flame}` })).toBeInTheDocument()
    expect(screen.getByText('Unpopular opinion')).toBeInTheDocument()
  })
})

describe('the votes one has left', () => {
  const coins = (c: HTMLElement) => [c.querySelectorAll('.vote-token').length, c.querySelectorAll('.vote-token-spent').length, c.querySelectorAll('[data-token=next]').length]
  it.each([[5, 5, [5, 0, 1]], [5, 2, [5, 3, 1]], [5, 0, [5, 5, 0]], [20, 20, [3, 0, 1]], [20, 2, [2, 0, 1]], [20, 0, [0, 0, 0]]])('of %i with %i left', (limit, remaining, expected) => {
    const { container } = render(<TokenTray limit={limit} remaining={remaining} />)
    expect(coins(container)).toEqual(expected)
    expect(screen.getByRole('status').textContent).toBe(remaining ? `${remaining} votes left` : 'No votes left')
  })
})
