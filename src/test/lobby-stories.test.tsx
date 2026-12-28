/** The lobby: what the team did last time; and the rocket while people write. Synthetic data. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BuildTogether } from '@/components/retro/engagement/build-together'
import { LastTime, sentences } from '@/components/retro/engagement/last-time'
import { RecapSchema, type Recap } from '@/lib/engagement/catalog'
import { motionState } from '@/lib/engagement/motion'
import { emptyEngagement, useEngagementStore } from '@/lib/engagement/store'
import { CATCH_UP_MS, createEngagementSync } from '@/lib/engagement/sync'
import { useRetroStore } from '@/lib/store/retro-store'

type Store = ReturnType<typeof useRetroStore.getState>
const inPhase = (phase: string, more: object = {}) => useRetroStore.setState({ userId: 'u1', retro: { id: 'r1', phase, ...more } as Store['retro'], participants: [], cards: [] })
const flush = () => act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve() })
const eng = () => useEngagementStore.getState()

beforeEach(() => {
  useEngagementStore.setState(emptyEngagement, true)
  inPhase('lobby')
  sessionStorage.clear()
})
afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers() })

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
    const client = { rpc: vi.fn(async (_: string, args: { p_parts: string[] }) => { asked.push(args.p_parts); return { data: { offers: ['mood', 'recap'], mood: { open: true, mine: null, answered: 0, counts: null }, ...(args.p_parts.includes('recap') ? { recap: { done: 'x' } } : {}) }, error: null } }) }
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    expect(eng().recap).toEqual({ done: 'x' })
    vi.advanceTimersByTime(60_000); sync.check(false, true); await flush()
    expect(asked).toEqual([['mood', 'polls', 'reactions', 'recap'], ['mood']])
    sync.stop()
  })
})

describe('the rocket', () => {
  const at = (build: number | null | undefined, buildNews = true) => act(() => useEngagementStore.setState({ build, buildNews }))
  const way = () => screen.queryByRole('img')
  const flies = () => !!way()?.classList.contains('journey-flies')
  const place = () => way()?.style.getPropertyValue('--at')
  const people = (n: number) => useRetroStore.setState({ participants: Array.from({ length: n }, (_, i) => ({ id: `p${i}` })) as Store['participants'] })
  it('is not there without a step; says neither names nor numbers', () => {
    const { container } = render(<BuildTogether />)
    expect(container).toBeEmptyDOMElement()
    for (const step of [0, 1, 2, 3, 4]) {
      at(step)
      expect(way()!.getAttribute('aria-label')).not.toMatch(/\d|%/)
      expect(container.textContent).toBe('')
      expect(container.querySelector('title, [title]')).toBeNull()
    }
    at(null)
    expect(container).toBeEmptyDOMElement()
  })
  it('stands at five places, and the way behind it has all its points', () => {
    const { container } = render(<BuildTogether />)
    const seen = [0, 1, 2, 3, 4].map((step) => { at(step); return [place(), container.querySelectorAll('.journey-passed').length] })
    expect(seen).toEqual([['0', 0], ['0.26', 1], ['0.52', 2], ['0.78', 3], ['1', 4]])
  })
  it('flies only for whoever sees it happen, and arrives once', () => {
    render(<BuildTogether />)
    at(1); expect(flies()).toBe(false) // it was there when this page came
    at(2); expect(flies()).toBe(true)
    at(2); at(4); expect([flies(), way()!.dataset.step]).toEqual([true, '4'])
    // The connection was made anew: everything is read again, and nothing is played again.
    at(undefined); expect(way()).toBeNull()
    at(4); expect([flies(), place()]).toEqual([false, '1'])
    cleanup(); render(<BuildTogether />)
    expect([flies(), place()]).toEqual([false, '1'])
  })
  it('stands where it belongs at once after a gap', () => {
    render(<BuildTogether />)
    at(1); at(3, false)
    expect([flies(), place()]).toEqual([false, '0.78'])
    at(4); expect(flies()).toBe(true)
  })
  it('keeps its place free until it is known, only where there can be a rocket', () => {
    const { container } = render(<BuildTogether />)
    const kept = () => container.querySelectorAll('.journey').length
    expect(kept()).toBe(0)
    act(() => people(5)); expect([kept(), way()]).toEqual([1, null])
    at(0); expect([kept(), way() !== null]).toEqual([1, true])
    at(null); expect(kept()).toBe(0)
    at(undefined); act(() => useEngagementStore.setState({ offers: ['mood'] })); expect(kept()).toBe(0)
  })
  it('moves by itself without a render, and rests with the text effects', () => {
    let commits = 0
    const { unmount } = render(<Profiler id="b" onRender={() => { commits++ }}><BuildTogether /></Profiler>)
    at(1); commits = 0
    at(2)
    expect(commits).toBeLessThanOrEqual(2)
    act(() => useRetroStore.setState({ cards: [], participants: [...useRetroStore.getState().participants] }))
    act(() => useEngagementStore.setState({ polls: [] }))
    expect(commits).toBeLessThanOrEqual(2)
    expect(motionState().watched).toBe(1)
    unmount()
    expect(motionState()).toMatchObject({ watched: 0, waiting: false })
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
  it('what a read brings right after a gap is not news', async () => {
    vi.useFakeTimers(); inPhase('write'); let build = 1
    const client = { rpc: vi.fn(async () => ({ data: { offers: ['build'], build }, error: null })) }
    const sync = createEngagementSync(client as never, 'r1'); sync.check(true, true); await flush()
    vi.advanceTimersByTime(CATCH_UP_MS + 1); sync.takeStep(2); expect(eng()).toMatchObject({ build: 2, buildNews: true })
    build = 3; sync.check(true, true); await flush(); expect(eng()).toMatchObject({ build: 3, buildNews: false })
    vi.advanceTimersByTime(CATCH_UP_MS + 1); sync.takeStep(4); expect(eng()).toMatchObject({ build: 4, buildNews: true })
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
    sync.takeStep(2); expect([eng().build, sync.wantsStep()]).toEqual([undefined, false])
  })
})
