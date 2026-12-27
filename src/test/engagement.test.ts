/** The playful parts of a retro without their looks: what is kept, sent, believed and dropped. Synthetic data. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '@/types/supabase'
import { CARD_REACTION_IDS, MOOD_IDS, MoodSchema, POLL_OPTIONS_MAX, POLL_OPTIONS_MIN, POLL_PRESETS, reactionCounts, THEME_IDS, themeOf } from '@/lib/engagement/catalog'
import { createLatestWins, RETRY_AFTER_MS, type Outcome } from '@/lib/engagement/latest-wins'
import { BURST, createAllowance, createLiveEffects, GAP_MS, liveEffects, MAX_FLOATING, MAX_WAITING, REFILL_MS, SMALL_GROUP, type Floating } from '@/lib/engagement/live-effects'
import { BUDGET_PER_SECOND, createOutbox, LIVE_STALE_MS, MAX_LIVE_TOGETHER, MAX_TOGETHER, TOGETHER_MS, TURNS, turnMs } from '@/lib/engagement/outbox'
import { boardTook, MAX_REVEALED, MAX_REVEALED_SLOW, REVEAL_MS, revealBoard, SLOW_AFTER_MS, TOO_LATE_MS } from '@/lib/engagement/reveal'
import { onArrival } from '@/lib/engagement/arrivals'
import { setPlayfulPref } from '@/lib/engagement/prefs'
import { emptyEngagement, useEngagementStore, withWishes } from '@/lib/engagement/store'
import { applyCardReactions, applyPolls, createEngagementSync, DEGRADED_MS, ENGAGEMENT_EVENT, gapMs, MAX_CARDS_NAMED, SETTLED_MS, tellOthers, type EngagementMessage } from '@/lib/engagement/sync'
import { chooseMood, reactLive, reactToCard } from '@/lib/engagement/actions'
import { feedCard, withoutClosedTexts } from '@/lib/board-cards'
import { useRetroStore } from '@/lib/store/retro-store'

const toast = vi.hoisted(() => ({ error: vi.fn(), info: vi.fn(), warning: vi.fn(), success: vi.fn() }))
vi.mock('sonner', () => ({ toast }))

const RETRO = '00000000-0000-4000-8000-0000000000aa', ME = '00000000-0000-4000-8000-000000000001', OTHER = '00000000-0000-4000-8000-000000000002'
type Store = ReturnType<typeof useRetroStore.getState>
const card = (id: string, extra = {}) => ({ id, retro_id: RETRO, content: 'text', column_name: 'Start', author_id: OTHER, theme: 'classic', created_at: '2026-01-01T00:00:00Z', ...extra }) as unknown as Store['cards'][number]
const inPhase = (phase: string, extra: Partial<Store> = {}) => useRetroStore.setState({ retro: { id: RETRO, phase } as Store['retro'], participants: [1, 2, 3, 4].map((id) => ({ id })) as unknown as Store['participants'], ...extra })
const engagement = useEngagementStore.getState

type Reply = { data: unknown; error: { code: string } | null; status: number }
/** Answers from `db` at once, or when the test releases them. */
function server(db: Record<string, unknown>) {
  const calls: string[] = []
  let held: (() => void)[] | null = null
  const answer = (reply: Reply) => new Promise<Reply>((done) => (held ? held.push(() => done(reply)) : done(reply)))
  const rpc = vi.fn((name: string) => {
    calls.push(name)
    const value = db[name]
    const reply: Reply = value instanceof Error ? { data: null, error: { code: value.message }, status: 404 } : { data: structuredClone(value), error: null, status: 200 }
    return answer(reply)
  })
  return { answer, client: { rpc } as unknown as SupabaseClient<Database>, rpc, calls, db, hold: () => { held = [] }, release: () => { const all = held ?? []; held = null; all.forEach((f) => f()) } }
}
const flush = () => vi.advanceTimersByTimeAsync(0)
const OFFERS = ['mood', 'polls', 'reactions', 'themes']
const MOOD = { open: true, mine: null, answered: 1, counts: null }
const POLL = { id: 'p1', question: 'Ready?', options: ['Yes', 'No'], open: true, answered: 1, mine: null, counts: null }

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', 'on')
  localStorage.clear()
  setPlayfulPref({ plainCards: false, liveReactions: true })
  useEngagementStore.setState(emptyEngagement, true)
  useRetroStore.setState({ retro: null, cards: [], participants: [], realtimeChannel: null })
})
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals() })

describe('what can be chosen', () => {
  it('has the eight moods and designs and 22 card reactions, and presets a poll accepts', () => {
    expect([MOOD_IDS.length, THEME_IDS.length, CARD_REACTION_IDS.length]).toEqual([8, 8, 22])
    expect(new Set(CARD_REACTION_IDS).size).toBe(22)
    POLL_PRESETS.forEach((p) => {
      expect(p.options.length).toBeGreaterThanOrEqual(POLL_OPTIONS_MIN)
      expect(p.options.length).toBeLessThanOrEqual(POLL_OPTIONS_MAX)
    })
  })
  it.each([undefined, null, '', 'constructor', '__proto__', 'x', 4])('shows a card whose design is %s like every card', (v) => expect(themeOf(v)).toBe('classic'))
  it('believes only known reactions and sensible numbers', () => {
    expect(reactionCounts({ fire: 2, heart: 0, joy: -1, wow: 1.5, sad: '3', nonsense: 9, clap: 1e9 })).toEqual({ fire: 2, clap: 1000 })
    expect([reactionCounts(null), reactionCounts('fire')]).toEqual([{}, {}])
    expect(MoodSchema.parse({ ...MOOD, mine: 'nonsense' }).mine).toBeNull()
  })
})

