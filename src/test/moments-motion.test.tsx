/** What moves on a board: when, for how long, and that nothing of it is left behind. Synthetic data. */
import { Profiler } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CardFace } from '@/components/retro/engagement/card-face'
import { AT_ONCE, holdMotion, MAX_PERIOD_MS, MIN_PERIOD_MS, motionState, restMotion, endRest, QUIET_AFTER_MS, showNow, watchEffect, waveParts } from '@/lib/engagement/motion'
import { setPlayfulPref } from '@/lib/engagement/prefs'
import { cancelFlights, FLIGHT_MS, flyToken } from '@/lib/engagement/tokens'
import { createFusion, letGo, reachFor } from '@/lib/engagement/fusion'
import { COUNTED_MS, countAt, DONE_MS, HOLD_MS, MOST_MOVING, playVoteReveal, STILL_MS } from '@/lib/engagement/vote-reveal'
import { ranked, topicsOf } from '@/lib/topics'
import { useRetroStore } from '@/lib/store/retro-store'

type Played = { node: Element; ms: number; at: number; cancel: () => void; playState: string; onfinish?: () => void; oncancel?: () => void }
let played: Played[] = []
let less = false
const seen = new Map<Element, (visible: boolean) => void>()

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date', 'requestAnimationFrame', 'cancelAnimationFrame'] })
  played = []; less = false; seen.clear()
  Element.prototype.animate = function (this: Element, _frames: unknown, options: number | KeyframeAnimationOptions) {
    const { duration = 0, delay = 0 } = options as KeyframeAnimationOptions
    const ms = Number(duration) + Number(delay)
    const a: Played = { node: this, ms, at: performance.now(), playState: 'running', cancel() { if (a.playState !== 'running') return; a.playState = 'idle'; a.oncancel?.() } }
    setTimeout(() => { if (a.playState === 'running') { a.playState = 'finished'; a.onfinish?.() } }, ms)
    played.push(a)
    return a as unknown as Animation
  }
  vi.stubGlobal('matchMedia', () => ({ matches: less, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('IntersectionObserver', class {
    constructor(private tell: (e: object[]) => void) {}
    observe(node: Element) { seen.set(node, (isIntersecting) => this.tell([{ target: node, isIntersecting }])) }
    unobserve(node: Element) { seen.delete(node) }
    disconnect() {}
  })
  vi.stubGlobal('CSS', { escape: (s: string) => s })
  Element.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const [left = 0, top = 0] = (this.dataset.at ?? '').split(',').map(Number)
    return { left, top, width: 100, height: 50, right: left + 100, bottom: top + 50, x: left, y: top, toJSON() {} } as DOMRect
  }
})
afterEach(() => {
  cleanup(); cancelFlights(); letGo(); endRest(); document.body.innerHTML = ''
  setPlayfulPref({ still: false }); useRetroStore.getState().reset()
  vi.useRealTimers(); vi.unstubAllGlobals()
  delete (Element.prototype as { animate?: unknown }).animate
})
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const node = () => document.body.appendChild(document.createElement('span'))
const hidden = (on: boolean) => { vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(on ? 'hidden' : 'visible'); document.dispatchEvent(new Event('visibilitychange')) }

