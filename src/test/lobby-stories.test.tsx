/** The lobby: one word for the sprint and what the team did last time; and the rocket while people write. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BuildTogether } from '@/components/retro/engagement/build-together'
import { LastTime, sentences } from '@/components/retro/engagement/last-time'
import { bubbleSize, countSize, countWeight, OneWord } from '@/components/retro/engagement/one-word'
import { RecapSchema, WORD_IDS, WORDS, wordTotals, type Recap } from '@/lib/engagement/catalog'
import { RETRY_AFTER_MS } from '@/lib/engagement/latest-wins'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { applyWord, applyWordTotals, createEngagementSync } from '@/lib/engagement/sync'
import { useRetroStore } from '@/lib/store/retro-store'

const h = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), fetch: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: h.error, info: h.info } }))
type Store = ReturnType<typeof useRetroStore.getState>
const inPhase = (phase: string, more: object = {}) => useRetroStore.setState({ userId: 'u1', retro: { id: 'r1', phase, ...more } as Store['retro'], participants: [], cards: [] })
const answer = (data: unknown, status = 200) => ({ ok: status < 400, status, json: async () => data })
const bubble = (name: string) => screen.getByRole('button', { name: new RegExp(`^${name}`) })
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const eng = () => useEngagementStore.getState()

beforeEach(() => {
  useEngagementStore.setState(emptyEngagement, true)
  inPhase('lobby')
  sessionStorage.clear()
  vi.stubGlobal('fetch', h.fetch)
})
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

describe('one word', () => {
  const open = (mine: string | null = null) => useEngagementStore.setState({ words: { open: true, mine: mine as never } })

  it('is there only where the database has it and the lobby is open', () => {
    const { container } = render(<OneWord />)
    expect(container).toBeEmptyDOMElement()
    act(() => open())
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(Object.values(WORDS))
    expect(screen.getByText(/Choose one · final once submitted/)).toBeInTheDocument()
    act(() => useEngagementStore.setState({ words: { open: false, mine: null } }))
    expect(container).toBeEmptyDOMElement()
  })
  it('grows at once, sends one request, and takes nothing else afterwards', async () => {
    open(); let reply!: (v: unknown) => void
    h.fetch.mockReturnValue(new Promise((r) => { reply = r }))
    render(<OneWord />)
    fireEvent.click(bubble('Fun'))
    expect(bubble('Fun')).toHaveAttribute('aria-pressed', 'true')
    expect(bubble('Fun')).toHaveAccessibleName('Fun, chosen 1 time')
    fireEvent.click(bubble('Calm')); fireEvent.click(bubble('Fun'))
    await flush()
    expect(h.fetch.mock.calls.map(([url, init]) => [url, JSON.parse(init.body)])).toEqual([['/api/retro/r1/word', { word: 'fun' }]])
    await act(async () => reply(answer({ open: true, mine: 'fun', words: { rev: 4, counts: { fun: 3, calm: 1 } } })))
    expect(bubble('Fun')).toHaveAccessibleName('Fun, chosen 3 times')
    expect(screen.getByText(/You chose “Fun”/)).toBeInTheDocument()
    WORD_IDS.forEach((id) => fireEvent.click(bubble(WORDS[id])))
    expect(h.fetch).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('button').every((b) => b.getAttribute('aria-disabled') === 'true')).toBe(true)
  })
  it('a refusal says why and leaves the choice open', async () => {
    open(); h.fetch.mockResolvedValue(answer({ message: 'The retro has started', hint: 'phase', code: '42501' }, 403))
    render(<OneWord />)
    fireEvent.click(bubble('Calm')); await flush()
    expect(h.error).toHaveBeenCalledWith('The retro has started')
    expect(bubble('Calm')).toHaveAttribute('aria-pressed', 'false')
    expect(bubble('Fun')).toHaveAttribute('aria-disabled', 'false')
  })
  it('without an answer only the same word can be sent again, until it is known what counts', async () => {
    vi.useFakeTimers()
    open(); h.fetch.mockRejectedValue(new TypeError('offline'))
    render(<OneWord />)
    fireEvent.click(bubble('Calm')); await flush()
    await act(() => vi.advanceTimersByTimeAsync(RETRY_AFTER_MS + 10)); await flush()
    expect(h.fetch).toHaveBeenCalledTimes(2) // it says how it should be, so it may be repeated
    fireEvent.click(bubble('Fun')); await flush()
    expect(h.fetch).toHaveBeenCalledTimes(2)
    h.fetch.mockResolvedValue(answer({ open: true, mine: 'calm', words: { rev: 1, counts: { calm: 1 } } }))
    fireEvent.click(screen.getByRole('button', { name: 'Try “Calm” again' })); await flush()
    expect(JSON.parse(h.fetch.mock.calls[2][1].body)).toEqual({ word: 'calm' })
    expect(screen.getByText(/You chose “Calm”/)).toBeInTheDocument()
    expect(eng().wishes).toEqual({})
  })
  it('a read can settle it as well', async () => {
    open(); useEngagementStore.setState({ wishes: { word: 'calm', 'word:unsure': true } })
    render(<OneWord />)
    act(() => { applyWord({ open: true, mine: 'calm' }) })
    expect(screen.getByText(/You chose “Calm”/)).toBeInTheDocument()
    expect(eng().wishes).toEqual({})
  })
  it('says which word counts when another window was first', async () => {
    open(); h.fetch.mockResolvedValue(answer({ open: true, mine: 'intense', words: { rev: 2, counts: { intense: 1 } } }))
    render(<OneWord />)
    fireEvent.click(bubble('Calm')); await flush()
    expect(bubble('Intense')).toHaveAttribute('aria-pressed', 'true')
    expect(bubble('Calm')).toHaveAttribute('aria-pressed', 'false')
    expect(h.info).toHaveBeenCalledWith(expect.stringContaining('Intense'))
  })
  it('an answer for a retro that is no longer on screen changes nothing', async () => {
    open(); let reply!: (v: unknown) => void
    h.fetch.mockReturnValue(new Promise((r) => { reply = r }))
    render(<OneWord />); fireEvent.click(bubble('Calm'))
    act(() => useRetroStore.setState({ retro: { id: 'r2', phase: 'lobby' } as Store['retro'] }))
    act(() => useEngagementStore.setState(emptyEngagement, true))
    await act(async () => reply(answer({ open: true, mine: 'calm', words: { rev: 9, counts: { calm: 1 } } })))
    expect([eng().words, eng().wordTotals]).toEqual([null, null])
  })
  it('the numbers only move forward, and nonsense is left out', () => {
    applyWordTotals({ rev: 5, counts: { calm: 2 } })
    applyWordTotals({ rev: 4, counts: { calm: 1 } })
    expect(eng().wordTotals).toEqual({ rev: 5, counts: { calm: 2 } })
    for (const bad of [null, 1, 'x', [], {}, { rev: 'x', counts: {} }, { rev: 6 }, { rev: 6.5, counts: {} }, { rev: 1e300, counts: { calm: 1 } }]) applyWordTotals(bad)
    expect(eng().wordTotals!.rev).toBe(5)
    expect(wordTotals({ rev: 7, counts: { calm: -1, fun: '9', intense: 1.5, constructor: 4, angry: 3, smooth: 2, blocked: 1e9 } })).toEqual({ rev: 7, counts: { smooth: 2, blocked: 1000 } })
    expect(applyWord({ open: 'yes' })).toBe(false)
    expect(applyWord({ open: true, mine: 'angry' })).toBeNull()
  })
  it('the numbers of others arrive with the retro and render only the bubbles they change', async () => {
    const client = { rpc: vi.fn(async () => ({ data: { offers: ['words'], words: { open: true, mine: null } }, error: null })) }
    inPhase('lobby', { words: { rev: 1, counts: { calm: 1 } } })
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    render(<OneWord />)
    expect(bubble('Calm')).toHaveAccessibleName('Calm, chosen 1 time')
    const places = screen.getAllByRole('button').map((b) => b.className)
    act(() => useRetroStore.setState((s) => ({ retro: { ...s.retro!, words: { rev: 2, counts: { calm: 1, fun: 20 } } } })))
    expect(bubble('Fun')).toHaveAccessibleName('Fun, chosen 20 times')
    expect(screen.getAllByRole('button').map((b) => b.className)).toEqual(places)
    expect(client.rpc).toHaveBeenCalledOnce() // nobody has to read for it
    sync.stop()
    expect(eng()).toEqual(emptyEngagement)
  })
  it('a bubble has a size of its own, bounded and by the square root', () => {
    const sizes = [0, 1, 2, 5, 10, 20, 500].map(bubbleSize)
    expect(sizes.toSorted((a, b) => a - b)).toEqual(sizes)
    expect([sizes[5], sizes[6]]).toEqual([1, 1])
    expect(bubbleSize(5) - bubbleSize(0)).toBeGreaterThan(bubbleSize(20) - bubbleSize(15))
  })
  it('one, three and seven can be told apart, also by somebody who chose none of them', () => {
    const step = (a: number, b: number) => bubbleSize(b) / bubbleSize(a)
    expect([step(1, 3), step(3, 7)].every((x) => x > 1.12)).toBe(true)
    expect(countSize(7) / countSize(1)).toBeCloseTo(1.3)
    expect([1, 3, 7, 15].map(countWeight)).toEqual([500, 589, 700, 800])
    expect([countSize(20), countSize(500)]).toEqual([countSize(20), countSize(20)])
    open(); applyWordTotals({ rev: 1, counts: { calm: 1, fun: 7 } })
    render(<OneWord />)
    const styles = ['Calm', 'Fun', 'Intense'].map((w) => [bubble(w).style.getPropertyValue('--word-size'), bubble(w).querySelector<HTMLElement>('.word-count')?.style.fontWeight])
    expect(styles).toEqual([['0.58', '500'], ['0.78', '700'], ['0.5', undefined]])
    expect(new Set(['Calm', 'Fun', 'Intense'].map((w) => bubble(w).className)).size).toBe(1)
  })
})

describe('last time', () => {
  const text = (r: Recap) => sentences(r).map(({ before, quotes, after }) => `${before} ${quotes.join(' and ')}${after}`.trim()).join(' ')
  it('tells what there is and claims nothing else', () => {
    expect(text({ topics: ['slow reviews'], open: { text: 'Try a morning review slot', carried: false } })).toBe('Last time we talked about slow reviews. We agreed on Try a morning review slot.')
    expect(text({ topics: ['a', 'b'], done: 'c', open: { text: 'd', carried: true } })).toBe('Last time we talked about a and b. Still with us: d. c got done.')
    expect(text({ open: { text: 'd', carried: false } })).toBe('Last time we agreed on d.')
    expect(text({ done: 'c' })).toBe('c got done.')
  })
  it('is not there at all without anything to tell', () => {
    const { container } = render(<LastTime />)
    expect(container).toBeEmptyDOMElement()
    for (const bad of [null, {}, { topics: [] }, { topics: ['', ' '] }, { topics: ['a', 'b', 'c'] }, { open: { text: 'x' } }, 'x']) expect(RecapSchema.safeParse(bad).success).toBe(false)
  })
  it('shows markup as text, and stays away for this visit once it was hidden', () => {
    useEngagementStore.setState({ recap: { topics: ['<img src=x onerror=alert(1)>'] } })
    const { container, unmount } = render(<LastTime />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('<img src=x')
    fireEvent.click(screen.getByRole('button', { name: 'Hide what happened last time' }))
    expect(container).toBeEmptyDOMElement()
    unmount()
    expect(render(<LastTime />).container).toBeEmptyDOMElement()
    act(() => useRetroStore.setState({ userId: 'somebody else' }))
    expect(render(<LastTime />).container).not.toBeEmptyDOMElement()
  })
  it('is read once, together with everything else', async () => {
    vi.useFakeTimers()
    const asked: string[][] = []
    const client = { rpc: vi.fn(async (_: string, args: { p_parts: string[] }) => { asked.push(args.p_parts); return { data: { offers: ['mood', 'recap', 'words'], mood: { open: true, mine: null, answered: 0, counts: null }, words: { open: true, mine: null }, ...(args.p_parts.includes('recap') ? { recap: { done: 'x' } } : {}) }, error: null } }) }
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    expect(eng().recap).toEqual({ done: 'x' })
    vi.advanceTimersByTime(60_000); sync.check(false, true); await flush()
    applyWord({ open: true, mine: 'calm' })
    vi.advanceTimersByTime(60_000); sync.check(false, true); await flush()
    expect(asked).toEqual([['mood', 'polls', 'reactions', 'words', 'recap'], ['mood', 'words'], ['mood']])
    sync.stop()
  })
})

describe('the rocket', () => {
  const at = (build: number | null) => act(() => useEngagementStore.setState({ build }))
  const parts = (c: HTMLElement) => c.querySelectorAll('.build-rocket > g').length
  const fresh = (c: HTMLElement) => c.querySelectorAll('.build-new, .build-lifts').length
  it('is not there without a step; says neither names nor numbers', () => {
    const { container } = render(<BuildTogether />)
    expect(container).toBeEmptyDOMElement()
    at(0)
    expect(screen.getByRole('img').getAttribute('aria-label')).not.toMatch(/\d|%/)
    expect([parts(container), fresh(container)]).toEqual([0, 0])
  })
  it('only what is new arrives, and it lifts off once', () => {
    const { container } = render(<BuildTogether />)
    at(1)
    expect([parts(container), fresh(container)]).toEqual([1, 0]) // it was there when this page came
    at(2)
    expect([parts(container), fresh(container)]).toEqual([2, 1])
    at(4)
    expect([parts(container), fresh(container)]).toEqual([3, 2]) // the tank, and the rocket itself
    cleanup()
    const again = render(<BuildTogether />)
    expect([parts(again.container), fresh(again.container)]).toEqual([3, 0])
  })
  it('comes with the regular read, never back, and asks for nothing of its own', async () => {
    vi.useFakeTimers(); inPhase('write')
    let build: number | null = 0; const asked: string[][] = []
    const client = { rpc: vi.fn(async (_: string, args: { p_parts: string[] }) => { asked.push(args.p_parts); return { data: { offers: ['build', 'polls'], polls: [], build }, error: null } }) }
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    expect(eng().build).toBe(0)
    let commits = 0
    render(<Profiler id="b" onRender={() => { commits++ }}><BuildTogether /></Profiler>); commits = 0
    const more = async (step: number | null) => { build = step; vi.advanceTimersByTime(60_000); await act(async () => sync.check(false, true)); await flush() }
    await more(2); expect(eng().build).toBe(2)
    await more(2); await more(1); expect(eng().build).toBe(2)
    expect(commits).toBeLessThanOrEqual(2)
    await more(9); expect(eng().build).toBeNull()
    expect(asked).toHaveLength(5)
    sync.stop()
  })
  it('is wanted with the row of the retro only while there is something left to build', async () => {
    inPhase('write'); let build: number | null = null
    const client = { rpc: vi.fn(async () => ({ data: { offers: ['build'], build }, error: null })) }
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    expect(sync.wantsStep()).toBe(false) // fewer than five people, or not one of them
    build = 0; sync.check(true, true); await flush()
    expect(sync.wantsStep()).toBe(true)
    sync.takeStep(1); expect(eng().build).toBe(1)
    sync.takeStep(0); expect(eng().build).toBe(1)
    sync.takeStep(4); expect([eng().build, sync.wantsStep()]).toEqual([4, false])
    act(() => inPhase('group'))
    sync.takeStep(null); expect([eng().build, sync.wantsStep()]).toEqual([4, false])
    sync.stop()
    sync.takeStep(2); expect([eng().build, sync.wantsStep()]).toEqual([null, false])
  })
})