describe('designs stay with the author until writing ends', () => {
  it('drops the design of others with their text, and keeps one’s own', () => {
    const cards = withoutClosedTexts([card('a', { theme: 'on_fire' }), card('b', { theme: 'on_fire', author_id: ME }), card('c', { content: '', theme: 'love_it' })], 'write', ME)
    expect(cards.map((c) => [c.content, c.theme])).toEqual([['', null], ['text', 'on_fire'], ['', null]])
  })
  it('takes no design from a delivered row', () => {
    expect(feedCard(card('a', { theme: 'on_fire' }) as unknown as Parameters<typeof feedCard>[0], ME)).not.toHaveProperty('theme')
  })
})

describe('the reveal', () => {
  const themed = (n: number) => Array.from({ length: n }, (_, i) => card(`c${i}`, { theme: 'on_fire' }))
  /** The cards as the board draws them; only those in `onScreen` are looked at by the browser as visible. */
  const board = (ids: string[], onScreen: string[] = ids) => {
    document.body.innerHTML = ids.map((id) => `<div data-design="${id}"></div>`).join('')
    vi.stubGlobal('IntersectionObserver', class {
      seen: Element[] = []
      constructor(private tell: (entries: unknown[]) => void) {}
      observe(e: HTMLElement) {
        if (!this.seen.length) queueMicrotask(() => this.tell(this.seen.map((target) => ({ target, isIntersecting: onScreen.includes((target as HTMLElement).dataset.design!), boundingClientRect: { top: ids.indexOf((target as HTMLElement).dataset.design!), left: 0 } }))))
        this.seen.push(e)
      }
      disconnect() {}
    })
  }
  const all = (n: number) => Array.from({ length: n }, (_, i) => `c${i}`)
  const settle = () => vi.advanceTimersByTimeAsync(100)
  beforeEach(() => boardTook(0))
  afterEach(() => { document.body.innerHTML = '' })

  it('plays only a few designs, once, and never a classic card', async () => {
    inPhase('group', { cards: [card('plain'), ...themed(15)] }); board(['plain', ...all(15)])
    revealBoard(); await settle()
    expect(engagement().reveal).toEqual(all(MAX_REVEALED))
    await vi.advanceTimersByTimeAsync(REVEAL_MS)
    expect(engagement().reveal).toEqual([])
  })
  it('plays only cards that are really on screen', async () => {
    inPhase('group', { cards: themed(15) }); board(all(15), ['c9', 'c11'])
    revealBoard(); await settle()
    expect(engagement().reveal).toEqual(['c9', 'c11'])
    await vi.advanceTimersByTimeAsync(REVEAL_MS); board(all(15), [])
    revealBoard(); await settle()
    expect(engagement().reveal).toEqual([])
  })
  it('plays fewer and lighter ones where the board took long to draw', async () => {
    inPhase('group', { cards: themed(15) }); board(all(15)); boardTook(SLOW_AFTER_MS + 1)
    revealBoard(); await settle()
    expect([engagement().reveal, engagement().light]).toEqual([all(MAX_REVEALED_SLOW), true])
  })
  it('starts nothing before the page is quiet, and nothing when that comes too late', async () => {
    let quiet = () => {}
    vi.stubGlobal('requestIdleCallback', (run: () => void) => { quiet = run; return 1 }); vi.stubGlobal('cancelIdleCallback', () => {})
    inPhase('group', { cards: themed(2) }); board(all(2))
    revealBoard(); await settle(); expect(engagement().reveal).toEqual([])
    quiet(); expect(engagement().reveal).toEqual(all(2)); await vi.advanceTimersByTimeAsync(REVEAL_MS)
    revealBoard(); await vi.advanceTimersByTimeAsync(TOO_LATE_MS + 100); quiet()
    expect(engagement().reveal).toEqual([])
    revealBoard(); await settle(); inPhase('vote'); quiet()
    expect(engagement().reveal).toEqual([])
    inPhase('group'); setPlayfulPref({ plainCards: true }); revealBoard()
  })
  it('waits until the designs of the others are read', async () => {
    inPhase('group', { cards: [card('a', { theme: null })] }); board(['a', 'c0'])
    revealBoard(); await settle()
    expect(engagement().reveal).toEqual([])
    useRetroStore.setState({ cards: themed(1) }); await settle()
    expect(engagement().reveal).toEqual(['c0'])
  })
  it('does not play in another phase, for plain cards, for less motion, or where nobody can say what is visible', async () => {
    board(all(2)); const nothing = async () => { revealBoard(); await settle(); expect(engagement().reveal).toEqual([]) }
    inPhase('write', { cards: themed(2) }); await nothing()
    inPhase('group'); setPlayfulPref({ plainCards: true }); await nothing()
    setPlayfulPref({ plainCards: false }); vi.stubGlobal('matchMedia', () => ({ matches: true })); await nothing()
    vi.stubGlobal('matchMedia', undefined); vi.stubGlobal('IntersectionObserver', undefined); await nothing()
    board(all(2)); revealBoard(); await settle(); expect(engagement().reveal).toHaveLength(2)
  })
})