describe('the effect of a text', () => {
  it('comes three times in 22 seconds, for half a second, without a render', async () => {
    let commits = 0
    render(<Profiler id="card" onRender={() => { commits++ }}><CardFace card={{ id: 'card-1', content: 'We shipped the new dashboard', effect: 'wobble' }} /></Profiler>)
    act(() => seen.forEach((see) => see(true)))
    commits = 0
    await pass(22_000)
    expect(played.length).toBeGreaterThanOrEqual(3)
    played.slice(1).forEach((p, i) => {
      expect(p.at - played[i].at).toBeGreaterThanOrEqual(MIN_PERIOD_MS)
      expect(p.at - played[i].at).toBeLessThanOrEqual(MAX_PERIOD_MS + 50)
    })
    expect(Math.max(...played.map((p) => p.ms))).toBeLessThan(600)
    expect(commits).toBe(0)
  })
  it('is not the same moment on every card, and never more than three at once', async () => {
    const stops = Array.from({ length: 40 }, (_, i) => watchEffect(node(), `card-${i}`, 'pulse'))
    seen.forEach((see) => see(true))
    let most = 0
    for (let t = 0; t < 14_000; t += 50) { await pass(50); most = Math.max(most, played.filter((p) => p.playState === 'running').length) }
    expect(most).toBeLessThanOrEqual(AT_ONCE)
    expect(new Set(played.map((p) => p.node)).size).toBe(40)
    stops.forEach((stop) => stop())
    expect(motionState()).toEqual({ watched: 0, waiting: false, held: 0 })
  })
  it('has one timer for all, and none when nothing is in view', () => {
    const before = vi.getTimerCount()
    const stops = [1, 2, 3].map((i) => watchEffect(node(), `c${i}`, 'pulse'))
    expect(vi.getTimerCount()).toBe(before)
    seen.forEach((see) => see(true))
    expect(vi.getTimerCount()).toBe(before + 1)
    seen.forEach((see) => see(false))
    expect(vi.getTimerCount()).toBe(before)
    stops.forEach((stop) => stop())
  })
  it.each([
    ['the page is hidden', () => { hidden(true); return () => hidden(false) }],
    ['something is dragged or counted', () => holdMotion()],
    ['somebody has switched it off', () => { setPlayfulPref({ still: true }); return () => setPlayfulPref({ still: false }) }],
  ])('stops while %s, and does not make up for it', async (_, begin) => {
    const stop = watchEffect(node(), 'card-1', 'pulse')
    seen.forEach((see) => see(true))
    await pass(7_000)
    const goOn = begin()
    expect(played.every((p) => p.playState !== 'running')).toBe(true)
    const n = played.length
    await pass(60_000)
    expect(played.length).toBe(n)
    goOn()
    await pass(100)
    expect(played.length).toBe(n)
    await pass(7_100)
    expect(played.length).toBeGreaterThan(n)
    stop()
  })
  it('waits until typing has been quiet for a moment', async () => {
    const stop = watchEffect(node(), 'card-1', 'pulse')
    seen.forEach((see) => see(true))
    for (let i = 0; i < 40; i++) { restMotion(); await pass(300) }
    expect(played.length).toBe(0)
    await pass(QUIET_AFTER_MS + 7_100)
    expect(played.length).toBeGreaterThan(0)
    stop()
  })
  it('plays at once for whoever chooses it, and then as often as always', async () => {
    const text = node(), stop = watchEffect(text, 'card-1', 'pulse')
    showNow(text)
    expect(played.map((p) => p.at)).toEqual([performance.now()])
    seen.forEach((see) => see(true)) // the browser says a moment later that it is in sight
    await pass(20_000)
    expect(played.length).toBeGreaterThanOrEqual(3)
    played.slice(1).forEach((p, i) => expect(p.at - played[i].at).toBeGreaterThanOrEqual(MIN_PERIOD_MS))
    played = []; less = true; showNow(text)
    expect(played).toEqual([])
    stop(); less = false; showNow(text)
    expect(played).toEqual([])
  })
  it('never plays with less motion; the text is the same', async () => {
    less = true
    const { container } = render(<CardFace card={{ id: 'a', content: 'One two three', effect: 'wave' }} />)
    act(() => seen.forEach((see) => see(true)))
    await pass(20_000)
    expect(played).toEqual([])
    expect(container.textContent).toBe('One two three')
  })
  it('moves at most eight words of a text, and changes none of it', () => {
    for (const text of ['We ship on  Friday,\nagain and again and again and again and again', 'Slow 🐌 reviews', 'Çok güzel, değil mi?'])
      expect(waveParts(text)!.map((p) => p.text).join('')).toBe(text)
    expect(waveParts('a b c d e f g h i j k l m n o')!.filter((p) => p.moves)).toHaveLength(8)
    expect(waveParts('👩‍👩‍👧 مرحبا بالعالم')).toBeNull()
    expect(waveParts('One')).toBeNull()
  })
})