describe('what the others are told', () => {
  type Page = { box: ReturnType<typeof createOutbox>; sent: EngagementMessage[][] }
  /** So many pages in one retro: what one sends, the others hear 50 ms later. Returns when each message went out. */
  const dice = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296 }
  const room = (people: number, random = dice(people)) => {
    const at: number[] = [], pages: Page[] = []
    for (let i = 0; i < people; i++) {
      const sent: EngagementMessage[][] = []
      pages.push({ sent, box: createOutbox((m) => { at.push(Date.now()); sent.push(structuredClone(m)); setTimeout(() => pages.forEach((p, k) => { if (k !== i) p.box.heard(m) }), 50); return true }, () => people, random) })
    }
    const busiest = (seconds = 1) => (Math.max(...at.map((t) => at.filter((x) => x >= t && x < t + seconds * 1000).length)) * people) / seconds
    return { at, pages, busiest, all: () => pages.flatMap((p) => p.sent.flat()) }
  }
  const answers: EngagementMessage = { kind: 'answers' }
  const changed = (id: string): EngagementMessage => ({ kind: 'card', card_id: id })

  it.each([15, 20])('stays far below the limit of the project when %i people answer a poll together, and nobody is left out', async (n) => {
    // Whoever hears a message reads 300 ms later or more. Every answer has to be saved before a message that somebody hears.
    const r = room(n), answered = r.pages.map((_, i) => i * 40)
    r.pages.forEach((p, i) => setTimeout(() => p.box.add(answers), answered[i]))
    const start = Date.now(); await vi.advanceTimersByTimeAsync(60_000)
    expect(r.busiest()).toBeLessThanOrEqual(80)
    expect(r.at.length).toBeLessThan(n / 2)
    expect(Math.max(...r.at) + 50 - start).toBeGreaterThanOrEqual(Math.max(...answered)) // heard 50 ms after it was sent
  })
  it.each([15, 20])('does so when %i people react to different cards at the same moment, thirty times', async (n) => {
    const second: number[] = [], five: number[] = []
    for (let seed = 1; seed <= 30; seed++) {
      const r = room(n, dice(seed * 7919)); r.pages.forEach((p, i) => { p.box.add(changed(`c${i}`)); p.box.add({ kind: 'live', reactions: ['fire'] }) })
      await vi.advanceTimersByTimeAsync(180_000); second.push(r.busiest()); five.push(r.busiest(5))
      // Every card is named in the end; a live reaction whose moment has passed is not.
      expect(new Set(r.all().flatMap((m) => (m.kind === 'card' ? [m.card_id] : []))).size).toBe(n); expect(r.at.length).toBe(n)
    }
    // Two pages can speak in the same moment by chance, so one second alone may be busier.
    expect(second.sort((x, y) => x - y)[27]).toBeLessThanOrEqual(60); expect(Math.max(...five)).toBeLessThanOrEqual(40)
  })
  it('is quick with few people', () => {
    expect(TOGETHER_MS + TURNS * turnMs(3)).toBeLessThan(1000)
    expect(turnMs(20)).toBe((20 * 1000) / BUDGET_PER_SECOND)
  })
  const one = (people = 4, ok = true) => { const send = vi.fn<(messages: EngagementMessage[]) => boolean>(() => ok); return { send, box: createOutbox(send, () => people, () => 0) } }
  it('names a card once, and sends different things together', () => {
    const { send, box } = one(); box.add(changed('a')); box.add(changed('a')); box.add(changed('b')); box.add(answers)
    vi.advanceTimersByTime(TOGETHER_MS)
    expect(send).toHaveBeenCalledExactlyOnceWith([changed('a'), changed('b'), answers])
  })
  it('does not repeat what somebody else has said, because whoever heard it reads', () => {
    const { send, box } = one(); box.add(answers); box.add(changed('a')); box.heard([{ kind: 'polls' }, changed('a')])
    vi.advanceTimersByTime(10_000); expect(send).not.toHaveBeenCalled(); expect(vi.getTimerCount()).toBe(0)
    box.add(changed('b')); box.add({ kind: 'mood' }); box.heard([changed('a'), answers]); vi.advanceTimersByTime(10_000)
    expect(send).toHaveBeenCalledExactlyOnceWith([changed('b'), { kind: 'mood' }])
  })
  it('tells at once that a poll was started or closed', () => {
    const { send, box } = one(20); box.heard([answers]); box.add({ kind: 'polls' })
    expect(send).toHaveBeenCalledExactlyOnceWith([{ kind: 'polls' }])
  })
  it('puts a few live reactions into one message and drops those whose moment has passed', () => {
    const { send, box } = one(); for (let i = 0; i < 9; i++) box.add({ kind: 'live', reactions: ['fire'] })
    vi.advanceTimersByTime(TOGETHER_MS); expect(send).toHaveBeenCalledExactlyOnceWith([{ kind: 'live', reactions: Array(MAX_LIVE_TOGETHER).fill('fire') }])
    const busy = one(20); busy.box.add({ kind: 'live', reactions: ['fire'] })
    for (let t = 0; t <= LIVE_STALE_MS; t += 500) { busy.box.heard([]); vi.advanceTimersByTime(500) }
    vi.advanceTimersByTime(10_000); expect(busy.send).not.toHaveBeenCalled()
  })
  it('sends the rest later when there is much, and keeps nothing without a channel', () => {
    const { send, box } = one(); for (let i = 0; i < MAX_TOGETHER + 2; i++) box.add(changed(`c${i}`))
    vi.advanceTimersByTime(10_000); expect(send.mock.calls.map(([m]) => m.length)).toEqual([MAX_TOGETHER, 2])
    const off = one(4, false); off.box.add(answers); vi.advanceTimersByTime(10_000); expect(off.send).toHaveBeenCalledTimes(1); expect(vi.getTimerCount()).toBe(0)
  })
})

describe('choices that replace each other', () => {
  const ok = (data: unknown) => ({ data, error: null, status: 200 })
  it('sends one at a time, and of what comes meanwhile only the last', async () => {
    const lanes = createLatestWins(), sent: number[] = [], done: [Outcome, boolean][] = []
    const send = (n: number) => lanes.send('k', async () => { sent.push(n); await new Promise((r) => setTimeout(r, 100)); return ok(n) }, (o, newer) => done.push([o, newer]))
    ;[1, 2, 3, 4].forEach(send)
    await vi.advanceTimersByTimeAsync(500)
    expect(sent).toEqual([1, 4])
    expect(done).toEqual([[{ data: 1 }, true], [{ data: 4 }, false]])
  })
  it('repeats once without an answer, and never after a refusal', async () => {
    const lanes = createLatestWins(), done = vi.fn()
    const lost = vi.fn(async () => { throw new Error('offline') }), refused = vi.fn(async () => ({ data: null, error: { message: 'no' }, status: 400 }))
    lanes.send('a', lost, done); lanes.send('b', refused, done)
    await vi.advanceTimersByTimeAsync(RETRY_AFTER_MS * 3)
    expect([lost.mock.calls.length, refused.mock.calls.length]).toEqual([2, 1])
    expect(done.mock.calls.map(([o]) => o)).toEqual([{ error: { message: 'no' } }, { noAnswer: true }])
  })
  it('shows a click at once and counts it only once', () => {
    const saved = { rev: 1, counts: { fire: 2 }, mine: [] }
    expect(withWishes('c', saved, { 'react:c:fire': true, 'react:other:fire': true })).toEqual({ rev: 1, counts: { fire: 3 }, mine: ['fire'] })
    expect(withWishes('c', { rev: 2, counts: { fire: 3 }, mine: ['fire'] }, { 'react:c:fire': true }).counts).toEqual({ fire: 3 })
    expect(withWishes('c', { rev: 2, counts: { fire: 1 }, mine: ['fire'] }, { 'react:c:fire': false })).toEqual({ rev: 2, counts: {}, mine: [] })
  })
  it('takes a refused choice back and says why', async () => {
    inPhase('lobby')
    const s = server({}); s.rpc.mockResolvedValueOnce({ data: null, error: { code: 'P0001', message: 'The retro has started', hint: 'open' }, status: 400 } as never)
    chooseMood(s.client, RETRO, 'happy')
    expect(engagement().wishes.mood).toBe('happy')
    await flush()
    expect(engagement().wishes).toEqual({})
    expect(toast.error).toHaveBeenCalledWith('The retro has started')
  })
  it('does not send a sixth reaction', () => {
    inPhase('group', { cards: [card('c')] })
    const mine = CARD_REACTION_IDS.slice(0, 5), s = server({})
    useEngagementStore.setState({ reactions: { c: { rev: 1, counts: Object.fromEntries(mine.map((r) => [r, 1])), mine } } })
    expect(reactToCard(s.client, 'c', 'legendary', true)).toBe(false)
    expect(s.rpc).not.toHaveBeenCalled()
  })
})