describe('a vote on its way', () => {
  it('is one coin, for less than a quarter of a second, and leaves nothing', async () => {
    flyToken(node(), node())
    expect(document.querySelectorAll('.vote-token-flying')).toHaveLength(1)
    expect(FLIGHT_MS).toBeGreaterThanOrEqual(160)
    expect(FLIGHT_MS).toBeLessThanOrEqual(240)
    await pass(FLIGHT_MS + 1)
    expect(document.querySelectorAll('.vote-token-flying')).toHaveLength(0)
  })
  it('of many quick ones only a few fly, and all go when the phase ends', () => {
    for (let i = 0; i < 20; i++) flyToken(node(), node())
    expect(document.querySelectorAll('.vote-token-flying').length).toBeLessThanOrEqual(6)
    cancelFlights()
    expect(document.querySelectorAll('.vote-token-flying')).toHaveLength(0)
  })
  it('does not fly with less motion', () => {
    less = true
    flyToken(node(), node())
    expect(document.querySelectorAll('.vote-token-flying')).toHaveLength(0)
  })
})

const card = (id: string, minute: number, group_id: string | null = null) => ({ id, content: id, group_id, created_at: `2026-01-01T00:0${minute}:00Z` }) as never
const vote = (card_id: string, i: number) => ({ card_id, participant_id: `p${i}` })

describe('the order of the topics', () => {
  const cards = [card('A', 1), card('B', 2), card('C', 3), card('D', 4)]
  const votes = [2, 5, 5, 0].flatMap((n, c) => Array.from({ length: n }, (_, i) => vote('ABCD'[c], i)))
  it('A, B, C, D with 2, 5, 5 and 0 votes end as B, C, A, D', () => {
    expect(ranked(topicsOf(cards, [], votes)).map((t) => t.id)).toEqual(['B', 'C', 'A', 'D'])
  })
  it('is the same whatever order the cards arrive in', () => {
    for (const list of [[...cards].reverse(), [cards[2], cards[0], cards[3], cards[1]]])
      expect(ranked(topicsOf(list, [], votes)).map((t) => t.id)).toEqual(['B', 'C', 'A', 'D'])
  })
  it('puts the votes of a group together, and says nothing about votes before the end', () => {
    const groups = [{ id: 'g', name: 'G', created_at: '2026-01-01T01:00:00Z' }] as never
    const grouped = [card('A', 1, 'g'), card('B', 2), card('C', 3), card('D', 4, 'g')]
    expect(topicsOf(grouped, groups, votes).map((t) => [t.id, t.cardId, t.votes])).toEqual([['g', 'A', 2], ['B', 'B', 5], ['C', 'C', 5]])
    expect(topicsOf(grouped, groups, []).map((t) => t.id)).toEqual(['g', 'B', 'C'])
  })
})

describe('the end of voting', () => {
  const setUp = (n = 4) => {
    const board = document.body.appendChild(document.createElement('div'))
    const topics = Array.from({ length: n }, (_, i) => {
      const el = board.appendChild(document.createElement('div'))
      el.dataset.topic = 'ABCD'[i] ?? `t${i}`; el.dataset.at = `${i * 100},0`
      el.appendChild(document.createElement('span')).dataset.count = ''
      return el
    })
    const totals = new Map(topics.map((el, i) => [el.dataset.topic!, [2, 5, 5, 0][i] ?? 1]))
    const counts = () => topics.map((el) => el.firstElementChild!.textContent)
    const log: string[] = []
    const reorder = () => { log.push('reorder'); topics.toSorted((a, b) => totals.get(b.dataset.topic!)! - totals.get(a.dataset.topic!)!).forEach((el, i) => { el.dataset.at = `${i * 100},0` }) }
    return { board, totals, counts, log, play: () => playVoteReveal({ board, totals, reorder, done: () => log.push('done') }) }
  }
  it('counts from zero to exactly the totals, then orders, then goes on', async () => {
    const r = setUp()
    r.play()
    await pass(HOLD_MS - 10)
    expect(r.counts().filter(Boolean)).toEqual([])
    await pass(COUNTED_MS - HOLD_MS - 40)
    expect(r.log).toEqual([])
    await pass(80)
    expect(r.counts()).toEqual(['2', '5', '5', ''])
    expect(r.log).toEqual(['reorder'])
    // A goes behind B and C; D stays where it is.
    expect(played.map((p) => (p.node as HTMLElement).dataset.topic)).toEqual(['A', 'B', 'C'])
    await pass(DONE_MS - COUNTED_MS + 20)
    expect(r.log).toEqual(['reorder', 'done'])
  })
  it('never shows more than the total', () => {
    for (let ms = 0; ms <= 2_000; ms += 7) expect(countAt(5, ms)).toBeLessThanOrEqual(5)
    expect([countAt(5, 0), countAt(5, COUNTED_MS), countAt(0, 500)]).toEqual([0, 5, 0])
  })
  it('leaves no clock behind when the page goes away in the middle', async () => {
    const r = setUp()
    const before = vi.getTimerCount()
    const stop = r.play()
    await pass(400)
    stop()
    expect(vi.getTimerCount()).toBe(before)
    await pass(5_000)
    expect(r.log).toEqual([])
  })
  it('ends at once when the page is hidden', async () => {
    const r = setUp()
    r.play()
    await pass(400)
    hidden(true)
    expect(r.log).toEqual(['done'])
    await pass(5_000)
    expect(r.log).toEqual(['done'])
    hidden(false)
  })
  it('with less motion the result stands still, and long enough to read', async () => {
    less = true
    const r = setUp()
    r.play()
    expect(r.counts()).toEqual(['2', '5', '5', ''])
    await pass(STILL_MS - 10)
    expect(r.log).toEqual(['reorder'])
    await pass(20)
    expect(r.log).toEqual(['reorder', 'done'])
    expect(played).toEqual([])
  })
  it('moves only so many topics of a very full board', async () => {
    const r = setUp(150)
    r.play()
    await pass(COUNTED_MS + 40)
    expect(played.length).toBeLessThanOrEqual(MOST_MOVING)
  })
})