describe('live reactions', () => {
  it('allows three at once, then one every two seconds', () => {
    let t = 0
    const allowed = createAllowance(() => 1, () => t)
    expect(Array.from({ length: 5 }, () => allowed())).toEqual([true, true, true, false, false])
    t += REFILL_MS
    expect([allowed(), allowed()]).toEqual([true, false])
    t += 60 * REFILL_MS
    expect(Array.from({ length: BURST + 1 }, () => allowed())).toEqual([true, true, true, false])
  })
  it('lets people in a big group wait longer', () => {
    let t = 0
    const allowed = createAllowance(() => 2 * SMALL_GROUP, () => t); for (let i = 0; i < BURST; i++) allowed()
    t += REFILL_MS; expect(allowed()).toBe(false); t += REFILL_MS; expect(allowed()).toBe(true)
  })
  it('are off unless the build switches them on: nothing is sent, nothing is shown, the rest works', async () => {
    vi.stubEnv('NEXT_PUBLIC_LIVE_REACTIONS', ''); const send = vi.fn(), show = vi.spyOn(liveEffects, 'show')
    inPhase('group', { cards: [card('c')], realtimeChannel: { state: 'joined', send } as unknown as Store['realtimeChannel'] })
    const s = server({ playful_state: { offers: OFFERS, mood: MOOD, polls: [], reactions: [{ card_id: 'c', counts: { fire: 1 }, mine: [] }] } }), sync = createEngagementSync(s.client, RETRO); sync.check(true, true); await flush()
    expect(reactLive('fire')).toBe(false); vi.advanceTimersByTime(10_000); expect(send).not.toHaveBeenCalled()
    sync.receive({ messages: [{ kind: 'live', reactions: ['fire'] }, { kind: 'card', card_id: 'c' }] }); await vi.advanceTimersByTimeAsync(5000)
    expect(show).not.toHaveBeenCalled(); expect(s.calls).toHaveLength(2); expect(engagement().reactions!.c.counts).toEqual({ fire: 1 }); show.mockRestore(); sync.stop()
  })
  it('limits what is on screen and what waits, also when somebody floods the channel', () => {
    const effects = createLiveEffects()
    let shown: Floating[] = [], total = 0
    effects.show('fire') // nobody looks: not kept for later
    const stop = effects.listen((f) => { total = Math.max(total, ...f.map((x) => x.id)); shown = f })
    for (let i = 0; i < 500; i++) effects.show(i % 2 ? 'fire' : 'heart')
    vi.advanceTimersByTime(GAP_MS * 100)
    expect(shown.length).toBeLessThanOrEqual(MAX_FLOATING)
    expect(total).toBeLessThanOrEqual(MAX_WAITING + 1)
    stop()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('shows the sender’s own even when the screen is full', () => {
    const effects = createLiveEffects(); let shown: Floating[] = []
    effects.listen((f) => { shown = f })
    for (let i = 0; i < 40; i++) { effects.show(i % 2 ? 'fire' : 'heart'); vi.advanceTimersByTime(GAP_MS) }
    effects.show('rocket', true); vi.advanceTimersByTime(GAP_MS)
    expect(shown.length).toBe(MAX_FLOATING)
    expect(shown.at(-1)?.reaction).toBe('rocket')
  })
})

describe('in step with the database', () => {
  type Row = { card_id: string; counts: Record<string, number>; mine: string[] }
  type Asked = { p_parts: string[]; p_card_ids?: string[] }
  /** What playful_state() of 080 answers, from what is saved. */
  const start = (phase: string, saved: { mood?: object; polls?: object[]; reactions?: Row[] | null; offers?: string[] } = {}, ids = ['c']) => {
    inPhase(phase, { cards: ids.map((id) => card(id)) })
    const db = { mood: MOOD as object, polls: [POLL] as object[], reactions: [{ card_id: 'c', counts: { fire: 1 }, mine: ['fire'] }] as Row[] | null, offers: OFFERS, ...saved }
    const s = server({}), asked: Asked[] = []
    s.rpc.mockImplementation(((name: string, args: Asked) => {
      s.calls.push(name)
      if (name !== 'playful_state') throw new Error(name)
      asked.push(args)
      const now = structuredClone(db), has = (p: string) => now.offers.includes(p) && args.p_parts.includes(p)
      const data = { offers: now.offers, ...(has('mood') ? { mood: now.mood } : {}), ...(has('polls') ? { polls: now.polls } : {}),
        ...(has('reactions') ? { reactions: now.reactions?.filter((r) => !args.p_card_ids || args.p_card_ids.includes(r.card_id)) ?? null } : {}) }
      return s.answer({ data, error: null, status: 200 })
    }) as never)
    const sync = createEngagementSync(s.client, RETRO)
    return { ...s, db, asked, sync, async join() { sync.check(true, true); await flush(); asked.length = 0 } }
  }
  const says = (...messages: object[]) => ({ messages })
  const soon = () => vi.advanceTimersByTimeAsync(3_000)

  it('asks for everything in one request', async () => {
    for (const phase of ['lobby', 'write', 'group']) {
      const s = start(phase, { reactions: phase === 'group' ? undefined : [] }); s.sync.check(true, true); await flush()
      const more = { lobby: ['words', 'recap'], write: ['build'], group: [] }[phase]!
      expect(s.asked).toEqual([{ p_retro_id: RETRO, p_parts: ['mood', 'polls', 'reactions', ...more] }])
      expect([engagement().mood, engagement().polls]).toEqual([MOOD, [POLL]]); s.sync.stop()
      expect(engagement()).toEqual(emptyEngagement)
    }
  })
  it('rests for a minute when nothing was missed, and ten seconds when realtime is down', async () => {
    const { sync, asked, join } = start('group'); await join()
    vi.advanceTimersByTime(DEGRADED_MS); sync.check(false, true); expect(asked).toHaveLength(0)
    // The connection goes: one read once it is back, or after a while without it.
    sync.check(true, false); await flush(); expect(asked).toHaveLength(0); sync.check(true, true); await flush(); expect(asked).toHaveLength(1); asked.length = 0
    sync.check(true, false); vi.advanceTimersByTime(DEGRADED_MS); sync.check(false, false); await flush(); expect(asked).toHaveLength(1)
    vi.advanceTimersByTime(SETTLED_MS); sync.check(false, true); await flush(); expect(asked).toHaveLength(2); sync.stop()
  })
  it('a move to the next phase costs a read only where something can be new', async () => {
    const closed = { ...MOOD, open: false }
    const s = start('lobby', { reactions: [], polls: [] }); await s.join()
    s.db.mood = closed; inPhase('write'); await soon()
    expect(s.asked.map((a) => a.p_parts)).toEqual([['mood']]) // the totals of the check-in
    inPhase('group'); expect(engagement().reactions).toEqual({}); inPhase('vote'); inPhase('discuss'); await soon()
    expect(s.asked).toHaveLength(1) // there were no reactions, and the texts stay open
    s.sync.receive(says({ kind: 'polls' })); s.db.polls = [POLL]; await soon(); expect(s.asked).toHaveLength(2)
    inPhase('summary'); await soon(); expect(s.asked.map((a) => a.p_parts)).toEqual([['mood'], ['polls'], ['polls']]); s.sync.stop()
  })
  it('reads the reactions at grouping when there are some from before', async () => {
    const s = start('write', { reactions: null, mood: { ...MOOD, open: false } }); await s.join()
    s.db.reactions = [{ card_id: 'c', counts: { fire: 2 }, mine: [] }]; inPhase('group'); await soon()
    expect(engagement().reactions!.c.counts).toEqual({ fire: 2 }); inPhase('write'); expect(engagement().reactions).toBeNull()
    inPhase('group'); await soon(); expect(s.asked).toHaveLength(2); expect(engagement().reactions!.c.counts).toEqual({ fire: 2 }); s.sync.stop()
  })
  it('keeps in mind which card was named before this page knew that the texts are open', async () => {
    const s = start('write', { reactions: [], mood: { ...MOOD, open: false } }); await s.join()
    s.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon(); expect(s.asked).toHaveLength(0)
    s.db.reactions = [{ card_id: 'c', counts: { heart: 1 }, mine: [] }]; inPhase('group'); await soon()
    expect(s.asked).toEqual([expect.objectContaining({ p_card_ids: ['c'] })]); expect(engagement().reactions!.c.counts).toEqual({ heart: 1 }); s.sync.stop()
  })
  it('a read that began before one\'s own answer does not take it back', async () => {
    const s = start('group'); await s.join(); s.hold(); vi.advanceTimersByTime(SETTLED_MS); s.sync.check(false, true); await flush()
    const mine = { ...POLL, mine: 1, answered: 1 }; applyPolls([mine]); s.db.polls = [mine]; s.release(); await flush(); expect(engagement().polls).toEqual([mine])
    s.release(); await soon(); s.release(); await flush(); expect(s.asked).toHaveLength(2); expect(engagement().polls).toEqual([mine]); s.sync.stop()
  })
  it('Team Mood is news only for a page that saw the check-in end', async () => {
    const closed = { ...MOOD, open: false }, s = start('lobby', { reactions: [], polls: [] }); await s.join(); expect(engagement().moodNews).toBe(false)
    s.db.mood = closed; inPhase('write'); await soon(); expect(engagement().moodNews).toBe(true); s.sync.stop()
    const late = start('write', { reactions: [], polls: [], mood: closed }); await late.join(); expect(engagement().mood).toEqual(closed); expect(engagement().moodNews).toBe(false); late.sync.stop()
  })
  it('forgets all reactions when the texts close, also those that arrive late', async () => {
    const s = start('group'); await s.join(); expect(engagement().reactions).toHaveProperty('c')
    s.hold(); vi.advanceTimersByTime(SETTLED_MS); s.sync.check(false, true)
    inPhase('write'); expect(engagement().reactions).toBeNull()
    s.release(); await flush(); expect(engagement().reactions).toBeNull(); s.sync.stop()
  })

  describe('a message', () => {
    const lies = [
      { kind: 'card', card_id: 'c', rev: Number.MAX_SAFE_INTEGER, counts: { fire: 500 }, mine: ['heart'] },
      { kind: 'card', card_id: 'unknown', counts: { fire: 9 } }, { kind: 'answers', poll: 'p1', answered: 4, counts: [4, 0] },
      { kind: 'mood', answered: 4, counts: { sad: 4 } }, { kind: 'polls', polls: [{ ...POLL, open: false, counts: [9, 0] }] }, { kind: 'reactions', reactions: {} },
    ]
    it.each(['lobby', 'write', 'group', 'summary'])('changes nothing that is shown, whatever it says: only a read does (%s)', async (phase) => {
      const s = start(phase, phase === 'group' || phase === 'summary' ? {} : { reactions: [] }); await s.join()
      const shown = structuredClone(engagement()); const states: object[] = [], stop = useEngagementStore.subscribe((x) => states.push(structuredClone(x)))
      s.sync.receive(says(...lies)); expect(engagement()).toEqual(shown)
      for (let i = 0; i < 30; i++) { s.sync.receive(says(...lies)); await vi.advanceTimersByTimeAsync(500) }
      const totals = (x: object) => { const { mood, polls, reactions } = x as ReturnType<typeof engagement>; return { mood, polls, reactions } }
      states.forEach((x) => expect(totals(x)).toEqual(totals(shown))); stop(); s.sync.stop()
    })
    it('names the cards to read, and no other is read', async () => {
      const s = start('group', { reactions: [] }, ['c', 'd', 'e']); await s.join()
      s.db.reactions = ['c', 'd', 'e'].map((id) => ({ card_id: id, counts: { fire: 3 }, mine: [] }))
      s.sync.receive(says({ kind: 'card', card_id: 'c' }, { kind: 'card', card_id: 'x' })); s.sync.receive(says({ kind: 'card', card_id: 'e' })); await soon()
      expect(s.asked).toEqual([{ p_retro_id: RETRO, p_parts: ['reactions'], p_card_ids: ['c', 'e'] }])
      expect(Object.keys(engagement().reactions!)).toEqual(['c', 'e']); s.sync.stop()
    })
    it('a card without reactions any more is empty again', async () => {
      const s = start('group'); await s.join(); s.db.reactions = []
      s.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon(); expect(engagement().reactions).toEqual({}); s.sync.stop()
    })
    it.each([4, 20])('a flood makes a page of %i people read now and then, not more', async (people) => {
      const s = start('group', {}, Array.from({ length: 60 }, (_, i) => `c${i}`)); useRetroStore.setState({ participants: Array.from({ length: people }, (_, id) => ({ id })) as unknown as Store['participants'] }); await s.join()
      for (let t = 0; t < 60_000; t += 100) { s.sync.receive(says({ kind: 'card', card_id: `c${(t / 100) % 60}` }, { kind: 'answers' })); await vi.advanceTimersByTimeAsync(100) }
      expect(s.asked.length).toBeLessThanOrEqual(60_000 / gapMs(people) + 1)
      s.asked.forEach((a) => expect(a.p_card_ids?.length ?? 0).toBeLessThanOrEqual(MAX_CARDS_NAMED)); s.sync.stop()
    })
    it('a new poll is shown soon; a flood of that is limited as well', async () => {
      const s = start('write', { polls: [], reactions: [] }); await s.join(); s.db.polls = [POLL]
      s.sync.receive(says({ kind: 'polls' })); await vi.advanceTimersByTimeAsync(1000); expect(engagement().polls).toEqual([POLL]); s.asked.length = 0
      for (let i = 0; i < 100; i++) { s.sync.receive(says({ kind: 'polls' })); await vi.advanceTimersByTimeAsync(100) }
      expect(s.asked.length).toBeLessThanOrEqual(11); s.sync.stop()
    })
    it('waits while nobody looks at the page', async () => {
      const s = start('group'); await s.join()
      const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      s.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon(); expect(s.asked).toHaveLength(0); hidden.mockRestore(); s.sync.stop()
    })
    it('plays an animated reaction of somebody else when the read brings it, not one’s own and not at the first look', async () => {
      const s = start('group', { reactions: [{ card_id: 'c', counts: { legendary: 1 }, mine: [] }] }); const play = vi.fn(), off = ['legendary', 'applause'].map((r) => onArrival('c', r as 'legendary', () => play(r)))
      await s.join(); vi.advanceTimersByTime(100); expect(play).not.toHaveBeenCalled()
      s.db.reactions = [{ card_id: 'c', counts: { legendary: 2, applause: 1 }, mine: ['applause'] }]; useEngagementStore.setState({ wishes: { 'react:c:applause': true } })
      s.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon(); expect(play.mock.calls).toEqual([['legendary']]); off.forEach((f) => f()); s.sync.stop()
    })
  })

  /** Several pages on one database: who clicks saves first, hears the others 50 ms later or more, and says what is left to say. */
  it.each([5, 20])('after %i people clicked at almost the same moment every page has every click', async (n) => {
    const page = async () => { vi.resetModules(); return { sync: await import('@/lib/engagement/sync'), store: await import('@/lib/engagement/store'), retro: await import('@/lib/store/retro-store'), actions: await import('@/lib/engagement/actions') } }
    const PAGES: Awaited<ReturnType<typeof page>>[] = []; for (let i = 0; i < n; i++) PAGES.push(await page())
    const saved: Record<string, number> = {}; let rev = 0, reads = 0, sent = 0; const ids = ['c', 'd', 'e']
    const row = (id: string) => ({ card_id: id, counts: saved[id] ? { fire: saved[id] } : {}, mine: [] })
    const later = <T,>(f: () => T) => new Promise<{ data: T; error: null; status: number }>((done) => setTimeout(() => { const data = f(); setTimeout(() => done({ data, error: null, status: 200 }), 40) }, 40))
    const client = { rpc: (name: string, a: { p_card_id: string; p_card_ids?: string[] }) => name === 'set_card_reaction'
      ? later(() => { saved[a.p_card_id] = (saved[a.p_card_id] ?? 0) + 1; return { ...row(a.p_card_id), rev: ++rev } })
      : (reads++, later(() => ({ offers: OFFERS, polls: [], reactions: (a.p_card_ids ?? ids).filter((id) => saved[id]).map(row) }))) } as unknown as SupabaseClient<Database>
    const syncs = PAGES.map((p, i) => {
      const send = (m: { payload: object }) => { sent++; PAGES.forEach((_, k) => { if (k !== i) setTimeout(() => syncs[k].receive(structuredClone(m.payload)), 50 + ((k * 37) % 150)) }) }
      p.retro.useRetroStore.setState({ retro: { id: RETRO, phase: 'group' } as Store['retro'], cards: ids.map((id) => card(id)), participants: Array.from({ length: n }, (_, id) => ({ id })) as unknown as Store['participants'], realtimeChannel: { state: 'joined', send } as unknown as Store['realtimeChannel'] })
      return p.sync.createEngagementSync(client, RETRO)
    })
    syncs.forEach((s) => s.check(true, true)); await vi.advanceTimersByTimeAsync(8000); reads = 0
    PAGES.forEach((p, i) => setTimeout(() => p.actions.reactToCard(client, ids[i % 3], 'fire', true), (i * 170) % 1500)); await vi.advanceTimersByTimeAsync(20_000)
    expect(ids.reduce((sum, id) => sum + (saved[id] ?? 0), 0)).toBe(n)
    PAGES.forEach((p) => expect(Object.fromEntries(Object.entries(p.store.useEngagementStore.getState().reactions!).map(([id, r]) => [id, r.counts.fire]))).toEqual(saved))
    expect(reads).toBeLessThanOrEqual(5 * n); expect(sent).toBeLessThan(n + 3); syncs.forEach((s) => s.stop())
  })

  describe('one’s own click', () => {
    const mine = (rev: number, counts: object) => ({ card_id: 'c', rev, counts, mine: ['fire', 'heart'] })
    it('a slow read does not undo it, and the card is read again', async () => {
      const s = start('group'); await s.join()
      s.hold(); vi.advanceTimersByTime(SETTLED_MS); s.sync.check(false, true)
      applyCardReactions(mine(5, { fire: 1, heart: 1 })); s.db.reactions = [{ card_id: 'c', counts: { fire: 1, heart: 4 }, mine: ['fire', 'heart'] }]
      s.release(); await flush(); expect(engagement().reactions!.c.counts).toEqual({ fire: 1, heart: 1 })
      await soon(); expect(engagement().reactions!.c.counts).toEqual({ fire: 1, heart: 4 }); expect(s.asked.at(-1)!.p_card_ids).toEqual(['c']); s.sync.stop()
    })
    it('an answer that comes after a later read does not stay', async () => {
      const s = start('group'); await s.join()
      const reply = { card_id: 'c', rev: 3, counts: { fire: 1, heart: 1 }, mine: ['fire', 'heart'] }; let answer = () => {}
      s.rpc.mockImplementationOnce((() => new Promise((done) => { answer = () => done({ data: reply, error: null, status: 200 }) })) as never)
      reactToCard(s.client, 'c', 'heart', true)
      s.db.reactions = [{ card_id: 'c', counts: { fire: 1, heart: 5 }, mine: ['fire', 'heart'] }]; s.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon()
      answer(); await flush(); await soon(); expect(engagement().reactions!.c.counts).toEqual({ fire: 1, heart: 5 }); s.sync.stop()
    })
    it('of two answers the newer one counts, whichever comes first', () => {
      inPhase('group'); applyCardReactions(mine(9, { heart: 2 })); applyCardReactions(mine(8, { heart: 1 })); expect(engagement().reactions!.c.counts).toEqual({ heart: 2 })
    })
  })
  it('leaves out what the database does not offer', async () => {
    const some = start('group', { offers: ['polls'] }); await some.join(); some.sync.receive(says({ kind: 'card', card_id: 'c' })); await soon()
    expect([engagement().mood, engagement().reactions, engagement().reactionsOffered, engagement().polls]).toEqual([null, null, false, [POLL]]); expect(some.asked).toHaveLength(0); some.sync.stop()
    const none = start('group'); none.rpc.mockImplementation((async () => { none.calls.push('x'); return { data: null, error: { code: 'PGRST202' }, status: 404 } }) as never)
    await none.join(); vi.advanceTimersByTime(SETTLED_MS); none.sync.check(false, true); await flush()
    expect([engagement().mood, engagement().polls, engagement().reactionsOffered, none.calls.length]).toEqual([null, null, false, 1]); none.sync.stop()
  })
  it('tries again with the next check when a read failed', async () => {
    const s = start('group'); s.rpc.mockImplementationOnce((async () => ({ data: null, error: { code: '57014' }, status: 500 })) as never)
    await s.join(); expect(engagement().polls).toBeNull(); s.sync.check(false, true); await flush(); expect(engagement().polls).toEqual([POLL]); s.sync.stop()
  })
  it('shows no live reaction that is unknown, switched off or behind a hidden page', () => {
    const { sync } = start('group'); const show = vi.spyOn(liveEffects, 'show')
    ;[undefined, 'nonsense', '<b>', 'constructor'].forEach((reaction) => sync.receive({ messages: [{ kind: 'live', reactions: [reaction] }] })); sync.receive({ messages: [{ kind: 'live', reactions: 'fire' }] }); [null, 'x', 5, { kind: 'live', reactions: ['fire'] }, { messages: 'x' }, { messages: [null, 5, 'x'] }].forEach((m) => sync.receive(m))
    setPlayfulPref({ liveReactions: false }); sync.receive({ messages: [{ kind: 'live', reactions: ['fire'] }] }); setPlayfulPref({ liveReactions: true })
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden'); sync.receive({ messages: [{ kind: 'live', reactions: ['fire'] }] }); hidden.mockRestore()
    expect(show).not.toHaveBeenCalled(); sync.receive({ messages: [{ kind: 'live', reactions: ['fire'] }] }); expect(show).toHaveBeenCalledTimes(1); show.mockRestore(); sync.stop()
  })
  it('tells the others only over a joined channel, without own choices', async () => {
    const send = vi.fn(), channel = { state: 'joining', send }
    inPhase('group', { cards: [card('c')], realtimeChannel: channel as unknown as Store['realtimeChannel'] })
    tellOthers({ kind: 'polls' }); expect(send).not.toHaveBeenCalled(); channel.state = 'joined'
    const s = server({ set_card_reaction: { card_id: 'c', rev: 3, counts: { fire: 1 }, mine: ['fire'] } }); reactToCard(s.client, 'c', 'fire', true); await flush(); vi.advanceTimersByTime(5000)
    expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'broadcast', event: ENGAGEMENT_EVENT, payload: { messages: [{ kind: 'card', card_id: 'c' }] } })
  })
  it('sends quick live reactions as one message, shows one’s own at once, and takes at most three from a message', () => {
    const send = vi.fn(), show = vi.spyOn(liveEffects, 'show'); inPhase('group', { realtimeChannel: { state: 'joined', send } as unknown as Store['realtimeChannel'] })
    vi.advanceTimersByTime(BURST * REFILL_MS); expect(['fire', 'heart', 'fire', 'joy'].map((r) => reactLive(r as 'fire'))).toEqual([true, true, true, false]); expect(show).toHaveBeenCalledTimes(3); expect(send).not.toHaveBeenCalled()
    vi.advanceTimersByTime(5000); expect(send).toHaveBeenCalledExactlyOnceWith({ type: 'broadcast', event: ENGAGEMENT_EVENT, payload: { messages: [{ kind: 'live', reactions: ['fire', 'heart', 'fire'] }] } })
    show.mockClear(); const { sync } = start('group'); sync.receive({ messages: [{ kind: 'live', reactions: Array(500).fill('fire') }] }); expect(show).toHaveBeenCalledTimes(MAX_LIVE_TOGETHER); show.mockRestore(); sync.stop()
  })
  it('ignores an answer for a retro that was left', async () => {
    inPhase('lobby'); const s = server({ set_retro_mood: { ...MOOD, mine: 'sad' } }); s.hold(); chooseMood(s.client, RETRO, 'sad')
    useRetroStore.setState({ retro: null }); useEngagementStore.setState(emptyEngagement, true); s.release(); await flush()
    expect(engagement()).toEqual(emptyEngagement)
  })
})