describe('a card that joins a group', () => {
  const put = (id: string, at: string, group?: string) => {
    document.querySelector(`[data-card="${id}"]`)?.remove()
    const parent = group ? document.querySelector(`[data-group="${group}"]`) ?? document.body.appendChild(Object.assign(document.createElement('div'))) : document.body
    if (group) (parent as HTMLElement).dataset.group = group
    const el = parent.appendChild(document.createElement('div')); el.dataset.card = id; el.dataset.at = at
    return el
  }
  const store = (cards: object[]) => useRetroStore.setState({ cards: cards as never })
  it('comes from where it was let go, and nothing is left when it has arrived', async () => {
    put('a', '0,0'); const b = put('b', '300,0'); store([card('a', 1), card('b', 2)])
    const fusion = createFusion()
    reachFor('a', { x: 250, y: 20 }, b)
    expect(document.querySelectorAll('.fusion-ghost')).toHaveLength(1)
    store([card('a', 1, 'g'), card('b', 2, 'g')])
    expect(document.querySelectorAll('.fusion-ghost')).toHaveLength(0)
    put('a', '300,60', 'g'); put('b', '300,0', 'g'); played = []
    fusion.settle()
    expect(played.length).toBeGreaterThan(0)
    expect(Math.max(...played.map((p) => p.ms))).toBeLessThanOrEqual(250)
    await pass(300)
    played = []; fusion.settle()
    expect(played).toEqual([])
    fusion.stop()
  })
  it('that is refused is simply back: its picture goes', async () => {
    put('a', '0,0'); store([card('a', 1), card('b', 2)])
    const fusion = createFusion()
    reachFor('a', { x: 250, y: 20 }, put('b', '300,0'))
    await pass(2_100)
    expect(document.querySelectorAll('.fusion-ghost')).toHaveLength(0)
    fusion.stop()
  })
  it('a board that was read again does not dance', () => {
    const ids = Array.from({ length: 12 }, (_, i) => `c${i}`)
    ids.forEach((id) => put(id, '0,0')); store(ids.map((id) => card(id, 1)))
    const fusion = createFusion()
    store(ids.map((id) => card(id, 1, 'g')))
    fusion.settle()
    expect(played).toEqual([])
    fusion.stop()
  })
  it('leaves nothing when the phase ends on the way', () => {
    put('a', '0,0'); store([card('a', 1)])
    const fusion = createFusion()
    reachFor('a', { x: 1, y: 1 }, put('b', '300,0'))
    fusion.stop()
    expect(document.querySelectorAll('.fusion-ghost')).toHaveLength(0)
  })
})
