/**
 * Card consistency between the realtime hook, its safety poll and the write
 * phase's optimistic card lifecycle (RN-006, RN-007, RN-042, RN-043).
 *
 * PR 4. S1–S13 are the investigation scenarios; 23 of them failed on main at
 * d4d01c9. The section after them covers the phase 2 implementation.
 *
 * The hook, the Zustand store and WritePhase are the real ones. Only their
 * edges are replaced:
 * - a fake Supabase client whose channel lets a test fire postgres_changes,
 *   broadcasts and status changes, and whose REST queries answer from an
 *   in-memory table, either at once or held until the test releases them
 *   (a held query keeps the rows it read when it was sent, like a real one);
 * - the card server actions, as controlled deferred promises.
 * Time is fake, so the 5 second poll only runs when a test advances it.
 * All data is synthetic.
 */
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { POLL_STALL_MS, useRetroRealtime } from '@/hooks/use-retro-realtime'
import { POLL_INTERVALS } from '@/lib/realtime/poll-schedule'
import { useRetroStore } from '@/lib/store/retro-store'
import { asBoardCard } from './helpers/board-cards'
import { BROADCAST_GRACE_MS, MAX_TRACKED_ENTRIES } from '@/lib/store/card-sync'
import { DRIFT_CONFIRM_MS, DRIFT_WINDOW_MS } from '@/lib/realtime/poll-schedule'
import { useEffect } from 'react'
import WritePhase from '@/components/retro/phases/write-phase'
import { CARD_WRITE_TIMEOUT_MS, cardWriteQueue } from '@/lib/store/card-write-queue'
import type { Database } from '@/types/supabase'

type Tables = Database['public']['Tables']
type CardRow = Tables['retro_cards']['Row']
type Row = Record<string, unknown>
type Result = { data: unknown; error: { message: string } | null; count?: number | null }

const h = vi.hoisted(() => ({
  client: null as unknown,
  createCard: vi.fn(),
  updateCardContent: vi.fn(),
  deleteCard: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
}))

vi.mock('@/lib/supabase/client', () => ({ createClient: () => h.client }))
vi.mock('@/app/actions/card', () => ({
  createCard: h.createCard,
  updateCardContent: h.updateCardContent,
  deleteCard: h.deleteCard,
}))
vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: vi.fn() }))
vi.mock('@/lib/heartbeat', () => ({ HEARTBEAT_MS: 60_000, sendHeartbeat: () => () => {} }))
vi.mock('@/components/retro/phase-controls', () => ({ PhaseControls: () => null }))
vi.mock('@/components/retro/phase-timer', () => ({ default: () => null }))
vi.mock('sonner', () => ({ toast: { error: h.toastError, warning: h.toastWarning, success: vi.fn() } }))
// Animations off. A click on a motion element stands in for its animation
// finishing, which is how the hold-to-delete button fires.
vi.mock('framer-motion', async () => {
  const React = await import('react')
  const div = ({ children, initial, animate, exit, layout, transition, onAnimationComplete, ...rest }: Record<string, unknown>) => {
    void initial; void animate; void exit; void layout; void transition
    return React.createElement('div', { ...rest, 'data-motion': '', onClick: onAnimationComplete }, children as React.ReactNode)
  }
  return {
    motion: { div },
    AnimatePresence: ({ children }: { children: React.ReactNode }) => React.createElement(React.Fragment, null, children),
  }
})

const RETRO_A = '00000000-0000-4000-8000-0000000000aa'
const RETRO_B = '00000000-0000-4000-8000-0000000000bb'
const ME = '00000000-0000-4000-8000-000000000001'
const OTHER = '00000000-0000-4000-8000-000000000002'
const TEMP = '00000000-0000-4000-8000-0000000000e0'
const REAL = '00000000-0000-4000-8000-0000000000c0'
const AT = '2026-01-01T00:00:00Z'
// The degraded cadence (realtime disconnected), which these tests were written
// against; a healthy channel reconciles fully every POLL_INTERVALS.healthyFullMs.
const POLL_MS = POLL_INTERVALS.degradedFullMs

// ---------------------------------------------------------------- fakes

/** The status the fake channel reports when the hook subscribes. */
let subscribeAs: 'SUBSCRIBED' | 'CHANNEL_ERROR' = 'SUBSCRIBED'
/**
 * For tests written against the old fixed 5 s cadence: the channel never
 * subscribes, so the hook polls fully every 5 s from mount, as it did before,
 * with no catch-up reconciliation at mount. Each caller says why it needs it;
 * the healthy-cadence counterparts are in the "adaptive polling" section.
 */
function disconnectedChannel() {
  subscribeAs = 'CHANNEL_ERROR'
}

class FakeChannel {
  handlers: { type: string; filter: Record<string, string>; cb: (payload: unknown) => void }[] = []
  sent: { type: string; event: string; payload: Record<string, unknown> }[] = []
  status: ((status: string) => void) | null = null
  state = 'joined'
  constructor(public name: string) {}
  on(type: string, filter: Record<string, string>, cb: (payload: unknown) => void) {
    this.handlers.push({ type, filter, cb })
    return this
  }
  subscribe(cb: (status: string) => void) {
    this.status = cb
    cb(subscribeAs) // healthy by default; see useDisconnectedChannel()
    return this
  }
  track = vi.fn(async () => 'ok')
  send = vi.fn(async (msg: { type: string; event: string; payload: Record<string, unknown> }) => {
    this.sent.push(msg)
    return 'ok'
  })
  presenceState() {
    return {}
  }
  /** Delivers a postgres_changes event. */
  db(table: string, eventType: string, record?: Row, old?: Row) {
    act(() => {
      this.handlers
        .filter((x) => x.type === 'postgres_changes' && x.filter.table === table && (x.filter.event === '*' || x.filter.event === eventType))
        .forEach((x) => x.cb({ eventType, new: record ?? {}, old: old ?? {} }))
    })
  }
  /** Delivers many events in one act. */
  flood(fn: (emit: { db: (table: string, type: string, record?: Row, old?: Row) => void; broadcast: (event: string, payload: Row) => void }) => void) {
    act(() => {
      fn({
        db: (table, eventType, record, old) =>
          this.handlers
            .filter((x) => x.type === 'postgres_changes' && x.filter.table === table && (x.filter.event === '*' || x.filter.event === eventType))
            .forEach((x) => x.cb({ eventType, new: record ?? {}, old: old ?? {} })),
        broadcast: (event, payload) =>
          this.handlers.filter((x) => x.type === 'broadcast' && x.filter.event === event).forEach((x) => x.cb({ payload })),
      })
    })
  }
  /** Delivers a broadcast. */
  broadcast(event: string, payload: Row) {
    act(() => {
      this.handlers.filter((x) => x.type === 'broadcast' && x.filter.event === event).forEach((x) => x.cb({ payload }))
    })
  }
  cardSyncSent() {
    return this.sent.filter((m) => m.event === 'card_sync').map((m) => m.payload)
  }
}

type Pending = { table: string; resolve: (override?: Result) => void }

class FakeSupabase {
  db: Record<string, Row[]> = {
    retros: [],
    retro_participants: [],
    retro_groups: [],
    retro_cards: [],
    retro_votes: [],
    action_items: [],
  }
  held = new Set<string>()
  pending: Pending[] = []
  requests: string[] = []
  /** Card reads by id (the create lookup), as opposed to reads of the whole retro. */
  lookups: string[] = []
  channels: FakeChannel[] = []
  /** PostgREST's max-rows: a longer result is cut without an error. */
  rowCap = Infinity
  /** Tables whose next request throws instead of answering. */
  throwNext = new Set<string>()
  /** Request numbers (1-based, per table) that answer with an error. */
  failing = new Map<string, Set<number>>()
  /** Answer without a row count, as a server that does not report one would. */
  countless = false
  /** Answer every request this many ms late (fake timers). */
  delayMs = 0
  /** Request numbers (1-based, per table) that never answer. */
  hanging = new Map<string, Set<number>>()
  /** Runs before the nth request of a table reads the data, e.g. to change rows between pages. */
  beforeRead: ((table: string, n: number) => void) | null = null
  private seen = new Map<string, number>()
  nth(table: string) {
    const n = (this.seen.get(table) ?? 0) + 1
    this.seen.set(table, n)
    return n
  }
  auth = { getUser: vi.fn(async () => ({ data: { user: { id: ME } } })) }
  removeChannel = vi.fn(async () => 'ok')
  rpc = vi.fn((name: string, args?: { p_retro_id: string }, options?: { count?: string; head?: boolean }) =>
    name.startsWith('board_cards')
      ? new FakeQuery(this, 'retro_cards', asBoardCard(ME, this.db.retros)).select('*', options).eq('retro_id', args!.p_retro_id)
      : Promise.resolve({ data: null, error: null }))
  channel(name: string) {
    const c = new FakeChannel(name)
    this.channels.push(c)
    return c
  }
  from(table: string) {
    return new FakeQuery(this, table)
  }
}

class FakeQuery implements PromiseLike<Result> {
  private filters: [string, (v: unknown) => boolean][] = []
  private isSingle = false
  private maybe = false
  private head = false
  private withCount = false
  private orderBy: string | null = null
  private max = Infinity
  constructor(private server: FakeSupabase, private table: string, private view = (r: Row) => ({ ...r })) {}
  select(_columns?: string, options?: { count?: string; head?: boolean }) {
    this.withCount = !!options?.count
    this.head = !!options?.head
    return this
  }
  eq(column: string, value: unknown) {
    if (this.table === 'retro_cards' && column === 'id') this.server.lookups.push(String(value))
    this.filters.push([column, (v) => v === value])
    return this
  }
  gt(column: string, value: unknown) { this.filters.push([column, (v) => String(v) > String(value)]); return this }
  in(column: string, values: unknown[]) { this.filters.push([column, (v) => values.includes(v)]); return this }
  order(column: string) { this.orderBy = column; return this }
  limit(n: number) { this.max = n; return this }
  abortSignal() { return this }
  single() { this.isSingle = true; return this }
  maybeSingle() { this.isSingle = true; this.maybe = true; return this }
  then<A = Result, B = never>(onFulfilled?: ((r: Result) => A | PromiseLike<A>) | null, onRejected?: ((e: unknown) => B | PromiseLike<B>) | null) {
    const s = this.server
    s.requests.push(this.table)
    const n = s.nth(this.table)
    s.beforeRead?.(this.table, n)
    if (s.hanging.get(this.table)?.has(n)) return new Promise<Result>(() => {}).then(onFulfilled, onRejected)
    if (s.throwNext.delete(this.table)) return Promise.reject(new Error('Failed to fetch')).then(onFulfilled, onRejected)
    if (s.failing.get(this.table)?.has(n))
      return Promise.resolve<Result>({ data: null, error: { message: 'upstream timeout' }, count: null }).then(onFulfilled, onRejected)
    // Read now: a held query answers later with what the table held when it was sent.
    const matching = s.db[this.table].filter((r) => this.filters.every(([c, test]) => test(r[c])))
    if (this.orderBy) {
      const key = this.orderBy
      matching.sort((a, b) => (String(a[key]) < String(b[key]) ? -1 : String(a[key]) > String(b[key]) ? 1 : 0))
    }
    const rows = matching.slice(0, Math.min(this.max, s.rowCap)).map(this.view)
    const count = this.withCount && !s.countless ? matching.length : null
    const result: Result = this.isSingle
      ? rows[0] ? { data: rows[0], error: null }
        : this.maybe ? { data: null, error: null }
        : { data: null, error: { message: 'JSON object requested, multiple (or no) rows returned' } }
      : this.head ? { data: null, error: null, count }
      : { data: rows, error: null, count }
    const p = s.held.has(this.table)
      ? new Promise<Result>((resolve) => s.pending.push({ table: this.table, resolve: (o) => resolve(o ?? result) }))
      : s.delayMs > 0
        ? new Promise<Result>((resolve) => setTimeout(() => resolve(result), s.delayMs))
        : Promise.resolve(result)
    return p.then(onFulfilled, onRejected)
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

// ---------------------------------------------------------------- helpers

let server: FakeSupabase
const store = () => useRetroStore.getState()
const ids = () => store().cards.map((c) => c.id).sort()
const byId = (id: string) => store().cards.find((c) => c.id === id)
const channel = () => server.channels.at(-1)!

const retroRow = (id: string, phase = 'write') =>
  ({
    id, team_id: 'team-1', name: 'Synthetic retro', template_type: 'start-stop-continue', config: {},
    phase, created_by: ME, moderator_id: ME, created_at: AT, current_discussion_card_id: null,
    archived_at: null, phase_started_at: null,
  }) as unknown as Tables['retros']['Row']

const participantRow = (retroId: string, userId: string, id: string) =>
  ({ id, retro_id: retroId, user_id: userId, joined_at: AT, online: false }) as unknown as Tables['retro_participants']['Row']

const card = (id: string, over: Partial<CardRow> = {}): CardRow => ({
  id, retro_id: RETRO_A, author_id: ME, participant_id: null, content: `Content ${id}`,
  column_name: 'Start', group_id: null, author_revealed: false, created_at: AT, ...over,
})

/** Puts the same retro state on the server and in the store, as the SSR snapshot would. */
/** The texts of others are there from grouping on: tests about them pass `phase`. */
function seed(retroId: string, cards: CardRow[], phase = 'write') {
  const participants = [participantRow(retroId, ME, `p-me-${retroId}`), participantRow(retroId, OTHER, `p-other-${retroId}`)]
  server.db.retros.push(retroRow(retroId, phase) as unknown as Row)
  server.db.retro_participants.push(...(participants as unknown as Row[]))
  server.db.retro_cards.push(...cards.map((c) => ({ ...c }) as Row))
  useRetroStore.setState({ retro: retroRow(retroId, phase), participants, cards: cards.map((c) => ({ ...c })), groups: [], votes: [], actionItems: [] })
}

const serverCard = (id: string) => server.db.retro_cards.find((r) => r.id === id) as CardRow | undefined
const serverDelete = (id: string) => { server.db.retro_cards = server.db.retro_cards.filter((r) => r.id !== id) }
const serverUpdate = (id: string, patch: Partial<CardRow>) => Object.assign(serverCard(id)!, patch)

async function flush() {
  await act(async () => {
    for (let i = 0; i < 50; i++) await Promise.resolve()
  })
}
async function tick(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  await flush()
}
/**
 * Advances to (and through) the next full reconciliation: one degraded
 * interval when the channel is disconnected, one healthy interval otherwise.
 */
const poll = () => tick(subscribeAs === 'SUBSCRIBED' ? POLL_INTERVALS.healthyFullMs : POLL_MS)

/** Answers the `which`-th held query on `table`, with its own rows unless overridden. */
async function release(table: string, which = 0, override?: Result) {
  const matching = server.pending.filter((p) => p.table === table)
  const item = matching[which]
  if (!item) throw new Error(`no held ${table} query #${which}`)
  server.pending.splice(server.pending.indexOf(item), 1)
  item.resolve(override)
  await flush()
}

function mountHook(retroId = RETRO_A) {
  return renderHook(({ id }) => useRetroRealtime(id, ME), { initialProps: { id: retroId } })
}

function Board({ retroId }: { retroId: string }) {
  useRetroRealtime(retroId, ME)
  useEffect(() => store().setUserId(ME), [retroId]) // as RetroInitializer does
  return <WritePhase />
}
async function mountBoard(retroId = RETRO_A) {
  const view = render(<Board retroId={retroId} />)
  await flush()
  return view
}

async function addCardViaUi(text: string) {
  fireEvent.click(screen.getAllByRole('button', { name: /Add Card/ })[0])
  const box = screen.getByPlaceholderText('Type your thought...')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await flush()
}
async function editCardViaUi(text: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Edit card' }))
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await flush()
}
async function deleteCardViaUi() {
  const button = screen.getByText('Delete').closest('button')!
  fireEvent.mouseDown(button)
  fireEvent.click(button.querySelector('[data-motion]')!)
  await flush()
}

// Page visibility and network state, as the adaptive schedule reads them.
let pageVisibility: DocumentVisibilityState = 'visible'
let networkOnline = true
function setVisibility(v: DocumentVisibilityState) {
  pageVisibility = v
  act(() => { document.dispatchEvent(new Event('visibilitychange')) })
}
function setOnline(v: boolean) {
  networkOnline = v
  act(() => { window.dispatchEvent(new Event(v ? 'online' : 'offline')) })
}

beforeEach(() => {
  vi.useFakeTimers()
  subscribeAs = 'SUBSCRIBED'
  pageVisibility = 'visible'
  networkOnline = true
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => pageVisibility })
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => networkOnline })
  server = new FakeSupabase()
  h.client = server
  h.createCard.mockReset()
  h.updateCardContent.mockReset()
  h.deleteCard.mockReset()
  h.toastError.mockReset()
  h.toastWarning.mockReset()
  vi.spyOn(globalThis.crypto, 'randomUUID').mockReturnValue(TEMP as `${string}-${string}-${string}-${string}-${string}`)
  Object.defineProperty(navigator, 'sendBeacon', { value: vi.fn(() => true), configurable: true })
  store().reset()
})

afterEach(() => {
  // A write left unanswered would hold its card's lane for the next tests.
  expect(cardWriteQueue.size(), 'card writes still queued').toBe(0)
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  store().reset()
})

// ---------------------------------------------------------------- broadcasts

describe('what the write phase broadcasts', () => {
  const sent = () => (store().realtimeChannel as unknown as FakeChannel).sent
  const openBox = async () => {
    seed(RETRO_A, [])
    seed(RETRO_A, [])
    await mountBoard()
    fireEvent.click(screen.getAllByRole('button', { name: /Add Card/ })[0])
    return screen.getByPlaceholderText('Type your thought...')
  }

  it('announces typing once, not per key, and never sends the text', async () => {
    h.createCard.mockResolvedValue({ card: card(TEMP, { content: 'secret thought' }) })
    const box = await openBox()
    for (const value of ['s', 'secret', 'secret thought']) fireEvent.change(box, { target: { value } })
    await flush()
    expect(sent().map((m) => [m.event, m.payload.draft])).toEqual([['typing', { column: expect.any(String), length: 1 }]])

    fireEvent.keyDown(box, { key: 'Enter' })
    await flush()
    // The card itself ends the indicator: no further typing signal.
    expect(sent().map((m) => m.event)).toEqual(['typing', 'card_sync'])
    expect(sent()[1].payload).toMatchObject({ action: 'insert', card: { id: TEMP, content: '' } })
    expect(JSON.stringify(sent())).not.toContain('secret')
  })

  it.each(['blur', 'Cancel'])('ends the indicator once on %s', async (how) => {
    const box = await openBox()
    fireEvent.change(box, { target: { value: 'never mind' } })
    if (how === 'blur') fireEvent.blur(box)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await flush()
    expect(sent().map((m) => m.payload.draft)).toEqual([{ column: expect.any(String), length: 10 }, null])
  })

  it('sends nothing for a text box that was only opened', async () => {
    fireEvent.blur(await openBox())
    await flush()
    expect(sent()).toEqual([])
  })
})

// ---------------------------------------------------------------- RN-006

describe('S1 missed DELETE followed by a successful poll', () => {
  it('S1 removes a card whose DELETE event was missed once the poll no longer returns it', async () => {
    seed(RETRO_A, [card('c1'), card('c2', { author_id: OTHER })])
    mountHook()
    serverDelete('c2') // deleted on the server; the DELETE event never arrives

    await poll()

    expect(ids()).toEqual(['c1'])
  })
})

describe('S2 deleting the last card on the board', () => {
  it('S2a the author deleting their last card empties their board and tells the others', async () => {
    seed(RETRO_A, [card('c1')])
    h.deleteCard.mockResolvedValue({ success: true })
    await mountBoard()

    await deleteCardViaUi()
    serverDelete('c1')

    expect(ids()).toEqual([])
    expect(channel().cardSyncSent()).toContainEqual({ action: 'delete', cardId: 'c1' })
    await poll()
    expect(ids()).toEqual([])
  })

  it('S2b another client that missed the delete converges on an empty board (empty snapshot is not "no data")', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    serverDelete('c1') // DELETE event and the delete broadcast both missed

    await poll()

    expect(ids()).toEqual([])
  })
})

// ---------------------------------------------------------------- RN-007

describe('S3 pending optimistic creation during polling', () => {
  it('S3a keeps the optimistic card through a poll that predates its insert, then shows exactly one card', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()

    await addCardViaUi('new idea')
    await poll() // server has no row yet

    expect(store().cards.map((c) => c.content)).toEqual(['new idea'])

    server.db.retro_cards.push(card(TEMP, { content: 'new idea' }) as Row)
    create.resolve({ card: card(TEMP, { content: 'new idea' }) })
    await flush()
    await poll()

    expect(ids()).toEqual([TEMP])
  })

  it('S3b shows one card when the poll sees the saved row before createCard has answered', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()

    await addCardViaUi('new idea')
    server.db.retro_cards.push(card(TEMP, { content: 'new idea' }) as Row) // committed, response still in flight
    await poll()

    expect(store().cards.filter((c) => c.content === 'new idea')).toHaveLength(1)
  })
})

describe('S4 failed creation and missed cleanup broadcasts', () => {
  it('S4a the author rolls back a failed creation and broadcasts its removal', async () => {
    seed(RETRO_A, [])
    h.createCard.mockResolvedValue({ error: 'Too many cards. Slow down.' })
    await mountBoard()

    await addCardViaUi('new idea')

    expect(ids()).toEqual([])
    expect(h.toastError).toHaveBeenCalledWith('Too many cards. Slow down.')
    expect(channel().cardSyncSent()).toContainEqual({ action: 'delete', cardId: TEMP })
  })

  it('S4b a receiver that missed the cleanup broadcast drops the ghost card on the next poll', async () => {
    disconnectedChannel() // 5 s cadence: asserts the placeholder survives the first 5 s poll
    seed(RETRO_A, [])
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(TEMP, { author_id: OTHER, content: '' }) })
    expect(ids()).toEqual([TEMP])
    // createCard failed for the author; their { action: 'delete' } broadcast is lost.

    await poll()
    expect(ids()).toContain(TEMP) // still within BROADCAST_GRACE_MS
    await tick(BROADCAST_GRACE_MS - POLL_MS)

    expect(ids()).toEqual([])
  })

  it('S4c a receiver that missed the replace broadcast ends with the saved card only', async () => {
    disconnectedChannel() // 5 s cadence: asserts the placeholder survives the first 5 s poll
    seed(RETRO_A, [])
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(TEMP, { author_id: OTHER, content: '' }) })
    const saved = card(REAL, { author_id: OTHER, content: 'saved text' })
    server.db.retro_cards.push(saved as Row)
    channel().db('retro_cards', 'INSERT', saved)
    // { action: 'replace', oldId: TEMP } is lost.

    await poll()
    expect(ids()).toContain(TEMP) // still within BROADCAST_GRACE_MS
    await tick(BROADCAST_GRACE_MS - POLL_MS)

    expect(ids()).toEqual([REAL])
  })
})

describe('S5 server INSERT before and after createCard resolves', () => {
  it('S5a author: the INSERT event arriving before createCard answers does not show the card twice', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()

    await addCardViaUi('new idea')
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'new idea' }))

    expect.soft(store().cards.filter((c) => c.content === 'new idea')).toHaveLength(1)
    create.resolve({ card: card(TEMP, { content: 'new idea' }) })
    await flush()
    expect(ids()).toEqual([TEMP])
  })

  it('S5b author: the INSERT event arriving after createCard answers is a no-op', async () => {
    seed(RETRO_A, [])
    h.createCard.mockResolvedValue({ card: card(TEMP, { content: 'new idea' }) })
    await mountBoard()

    await addCardViaUi('new idea')
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'new idea' }))

    expect(ids()).toEqual([TEMP])
    expect(byId(TEMP)?.content).toBe('new idea')
  })

  it('S5c receiver: insert broadcast, then the INSERT event, shows one card before the replace arrives', async () => {
    seed(RETRO_A, [])
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })
    channel().db('retro_cards', 'INSERT', card(REAL, { author_id: OTHER, content: 'saved text' }))

    expect.soft(ids()).toHaveLength(1)
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: card(REAL, { author_id: OTHER, content: '' }) })
    expect(ids()).toEqual([REAL])
  })
})

describe('S6 duplicate and out-of-order broadcast and database events', () => {
  it('S6a duplicate INSERT events and insert broadcasts keep one card', async () => {
    seed(RETRO_A, [])
    mountHook()
    const row = card('c1', { author_id: OTHER })
    channel().db('retro_cards', 'INSERT', row)
    channel().db('retro_cards', 'INSERT', row)
    channel().broadcast('card_sync', { action: 'insert', card: { ...row, content: '' } })

    expect(ids()).toEqual(['c1'])
  })

  it('S6b duplicate DELETE events and delete broadcasts are harmless', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c1' })
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c1' })
    channel().broadcast('card_sync', { action: 'delete', cardId: 'c1' })

    expect(ids()).toEqual([])
  })

  it('S6c a replace broadcast arriving after the card was deleted does not bring it back', async () => {
    seed(RETRO_A, [])
    mountHook()
    const row = card(REAL, { author_id: OTHER })
    channel().db('retro_cards', 'INSERT', row)
    channel().db('retro_cards', 'DELETE', undefined, { id: REAL })
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: { ...row, content: '' } })

    expect.soft(ids()).toEqual([])
    await poll() // server has no such card
    expect(ids()).toEqual([])
  })

  it('S6d an UPDATE arriving after the DELETE does not bring the card back', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c1' })
    channel().broadcast('card_sync', { action: 'update', card: card('c1', { author_id: OTHER, content: '' }) })
    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, group_id: null }), { id: 'c1' })

    expect(ids()).toEqual([])
  })
})

// ---------------------------------------------------------------- RN-042

describe('S7 stale poll response after a successful deletion', () => {
  it('S7 a poll read before the delete does not resurrect the card', async () => {
    seed(RETRO_A, [card('c1')])
    h.deleteCard.mockResolvedValue({ success: true })
    await mountBoard()
    server.held.add('retro_cards')
    await poll() // cards query sent, reads [c1], answer delayed

    await deleteCardViaUi()
    serverDelete('c1')
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c1' })
    expect(ids()).toEqual([])

    await release('retro_cards') // stale [c1]
    expect.soft(ids()).toEqual([])

    server.held.clear()
    await poll()
    expect(ids()).toEqual([])
  })
})

describe('S8 stale poll response during an optimistic edit', () => {
  it('S8a a poll read before the edit does not revert text while the save is pending', async () => {
    seed(RETRO_A, [card('c1', { content: 'old text' })])
    const save = deferred<{ success?: boolean; error?: string }>()
    h.updateCardContent.mockReturnValue(save.promise)
    await mountBoard()
    server.held.add('retro_cards')
    await poll() // reads 'old text'

    await editCardViaUi('new text')
    expect(byId('c1')?.content).toBe('new text')

    await release('retro_cards')
    expect.soft(byId('c1')?.content).toBe('new text')

    serverUpdate('c1', { content: 'new text' })
    save.resolve({ success: true })
    await flush()
    expect(byId('c1')?.content).toBe('new text')
  })

  it('S8b a poll read before the edit does not revert text after the save and its UPDATE event', async () => {
    seed(RETRO_A, [card('c1', { content: 'old text' })])
    h.updateCardContent.mockResolvedValue({ success: true })
    await mountBoard()
    server.held.add('retro_cards')
    await poll() // reads 'old text'

    await editCardViaUi('new text')
    serverUpdate('c1', { content: 'new text' })
    channel().db('retro_cards', 'UPDATE', card('c1', { content: 'new text' }), { id: 'c1' })

    await release('retro_cards')
    expect(byId('c1')?.content).toBe('new text')
    expect(screen.queryByText('old text')).toBeNull()
  })
})

describe('S9 overlapping polls resolving in reverse order', () => {
  it('S9 a second poll starts while the first is in flight; the older answer must not win', async () => {
    disconnectedChannel() // 5 s cadence: counts held card queries of two consecutive polls
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll() // poll 1 reads group_id null

    server.db.retro_groups.push({ id: 'g1', retro_id: RETRO_A, name: 'Group', created_at: AT })
    serverUpdate('c1', { group_id: 'g1' })
    await tick(POLL_STALL_MS) // poll 1 stalls; poll 2 starts and reads group_id g1

    expect(server.pending.filter((p) => p.table === 'retro_cards')).toHaveLength(2)

    await release('retro_cards', 1) // newer answer first
    expect(byId('c1')?.group_id).toBe('g1')
    await release('retro_cards', 0) // older answer last
    expect(byId('c1')?.group_id).toBe('g1')
  })
})

describe('S10 reconnect after missed card mutations', () => {
  it('S10a converges after the next poll: added, edited and deleted cards', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER, content: 'one' }), card('c2', { author_id: OTHER })], 'group')
    mountHook()
    channel().status!('CHANNEL_ERROR')
    serverUpdate('c1', { content: 'one, edited' })
    serverDelete('c2')
    server.db.retro_cards.push(card('c3', { author_id: OTHER }) as Row)
    await act(async () => channel().status!('SUBSCRIBED'))

    await poll()

    expect(ids()).toEqual(['c1', 'c3'])
    expect(byId('c1')?.content).toBe('one, edited')
  })

  it('S10b requests a card snapshot when the channel comes back, without waiting for the poll', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    channel().status!('CHANNEL_ERROR')
    server.requests = []

    await act(async () => channel().status!('SUBSCRIBED'))
    await flush()

    expect(server.requests).toContain('retro_cards')
  })
})

// ---------------------------------------------------------------- RN-043

describe('S11 metadata-only broadcasts arriving after full rows', () => {
  it("S11a an update broadcast without content does not blank the text (author's second tab)", async () => {
    seed(RETRO_A, [card('c1', { content: 'original' })])
    await mountBoard()
    channel().db('retro_cards', 'UPDATE', card('c1', { content: 'edited' }), { id: 'c1' })
    expect(screen.getByText('edited')).toBeInTheDocument()

    channel().broadcast('card_sync', { action: 'update', card: card('c1', { content: '' }) })

    expect.soft(byId('c1')?.content).toBe('edited')
    expect(screen.queryByText('edited')).toBeInTheDocument()
  })

  it('S11b a replace broadcast that lands before the INSERT event does not leave the card blank', async () => {
    seed(RETRO_A, [], 'group')
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(TEMP, { author_id: OTHER, content: '' }) })
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: card(REAL, { author_id: OTHER, content: '' }) })
    channel().db('retro_cards', 'INSERT', card(REAL, { author_id: OTHER, content: 'saved text' }))

    expect(byId(REAL)?.content).toBe('saved text')
  })

  it('S11c a replace broadcast after the INSERT event keeps the full row', async () => {
    seed(RETRO_A, [], 'group')
    mountHook()
    channel().db('retro_cards', 'INSERT', card(REAL, { author_id: OTHER, content: 'saved text' }))
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: card(REAL, { author_id: OTHER, content: '' }) })

    expect(byId(REAL)?.content).toBe('saved text')
  })

  it('S11d the write phase never puts card content on a broadcast', async () => {
    seed(RETRO_A, [card('c1', { content: 'old text' })])
    h.createCard.mockResolvedValue({ card: card(REAL, { content: 'new idea' }) })
    h.updateCardContent.mockResolvedValue({ success: true })
    await mountBoard()

    await editCardViaUi('new text')
    await addCardViaUi('new idea')

    const sent = channel().cardSyncSent()
    expect(sent.length).toBeGreaterThan(0)
    expect(JSON.stringify(sent)).not.toMatch(/new idea|new text|old text/)
  })
})

// ---------------------------------------------------------------- failures

describe('S12 failed, partial or truncated server responses', () => {
  it('S12a a failed cards query leaves the board untouched', async () => {
    seed(RETRO_A, [card('c1'), card('c2', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll()

    await release('retro_cards', 0, { data: null, error: { message: 'upstream timeout' } })

    expect(ids()).toEqual(['c1', 'c2'])
  })

  it('S12b a failed retro query does not stop the cards from syncing', async () => {
    disconnectedChannel() // 5 s cadence: holds a poll longer than a 5 s interval
    seed(RETRO_A, [card('c1')])
    mountHook()
    server.db.retro_cards.push(card('c2', { author_id: OTHER }) as Row)
    server.held.add('retros')
    await poll()

    await release('retros', 0, { data: null, error: { message: 'upstream timeout' } })

    expect(ids()).toEqual(['c1', 'c2'])
    expect(store().retro?.id).toBe(RETRO_A)
  })

  it('S12c a snapshot cut at the row cap does not read as deletions', async () => {
    const many = Array.from({ length: 1001 }, (_, i) => card(`c${String(i).padStart(4, '0')}`, { author_id: OTHER }))
    seed(RETRO_A, many)
    server.rowCap = 1000
    mountHook()

    await poll()

    expect(store().cards).toHaveLength(1001)
  })

  // CR-08: a thrown createCard is no evidence the insert failed, so the card is
  // no longer rolled back on the spot; the snapshot after the grace decides.
  it('S12d createCard throwing (network failure) never claims a failure; the snapshot removes an unsaved card', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()
    await addCardViaUi('new idea')

    create.reject(new Error('Failed to fetch'))
    await flush()

    expect.soft(h.toastError).not.toHaveBeenCalled()
    expect.soft(h.toastWarning).toHaveBeenCalledTimes(1)
    expect.soft(channel().cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(h.createCard).toHaveBeenCalledTimes(1)
    await tick(BROADCAST_GRACE_MS + POLL_MS)
    expect(ids()).toEqual([])
  })

  it('S12e updateCardContent throwing reverts the optimistic edit', async () => {
    seed(RETRO_A, [card('c1', { content: 'old text' })])
    const save = deferred<{ success?: boolean; error?: string }>()
    h.updateCardContent.mockReturnValue(save.promise)
    await mountBoard()
    await editCardViaUi('new text')

    save.reject(new Error('Failed to fetch'))
    await flush()

    expect.soft(h.toastError).toHaveBeenCalled()
    expect(byId('c1')?.content).toBe('old text')
  })

  it('S12f deleteCard throwing keeps the card and tells the user', async () => {
    seed(RETRO_A, [card('c1')])
    const del = deferred<{ success?: boolean; error?: string }>()
    h.deleteCard.mockReturnValue(del.promise)
    await mountBoard()
    await deleteCardViaUi()

    del.reject(new Error('Failed to fetch'))
    await flush()

    expect.soft(ids()).toEqual(['c1'])
    expect(h.toastError).toHaveBeenCalled()
  })
})

describe('S13 late asynchronous responses after unmount or switching retros', () => {
  it('S13a a poll answered after unmount does not write to the store', async () => {
    seed(RETRO_A, [card('c1')])
    const hook = mountHook()
    server.held.add('retro_cards')
    await poll()

    hook.unmount() // resets the store
    expect(store().cards).toEqual([])
    await release('retro_cards')

    expect(store().cards).toEqual([])
  })

  it('S13b a poll for the previous retro answered after switching does not leak into the new one', async () => {
    seed(RETRO_A, [card('a1')])
    seed(RETRO_B, [card('b1', { retro_id: RETRO_B })])
    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [card('a1')] })
    const hook = mountHook(RETRO_A)
    server.held.add('retros')
    await poll() // retro A query held

    hook.rerender({ id: RETRO_B })
    // RetroInitializer puts retro B's SSR snapshot in the store.
    useRetroStore.setState({ retro: retroRow(RETRO_B), cards: [card('b1', { retro_id: RETRO_B })] })
    await release('retros') // retro A answers late; its poll then continues

    expect.soft(store().retro?.id).toBe(RETRO_B)
    expect(store().cards.map((c) => c.retro_id)).not.toContain(RETRO_A)
  })

  it('S13c createCard answered after switching retros does not add the card to the new retro', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    const view = await mountBoard(RETRO_A)
    await addCardViaUi('new idea')

    view.unmount()
    seed(RETRO_B, [])
    await mountBoard(RETRO_B)
    create.resolve({ card: card(REAL, { content: 'new idea' }) })
    await flush()

    expect(store().cards.map((c) => c.retro_id)).not.toContain(RETRO_A)
  })

  it('S13d a group lookup answered after unmount does not write to the store', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    server.db.retro_groups.push({ id: 'g-new', retro_id: RETRO_A, name: 'Group', created_at: AT })
    const hook = mountHook()
    server.held.add('retro_groups')
    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, group_id: 'g-new' }), { id: 'c1' })

    hook.unmount()
    await release('retro_groups')

    expect(store().groups).toEqual([])
  })
})

// ================================================================ phase 2

const contents = () => store().cards.map((c) => c.content)
const cardSyncSent = () => channel().cardSyncSent()
const cardRequests = () => server.requests.filter((t) => t === 'retro_cards').length

describe('A → B → A lifecycle races', () => {
  it('answers started during the first visit to A are ignored during the second', async () => {
    disconnectedChannel() // 5 s cadence: assumes no reconciliation at the second mount
    seed(RETRO_A, [card('a1'), card('a2', { author_id: OTHER })])
    seed(RETRO_B, [card('b1', { retro_id: RETRO_B })])
    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [card('a1'), card('a2', { author_id: OTHER })] })
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)

    const firstVisit = await mountBoard(RETRO_A)
    await addCardViaUi('first visit') // createCard pending
    server.held.add('retro_cards')
    await poll() // reads a1 and a2, answer delayed
    server.db.retro_groups.push({ id: 'g-late', retro_id: RETRO_A, name: 'Group', created_at: AT })
    server.held.add('retro_groups')
    channel().db('retro_cards', 'UPDATE', card('a2', { author_id: OTHER, group_id: 'g-late' }), { id: 'a2' })
    firstVisit.unmount()

    useRetroStore.setState({ retro: retroRow(RETRO_B), cards: [card('b1', { retro_id: RETRO_B })] })
    ;(await mountBoard(RETRO_B)).unmount()

    serverDelete('a2')
    server.held.clear()
    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [card('a1')] })
    await mountBoard(RETRO_A)

    await release('retro_cards') // first visit's poll: a1, a2
    await release('retro_groups') // first visit's group lookup
    create.resolve({ error: 'Too many cards. Slow down.' }) // first visit's creation
    await flush()

    expect(ids()).toEqual(['a1'])
    expect(store().groups).toEqual([])
    expect(store().retro?.id).toBe(RETRO_A)
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).toEqual([])
  })

  it('the second visit to A still syncs normally', async () => {
    seed(RETRO_A, [card('a1'), card('a2', { author_id: OTHER })])
    const firstVisit = await mountBoard(RETRO_A)
    firstVisit.unmount()
    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [card('a1'), card('a2', { author_id: OTHER })] })
    await mountBoard(RETRO_A)
    serverDelete('a2')

    await poll()

    expect(ids()).toEqual(['a1'])
  })
})

describe('multiple rapid edits through the write phase', () => {
  async function twoEdits() {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const first = deferred<{ success?: boolean; error?: string }>()
    const second = deferred<{ success?: boolean; error?: string }>()
    h.updateCardContent.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    await mountBoard()
    await editCardViaUi('v1')
    await editCardViaUi('v2')
    return { first, second }
  }

  it('the first edit failing does not undo the second, nor does its echo or a stale poll', async () => {
    const { first, second } = await twoEdits()
    server.held.add('retro_cards')
    await poll() // reads v0

    first.resolve({ error: 'Card not found' })
    await flush()
    channel().db('retro_cards', 'UPDATE', card('c1', { content: 'v1' }), { id: 'c1' })
    await release('retro_cards')
    expect(byId('c1')?.content).toBe('v2')

    serverUpdate('c1', { content: 'v2' })
    second.resolve({ success: true })
    await flush()
    expect(byId('c1')?.content).toBe('v2')
    expect(store().cardSync.pending).toEqual({})
  })

  it('the second edit failing rolls back to the first, which was saved', async () => {
    const { first, second } = await twoEdits()
    first.resolve({ success: true })
    await flush()
    second.resolve({ error: 'Card too long (max 1000 chars)' })
    await flush()

    expect(byId('c1')?.content).toBe('v1')
    expect(h.toastError).toHaveBeenCalledWith('Card too long (max 1000 chars)')
  })

  it('the second edit is sent only after the first is answered, and its failure rolls back to the first', async () => {
    const { first, second } = await twoEdits()
    expect(h.updateCardContent).toHaveBeenCalledTimes(1)

    first.resolve({ success: true })
    await flush()
    expect(h.updateCardContent).toHaveBeenCalledTimes(2)
    second.reject(new Error('Failed to fetch'))
    await flush()
    expect(byId('c1')?.content).toBe('v1')
  })

  it('edits send no card_sync broadcast', async () => {
    const { first, second } = await twoEdits()
    first.resolve({ success: true })
    second.resolve({ success: true })
    await flush()
    expect(cardSyncSent()).toEqual([])
  })
})

describe('delayed responses beyond 10 seconds', () => {
  it('a creation answered after 12 s keeps its card through the polls in between', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()
    await addCardViaUi('slow')

    await tick(12_000) // two polls, neither has the row
    expect(contents()).toEqual(['slow'])

    server.db.retro_cards.push(card(TEMP, { content: 'slow' }) as Row)
    create.resolve({ card: card(TEMP, { content: 'slow' }) })
    await flush()
    await poll()
    expect(ids()).toEqual([TEMP])
    expect(h.toastError).not.toHaveBeenCalled()
  })

  it('a poll answered after 12 s starts no overlapping poll and undoes no later event', async () => {
    disconnectedChannel() // 5 s cadence: counts card requests of one 5 s poll
    seed(RETRO_A, [card('c1', { author_id: OTHER, content: 'old' })], 'group')
    mountHook()
    server.held.add('retro_cards')
    await poll() // reads 'old'
    serverUpdate('c1', { content: 'new' })
    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, content: 'new' }), { id: 'c1' })

    await tick(12_000)
    expect(cardRequests()).toBe(1)

    await release('retro_cards')
    expect(byId('c1')?.content).toBe('new')
  })

  it('a poll that never answers is abandoned, and syncing carries on', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll() // hangs
    server.held.clear()
    serverDelete('c1') // DELETE event missed

    await tick(POLL_STALL_MS)
    expect(ids()).toEqual([])

    await release('retro_cards') // the hung answer, [c1], finally arrives
    expect(ids()).toEqual([])

    server.db.retro_cards.push(card('c2', { author_id: OTHER }) as Row)
    await poll()
    expect(ids()).toEqual(['c2'])
  })

  it('a deletion confirmed after 12 s is not undone by a poll read before it', async () => {
    seed(RETRO_A, [card('c1')])
    const del = deferred<{ success?: boolean; error?: string }>()
    h.deleteCard.mockReturnValue(del.promise)
    await mountBoard()
    await deleteCardViaUi()
    server.held.add('retro_cards')
    await poll() // reads [c1]: the delete has not committed yet
    serverDelete('c1')
    await tick(12_000 - POLL_MS) // deleteCard answers 12 s after the click
    server.held.clear()

    del.resolve({ success: true })
    await flush()
    expect(ids()).toEqual([])
    await release('retro_cards') // stale [c1]
    expect(ids()).toEqual([])
    await tick(POLL_STALL_MS)
    expect(ids()).toEqual([])
  })
})

describe('broadcast placeholders and late events after deletion', () => {
  it('a placeholder is hydrated by the next snapshot that has the row', async () => {
    seed(RETRO_A, [], 'group')
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })
    server.db.retro_cards.push(card(REAL, { author_id: OTHER, content: 'saved text' }) as Row)

    await poll()

    expect(byId(REAL)?.content).toBe('saved text')
    expect(store().cardSync.placeholders).toEqual({})
  })

  it('late events and broadcasts do not resurrect a card whose deletion a snapshot confirmed', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    serverDelete('c1')
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c1' })
    await poll()
    expect(store().cardSync.deleted.c1?.confirmed).toBe(true)

    channel().db('retro_cards', 'INSERT', card('c1', { author_id: OTHER }))
    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, group_id: 'g1' }), { id: 'c1' })
    channel().broadcast('card_sync', { action: 'insert', card: card('c1', { author_id: OTHER, content: '' }) })
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: card('c1', { author_id: OTHER, content: '' }) })
    expect(ids()).toEqual([])

    await poll()
    expect(ids()).toEqual([])
  })

  it('a broadcast delete is not proof: a later snapshot that still has the card restores it', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    channel().broadcast('card_sync', { action: 'delete', cardId: 'c1' })
    expect(ids()).toEqual([])

    await poll()

    expect(ids()).toEqual(['c1'])
  })

  it('a broadcast insert is not proof either: without a row it goes once the grace is over', async () => {
    seed(RETRO_A, [])
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })

    await tick(BROADCAST_GRACE_MS - POLL_MS)
    expect(ids()).toEqual([REAL])
    await poll()
    expect(ids()).toEqual([])
  })

  it('placeholders are dropped with the retro they belong to', async () => {
    seed(RETRO_A, [])
    const hook = mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })
    hook.unmount()
    expect(store().cards).toEqual([])
    expect(store().cardSync.placeholders).toEqual({})
    expect(store().cardSync.retroId).toBeNull()
  })
})

describe('incomplete snapshots and large boards', () => {
  const board = (n: number) => Array.from({ length: n }, (_, i) => card(`c${String(i).padStart(4, '0')}`, { author_id: OTHER }))

  it('a board larger than the server row cap converges, deletions included', async () => {
    disconnectedChannel() // 5 s cadence: counts the card requests of one poll
    seed(RETRO_A, board(250))
    server.rowCap = 100 // not the default 1000
    mountHook()
    for (let i = 0; i < 30; i++) serverDelete(`c${String(i * 8).padStart(4, '0')}`)
    for (let i = 0; i < 5; i++) server.db.retro_cards.push(card(`n${i}`, { author_id: OTHER }) as Row)
    server.requests = []

    await poll()

    expect(store().cards).toHaveLength(225)
    expect(ids()).toEqual(server.db.retro_cards.map((r) => r.id as string).sort())
    expect(cardRequests()).toBe(4) // three pages and the final total count
  })

  it('without a row count it reads on until an empty page', async () => {
    disconnectedChannel() // 5 s cadence: counts the card requests of one poll
    seed(RETRO_A, board(3))
    server.rowCap = 2
    server.countless = true
    mountHook()
    serverDelete('c0001')
    server.requests = []

    await poll()

    expect(ids()).toEqual(['c0000', 'c0002'])
    expect(cardRequests()).toBe(2)
  })

  it('a failed page applies the rows it did read and removes nothing', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(250), 'group')
    server.rowCap = 100
    mountHook()
    serverUpdate('c0000', { content: 'edited on page one' })
    serverDelete('c0249') // on page three, never read
    server.failing.set('retro_cards', new Set([2]))

    await poll()

    expect(store().cards).toHaveLength(250)
    expect(byId('c0000')?.content).toBe('edited on page one')
  })

  it('a page with fewer rows than its count, and nothing after, is not complete', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER }), card('c2', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll()

    await release('retro_cards', 0, { data: [], error: null, count: 2 })

    expect(ids()).toEqual(['c1', 'c2'])
  })

  it('a request that throws does not stop syncing', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    server.throwNext.add('retro_participants')
    await poll()
    serverDelete('c1')

    await poll()

    expect(ids()).toEqual([])
  })
})

describe('network failure after a successful database commit', () => {
  const failAfterCommit = () =>
    async () => {
      server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
      throw new Error('Failed to fetch')
    }

  // CR-08: no retry; the read-only lookup recovers the committed card.
  it('createCard: a lost response after the commit is recovered by the lookup, with one INSERT', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementationOnce(failAfterCommit())
    await mountBoard()

    await addCardViaUi('idea')

    expect(ids()).toEqual([TEMP])
    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(h.createCard).toHaveBeenNthCalledWith(1, RETRO_A, 'idea', 'Start', TEMP)
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
  })

  it('createCard: when the retry fails too, a lookup by id confirms the saved card', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementationOnce(failAfterCommit()).mockRejectedValueOnce(new Error('Failed to fetch'))
    await mountBoard()

    await addCardViaUi('idea')
    expect(contents()).toEqual(['idea'])
    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.toastWarning).not.toHaveBeenCalled()

    await poll()
    expect(contents()).toEqual(['idea'])
  })

  it('createCard: the committed row arriving by realtime restores it at once', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementationOnce(failAfterCommit()).mockRejectedValueOnce(new Error('Failed to fetch'))
    await mountBoard()
    await addCardViaUi('idea')

    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))

    expect(contents()).toEqual(['idea'])
  })

  it('updateCardContent: rolled back at once, then the next snapshot shows the saved text', async () => {
    seed(RETRO_A, [card('c1', { content: 'old text' })])
    h.updateCardContent.mockImplementationOnce(async () => {
      serverUpdate('c1', { content: 'new text' })
      throw new Error('Failed to fetch')
    })
    await mountBoard()

    await editCardViaUi('new text')
    expect(byId('c1')?.content).toBe('old text')

    await poll()
    expect(byId('c1')?.content).toBe('new text')
  })

  it('deleteCard: the card stays until the next snapshot shows it gone', async () => {
    seed(RETRO_A, [card('c1')])
    h.deleteCard.mockImplementationOnce(async () => {
      serverDelete('c1')
      throw new Error('Failed to fetch')
    })
    await mountBoard()

    await deleteCardViaUi()
    expect(ids()).toEqual(['c1'])
    expect(h.toastError).toHaveBeenCalled()

    await poll()
    expect(ids()).toEqual([])
  })
})

describe('deleteCard matching no row', () => {
  it('keeps the card, says so and tells nobody to drop it', async () => {
    seed(RETRO_A, [card('c1')])
    h.deleteCard.mockResolvedValue({ error: 'Card not found' })
    await mountBoard()

    await deleteCardViaUi()

    expect(ids()).toEqual(['c1'])
    expect(h.toastError).toHaveBeenCalledWith('Failed to delete card: Card not found')
    expect(cardSyncSent()).toEqual([])
  })
})

describe('reconnect', () => {
  it('a reconnect during a poll queues exactly one follow-up sync', async () => {
    disconnectedChannel() // 5 s cadence: counts card requests from the first 5 s poll
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll()
    for (let i = 0; i < 2; i++) {
      channel().status!('CHANNEL_ERROR')
      await act(async () => channel().status!('SUBSCRIBED'))
    }
    expect(cardRequests()).toBe(1)

    server.held.clear()
    serverDelete('c1')
    await release('retro_cards') // the first poll answers; the follow-up runs once

    expect(cardRequests()).toBe(2)
    expect(ids()).toEqual([])
  })
})

// ================================================================ review fixes (CR-01 – CR-03)

type ActionResult = { success?: boolean; error?: string }

/** updateCardContent that saves to the fake database only when its answer is a success. */
function persistingEdits() {
  const sent: { cardId: string; content: string; answer: ReturnType<typeof deferred<ActionResult>> }[] = []
  h.updateCardContent.mockImplementation((cardId: string, content: string) => {
    const answer = deferred<ActionResult>()
    sent.push({ cardId, content, answer })
    return answer.promise.then((r) => {
      if (r.success) serverUpdate(cardId, { content })
      return r
    })
  })
  return sent
}
/** deleteCard that deletes from the fake database only when its answer is a success. */
function persistingDeletes() {
  const sent: { cardId: string; answer: ReturnType<typeof deferred<ActionResult>> }[] = []
  h.deleteCard.mockImplementation((cardId: string) => {
    const answer = deferred<ActionResult>()
    sent.push({ cardId, answer })
    return answer.promise.then((r) => {
      if (r.success) serverDelete(cardId)
      return r
    })
  })
  return sent
}
async function editCardAt(index: number, text: string) {
  fireEvent.click(screen.getAllByRole('button', { name: 'Edit card' })[index])
  const box = screen.getByRole('textbox')
  fireEvent.change(box, { target: { value: text } })
  fireEvent.keyDown(box, { key: 'Enter' })
  await flush()
}
const persisted = (id: string) => serverCard(id)?.content

describe('CR-01 writes to one card are serialized', () => {
  it('rapid edits: the first is sent, the waiting ones collapse into the last, and the last is saved', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    await mountBoard()

    await editCardViaUi('v1')
    await editCardViaUi('v2')
    await editCardViaUi('v3')
    expect(sent.map((s) => s.content)).toEqual(['v1'])
    expect(byId('c1')?.content).toBe('v3')

    await tick(12_000) // the first answer is slow
    sent[0].answer.resolve({ success: true })
    await flush()
    expect(sent.map((s) => s.content)).toEqual(['v1', 'v3'])

    sent[1].answer.resolve({ success: true })
    await flush()
    expect(persisted('c1')).toBe('v3')
    expect(byId('c1')?.content).toBe('v3')
    expect(store().cardSync.pending).toEqual({})
    expect(h.toastError).not.toHaveBeenCalled()
  })

  it('an earlier edit that is rejected neither blocks nor outlives the later one', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    await mountBoard()
    await editCardViaUi('v1')
    await editCardViaUi('v2')

    sent[0].answer.resolve({ error: 'Card not found' })
    await flush()
    expect(byId('c1')?.content).toBe('v2') // no stale rollback
    expect(h.toastError).not.toHaveBeenCalled()

    sent[1].answer.resolve({ success: true })
    await flush()
    expect(persisted('c1')).toBe('v2')
    expect(byId('c1')?.content).toBe('v2')
  })

  it('an earlier edit that throws after committing is still followed, and overwritten, by the later one', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    await mountBoard()
    await editCardViaUi('v1')
    await editCardViaUi('v2')

    serverUpdate('c1', { content: 'v1' }) // committed, but the answer is lost
    sent[0].answer.reject(new Error('Failed to fetch'))
    await flush()
    expect(sent.map((s) => s.content)).toEqual(['v1', 'v2'])

    sent[1].answer.resolve({ success: true })
    await flush()
    expect(persisted('c1')).toBe('v2')
    expect(byId('c1')?.content).toBe('v2')
  })

  it('when the latest edit fails, screen and database both keep the last saved text', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    await mountBoard()
    await editCardViaUi('v1')
    await editCardViaUi('v2')

    sent[0].answer.resolve({ success: true })
    await flush()
    sent[1].answer.resolve({ error: 'Card too long (max 1000 chars)' })
    await flush()

    expect(persisted('c1')).toBe('v1')
    expect(byId('c1')?.content).toBe('v1')
    expect(h.toastError).toHaveBeenCalledTimes(1)
  })

  it('edits to different cards do not wait for each other', async () => {
    seed(RETRO_A, [card('c1', { content: 'one' }), card('c2', { content: 'two' })])
    const sent = persistingEdits()
    await mountBoard()

    await editCardAt(0, 'one, edited')
    await editCardAt(1, 'two, edited')
    expect(sent.map((s) => s.cardId)).toEqual(['c1', 'c2'])

    sent[1].answer.resolve({ success: true })
    await flush()
    expect(persisted('c2')).toBe('two, edited')
    expect(persisted('c1')).toBe('one')

    sent[0].answer.resolve({ success: true })
    await flush()
    expect(persisted('c1')).toBe('one, edited')
  })

  it('a write that never answers frees its card after the timeout', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    await mountBoard()
    await editCardViaUi('v1') // never answered
    await editCardViaUi('v2')
    expect(sent).toHaveLength(1)

    await tick(CARD_WRITE_TIMEOUT_MS)
    expect(sent.map((s) => s.content)).toEqual(['v1', 'v2'])
    sent[1].answer.resolve({ success: true })
    await flush()

    expect(persisted('c1')).toBe('v2')
    expect(byId('c1')?.content).toBe('v2')
    expect(h.toastError).not.toHaveBeenCalled()
  })

  it('a delete waits for the pending edit, then removes the card for good', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const edits = persistingEdits()
    const deletes = persistingDeletes()
    await mountBoard()
    await editCardViaUi('v1')

    await deleteCardViaUi()
    expect(deletes).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Edit card' })).toBeNull() // no edit while deleting

    edits[0].answer.resolve({ success: true })
    await flush()
    expect(deletes).toHaveLength(1)
    deletes[0].answer.resolve({ success: true })
    await flush()

    expect(serverCard('c1')).toBeUndefined()
    expect(ids()).toEqual([])
    await poll()
    expect(ids()).toEqual([])
  })

  it('a failed edit before a delete rolls back without bringing the card back', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const edits = persistingEdits()
    const deletes = persistingDeletes()
    await mountBoard()
    await editCardViaUi('v1')
    await deleteCardViaUi()

    edits[0].answer.resolve({ error: 'Card not found' })
    await flush()
    expect(byId('c1')?.content).toBe('v0')
    deletes[0].answer.resolve({ success: true })
    await flush()

    expect(ids()).toEqual([])
    expect(serverCard('c1')).toBeUndefined()
  })

  it('a delete that fails after an edit keeps the edited, saved text', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const edits = persistingEdits()
    const deletes = persistingDeletes()
    await mountBoard()
    await editCardViaUi('v1')
    await deleteCardViaUi()

    edits[0].answer.resolve({ success: true })
    await flush()
    deletes[0].answer.resolve({ error: 'Card not found' })
    await flush()

    expect(byId('c1')?.content).toBe('v1')
    expect(persisted('c1')).toBe('v1')
    expect(h.toastError).toHaveBeenCalledWith('Failed to delete card: Card not found')
    expect(screen.getByRole('button', { name: 'Edit card' })).toBeInTheDocument()
  })

  it('an edit made after a remount still waits for the one sent before it', async () => {
    seed(RETRO_A, [card('c1', { content: 'v0' })])
    const sent = persistingEdits()
    const first = await mountBoard()
    await editCardViaUi('v1')
    first.unmount()

    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [card('c1', { content: 'v0' })] })
    await mountBoard()
    await editCardViaUi('v2')
    expect(sent.map((s) => s.content)).toEqual(['v1'])

    sent[0].answer.resolve({ success: true })
    await flush()
    sent[1].answer.resolve({ success: true })
    await flush()
    expect(persisted('c1')).toBe('v2')
    expect(byId('c1')?.content).toBe('v2')
  })
})

describe('CR-02 creations whose outcome is unknown', () => {
  const throwTwice = () => h.createCard.mockRejectedValue(new Error('Failed to fetch'))

  // CR-08: the commit happens in the only attempt (there is no retry).
  it('the attempt throws, the insert committed: the lookup confirms it, without a failure message', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementationOnce(async () => {
      server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
      throw new Error('Failed to fetch')
    })
    await mountBoard()

    await addCardViaUi('idea')

    expect(contents()).toEqual(['idea'])
    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.toastWarning).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(screen.getByRole('button', { name: 'Edit card' })).toBeInTheDocument()
  })

  // CR-08: an empty lookup may only mean the insert has not committed yet.
  it('the attempt throws and the lookup finds nothing: unknown, not a failure', async () => {
    seed(RETRO_A, [])
    throwTwice()
    await mountBoard()

    await addCardViaUi('idea')

    expect(contents()).toEqual(['idea'])
    expect(store().cardSync.placeholders[TEMP]).toBeDefined()
    expect(h.toastWarning).toHaveBeenCalledTimes(1)
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('the lookup fails too: status unknown, the card stays unconfirmed and locked', async () => {
    seed(RETRO_A, [])
    throwTwice()
    await mountBoard()
    server.throwNext.add('retro_cards') // the lookup

    await addCardViaUi('idea')

    expect(contents()).toEqual(['idea'])
    expect(h.toastWarning).toHaveBeenCalledTimes(1)
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(screen.queryByRole('button', { name: 'Edit card' })).toBeNull()
    expect(screen.queryByText('Delete')).toBeNull()

    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' })) // it was saved after all
    expect(store().cardSync.placeholders).toEqual({})
    expect(screen.getByRole('button', { name: 'Edit card' })).toBeInTheDocument()
  })

  it('an unconfirmed card that never reaches the database goes after the grace period', async () => {
    disconnectedChannel() // 5 s cadence: asserts the card survives the first 5 s poll
    seed(RETRO_A, [])
    throwTwice()
    await mountBoard()
    server.throwNext.add('retro_cards')
    await addCardViaUi('idea')

    await poll()
    expect(contents()).toEqual(['idea'])
    await tick(BROADCAST_GRACE_MS)
    expect(ids()).toEqual([])
  })

  it('a row with the same id from another author is not taken as this card', async () => {
    seed(RETRO_A, [])
    server.db.retro_cards.push(card(TEMP, { content: 'not mine', author_id: OTHER }) as Row)
    throwTwice()
    await mountBoard()

    await addCardViaUi('idea')

    expect(contents()).not.toContain('idea')
    expect(h.toastError).toHaveBeenCalledWith('Could not save card')
  })

  // A board is read by its retro: a row elsewhere is not seen, so nothing says that this one failed.
  it('a row with the same id from another retro is not taken as this card', async () => {
    seed(RETRO_A, [])
    server.db.retro_cards.push(card(TEMP, { content: 'not mine', retro_id: RETRO_B }) as Row)
    throwTwice()
    await mountBoard()

    await addCardViaUi('idea')

    expect(store().cardSync.placeholders[TEMP]).toBeDefined()
    expect(screen.queryByText('Delete')).toBeNull()
    await tick(BROADCAST_GRACE_MS)
    expect(ids()).toEqual([])
  })

  // CR-08: the unlock now comes from the database row, not from a retry's answer.
  it('the card cannot be deleted until its save is confirmed', async () => {
    seed(RETRO_A, [])
    const first = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValueOnce(first.promise)
    await mountBoard()
    await addCardViaUi('idea')
    expect(screen.queryByText('Delete')).toBeNull()

    first.reject(new Error('Failed to fetch')) // no retry: a lookup, which finds nothing yet
    await flush()
    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Delete')).toBeNull()

    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    expect(screen.getByText('Delete')).toBeInTheDocument() // only now, once the row is seen
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('a returned error is final: no retry and no lookup', async () => {
    seed(RETRO_A, [])
    h.createCard.mockResolvedValue({ error: 'Too many cards. Slow down.' })
    await mountBoard()
    server.requests = []

    await addCardViaUi('idea')

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(cardRequests()).toBe(0)
  })

  it('no retry is sent once the retro is closed', async () => {
    seed(RETRO_A, [])
    const first = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValueOnce(first.promise)
    const view = await mountBoard()
    await addCardViaUi('idea')

    view.unmount()
    first.reject(new Error('Failed to fetch'))
    await flush()

    expect(h.createCard).toHaveBeenCalledTimes(1)
  })
})

describe('CR-03 snapshot completeness', () => {
  const board = (n: number) => Array.from({ length: n }, (_, i) => card(`c${String(i).padStart(4, '0')}`, { author_id: OTHER }))

  it('a row inserted behind the cursor between pages: no removals this time, converged next time', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(250))
    server.rowCap = 100
    mountHook()
    serverDelete('c0200') // DELETE event missed
    server.beforeRead = (table, n) => {
      if (table === 'retro_cards' && n === 2) server.db.retro_cards.push(card('a-new', { author_id: OTHER }) as Row)
    }

    await poll()
    expect(ids()).toContain('c0200')

    server.beforeRead = null
    await poll()
    expect(ids()).not.toContain('c0200')
    expect(ids()).toContain('a-new')
    expect(store().cards).toHaveLength(250)
  })

  it('a row deleted ahead of the cursor between pages: no removals this time, converged next time', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(250))
    server.rowCap = 100
    mountHook()
    serverDelete('c0010') // missed, in the first page's range
    server.beforeRead = (table, n) => {
      if (table === 'retro_cards' && n === 2) serverDelete('c0150')
    }

    await poll()
    expect(ids()).toContain('c0010')
    expect(ids()).toContain('c0150')

    server.beforeRead = null
    await poll()
    expect(store().cards).toHaveLength(248)
  })

  it('counts on the first page but not on a later one: incomplete', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(250))
    server.rowCap = 100
    mountHook()
    serverDelete('c0249')
    server.beforeRead = (table, n) => {
      if (table === 'retro_cards' && n === 2) server.countless = true
    }

    await poll()

    expect(store().cards).toHaveLength(250)
  })

  it('a count smaller than the rows it came with: incomplete', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER }), card('c2', { author_id: OTHER }), card('c3', { author_id: OTHER })])
    mountHook()
    server.held.add('retro_cards')
    await poll()

    await release('retro_cards', 0, { data: [card('c1', { author_id: OTHER })], error: null, count: 0 })

    expect(ids()).toEqual(['c1', 'c2', 'c3'])
  })

  it('a failed final count: incomplete', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(150))
    server.rowCap = 100
    mountHook()
    serverDelete('c0000')
    server.failing.set('retro_cards', new Set([3]))

    await poll()
    expect(store().cards).toHaveLength(150)
    await poll()
    expect(store().cards).toHaveLength(149)
  })

  it('a large board whose every answer takes 4 s is read to the end, not abandoned', async () => {
    seed(RETRO_A, board(250))
    server.rowCap = 50
    server.delayMs = 4_000
    mountHook()
    serverDelete('c0123')

    // 11 answers of 4 s each: retro, participants, groups, 5 card pages,
    // the final count, votes, action items.
    await tick(POLL_MS + 11 * 4_000)

    expect(ids()).not.toContain('c0123')
    expect(store().cards).toHaveLength(249)
    expect(server.requests.filter((t) => t === 'retros')).toHaveLength(1) // nothing restarted it
  })

  it('a page that never answers is abandoned 15 s after the last answer; the next poll completes', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests from the first poll
    seed(RETRO_A, board(250))
    server.rowCap = 100
    mountHook()
    serverDelete('c0042')
    server.hanging.set('retro_cards', new Set([2]))

    await poll()
    expect(store().cards).toHaveLength(250)
    await tick(POLL_STALL_MS)

    expect(store().cards).toHaveLength(249)
  })

  it('snapshots failing for minutes keep the tracking bounded, then converge', async () => {
    seed(RETRO_A, board(10))
    mountHook()
    server.failing.set('retro_cards', new Set(Array.from({ length: 100 }, (_, i) => i + 1)))
    channel().flood((emit) => {
      for (let i = 0; i < 2_500; i++) {
        emit.db('retro_cards', 'DELETE', undefined, { id: `gone-${i}` })
        emit.broadcast('card_sync', { action: 'insert', card: card(`ph-${i}`, { author_id: OTHER, content: '' }) })
      }
    })
    await tick(2 * 60_000)

    const sync = store().cardSync
    expect(Object.keys(sync.deleted).length).toBeLessThanOrEqual(MAX_TRACKED_ENTRIES)
    expect(Object.keys(sync.placeholders).length).toBeLessThanOrEqual(MAX_TRACKED_ENTRIES)
    expect(Object.keys(sync.touched).length).toBeLessThanOrEqual(MAX_TRACKED_ENTRIES)

    server.failing.clear()
    await tick(BROADCAST_GRACE_MS + POLL_MS)
    expect(ids()).toEqual(board(10).map((c) => c.id))
  }, 30_000)
})

// ================================================================ review round 3 (CR-05 – CR-07)

describe('CR-05 deletions found by a snapshot stay deleted', () => {
  it('reviewer repro: a delayed UPDATE does not resurrect a card a snapshot removed', async () => {
    seed(RETRO_A, [card('c1')])
    mountHook()
    serverDelete('c1')
    await poll()
    expect(ids()).toEqual([])

    channel().db('retro_cards', 'UPDATE', card('c1'), { id: 'c1' })

    expect(ids()).toEqual([])
  })

  it('a delayed INSERT does not resurrect it either', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    serverDelete('c1')
    await poll()

    channel().db('retro_cards', 'INSERT', card('c1', { author_id: OTHER }))

    expect(ids()).toEqual([])
  })

  it('nor do late insert or legacy replace broadcasts', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    serverDelete('c1')
    await poll()

    channel().broadcast('card_sync', { action: 'insert', card: card('c1', { author_id: OTHER, content: '' }) })
    channel().broadcast('card_sync', { action: 'replace', oldId: TEMP, card: card('c1', { author_id: OTHER, content: '' }) })

    expect(ids()).toEqual([])
  })

  it('a later snapshot that has the row again brings it back, and its events apply again', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })], 'group')
    mountHook()
    serverDelete('c1')
    await poll()
    expect(ids()).toEqual([])

    server.db.retro_cards.push(card('c1', { author_id: OTHER, content: 'back' }) as Row)
    await poll()
    expect(byId('c1')?.content).toBe('back')

    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, content: 'edited' }), { id: 'c1' })
    expect(byId('c1')?.content).toBe('edited')
  })

  it('a card still being created is neither removed nor blocked', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()
    await addCardViaUi('idea')

    await poll() // the row is not there yet
    expect(contents()).toEqual(['idea'])

    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    create.resolve({ card: card(TEMP, { content: 'idea' }) })
    await flush()
    expect(ids()).toEqual([TEMP])
    expect(store().cardSync.deleted[TEMP]).toBeUndefined()
  })

  it('a placeholder keeps its grace; once removed, a late row waits for the next snapshot', async () => {
    disconnectedChannel() // 5 s cadence: asserts the placeholder survives the first 5 s poll
    seed(RETRO_A, [], 'group')
    mountHook()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })
    await poll()
    expect(ids()).toEqual([REAL]) // within the grace

    await tick(BROADCAST_GRACE_MS)
    expect(ids()).toEqual([])
    channel().db('retro_cards', 'INSERT', card(REAL, { author_id: OTHER, content: 'late' }))
    expect(ids()).toEqual([]) // not proof enough against the snapshot

    server.db.retro_cards.push(card(REAL, { author_id: OTHER, content: 'late' }) as Row)
    await poll()
    expect(byId(REAL)?.content).toBe('late')
  })
})

describe('CR-06 a returned error after an unanswered attempt is not proof of failure', () => {
  const commitThenThrow = async () => {
    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
    throw new Error('Failed to fetch')
  }

  it.each([
    ['rate limit', 'Too many cards. Slow down.'],
    ['phase change', 'new row violates row-level security policy for table "retro_cards"'],
    ['generic conflict', 'Could not save card'],
  ])('reviewer repro (%s): the saved card stays, with no failure', async (_name, error) => {
    seed(RETRO_A, [])
    h.createCard.mockImplementationOnce(commitThenThrow).mockResolvedValueOnce({ error })
    await mountBoard()

    await addCardViaUi('idea')

    expect(contents()).toEqual(['idea'])
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(store().cardSync.pending).toEqual({})
  })

  // CR-08: there is no retry whose error could be reported; nothing saved yet is unknown.
  it('when nothing is saved yet, no failure is claimed and a later commit confirms the card', async () => {
    seed(RETRO_A, [])
    h.createCard.mockRejectedValueOnce(new Error('Failed to fetch'))
    await mountBoard()

    await addCardViaUi('idea')
    expect(contents()).toEqual(['idea'])
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })

    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row) // the insert lands late
    await poll()
    expect(store().cardSync.placeholders).toEqual({})
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('a first attempt that returns an error still fails at once', async () => {
    seed(RETRO_A, [])
    h.createCard.mockResolvedValue({ error: 'Too many cards. Slow down.' })
    await mountBoard()
    server.requests = []

    await addCardViaUi('idea')

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(cardRequests()).toBe(0)
    expect(h.toastError).toHaveBeenCalledWith('Too many cards. Slow down.')
  })
})

describe('CR-07 a creation can never stay pending', () => {
  const hang = () => new Promise<never>(() => {})

  it('reviewer repro: attempts that never answer are given up and the saved row resolves the card', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(hang)
    await mountBoard()
    await addCardViaUi('idea')

    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)

    await tick(120_000)

    expect(store().cardSync.pending[TEMP]).toBeUndefined()
    expect(contents()).toEqual(['idea'])
    expect(h.toastError).not.toHaveBeenCalled()
  })

  // CR-08: a hung attempt is followed by the read-only lookup, never a second INSERT.
  it('a hung attempt is followed by the lookup, never a second INSERT', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(hang)
    await mountBoard()
    await addCardViaUi('idea')
    expect(h.createCard).toHaveBeenCalledTimes(1)

    await tick(CARD_WRITE_TIMEOUT_MS)

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(contents()).toEqual(['idea']) // unconfirmed, not failed
    expect(store().cardSync.placeholders[TEMP]).toBeDefined()
    expect(store().cardSync.pending).toEqual({})
  })

  // CR-08: there is no retry left to hang; replaced by the reviewer's slow-INSERT case.
  it('reviewer repro 1: an INSERT completing at 35 s is the only one, and a deletion after it stays', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
            resolve({ card: card(TEMP, { content: 'idea' }) })
          }, 35_000),
        ),
    )
    const deletes = persistingDeletes()
    await mountBoard()
    await addCardViaUi('idea')

    await tick(31_000) // the timeout passed at 30 s: lookup finds nothing yet
    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('Delete')).toBeNull() // nothing to delete before it is confirmed

    await tick(4_000) // the INSERT commits at 35 s; its late answer is ignored
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    await deleteCardViaUi()
    deletes[0].answer.resolve({ success: true })
    await flush()

    await tick(3 * POLL_MS)
    expect(ids()).toEqual([])
    expect(serverCard(TEMP)).toBeUndefined()
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('a hung lookup leaves the card unconfirmed instead of pending', async () => {
    disconnectedChannel() // 5 s cadence: numbers card requests (the lookup is the first)
    seed(RETRO_A, [])
    h.createCard.mockRejectedValue(new Error('Failed to fetch'))
    await mountBoard()
    server.hanging.set('retro_cards', new Set([1])) // the lookup
    await addCardViaUi('idea')
    expect(store().cardSync.pending[TEMP]?.creating).toBe(true)

    await tick(CARD_WRITE_TIMEOUT_MS)

    expect(store().cardSync.pending).toEqual({})
    expect(store().cardSync.placeholders[TEMP]).toBeDefined()
    expect(h.toastWarning).toHaveBeenCalledTimes(1)
  })

  it('a row seen while the attempt is pending confirms the card; a later error changes nothing', async () => {
    seed(RETRO_A, [])
    const first = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValueOnce(first.promise)
    await mountBoard()
    await addCardViaUi('idea')

    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    expect(screen.queryByText('Delete')).toBeNull() // locked while the request is out

    first.resolve({ error: 'Too many cards. Slow down.' })
    await flush()

    expect(contents()).toEqual(['idea'])
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(store().cardSync.pending).toEqual({})
    expect(screen.getByText('Delete')).toBeInTheDocument()
  })

  it('a row seen by a snapshot ends a hung creation without a retry', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(hang)
    await mountBoard()
    await addCardViaUi('idea')
    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
    await poll()

    await tick(CARD_WRITE_TIMEOUT_MS)

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(store().cardSync.pending).toEqual({})
    expect(ids()).toEqual([TEMP])
  })

  // CR-08: one call only; the late answer is ignored and the row confirms the card.
  it('a late answer after the timeout creates no duplicate and no error', async () => {
    seed(RETRO_A, [])
    const first = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValueOnce(first.promise)
    await mountBoard()
    await addCardViaUi('idea')
    await tick(CARD_WRITE_TIMEOUT_MS)
    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(store().cardSync.pending).toEqual({})
    expect(ids()).toEqual([TEMP])

    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
    first.resolve({ card: card(TEMP, { content: 'idea' }) }) // the abandoned attempt finally answers
    await flush()
    await poll()

    expect(ids()).toEqual([TEMP])
    expect(store().cardSync.placeholders).toEqual({})
    expect(h.toastError).not.toHaveBeenCalled()
  })

  it('switching retro during timeout recovery sends no retry or lookup and touches nothing', async () => {
    seed(RETRO_A, [])
    seed(RETRO_B, [])
    useRetroStore.setState({ retro: retroRow(RETRO_A), cards: [] })
    h.createCard.mockImplementation(hang)
    const view = await mountBoard(RETRO_A)
    await addCardViaUi('idea')
    await tick(10_000)

    view.unmount()
    useRetroStore.setState({ retro: retroRow(RETRO_B), cards: [] })
    await mountBoard(RETRO_B)
    await tick(3 * CARD_WRITE_TIMEOUT_MS)

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(store().cards).toEqual([])
    expect(store().cardSync.pending).toEqual({})
    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.toastWarning).not.toHaveBeenCalled()
  })
})

// ================================================================ review round 4 (CR-08)

describe('CR-08 one INSERT per submission', () => {
  const hang = () => new Promise<never>(() => {})

  it('a slow first INSERT causes no second INSERT, however long it takes', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(hang)
    await mountBoard()
    await addCardViaUi('idea')

    await tick(5 * 60_000)

    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('reviewer repro 1, confirmed by a snapshot instead of realtime', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
            resolve({ card: card(TEMP, { content: 'idea' }) })
          }, 35_000),
        ),
    )
    const deletes = persistingDeletes()
    await mountBoard()
    await addCardViaUi('idea')

    await tick(40_000) // committed at 35 s; the next poll confirms it
    expect(store().cardSync.placeholders).toEqual({})
    await deleteCardViaUi()
    deletes[0].answer.resolve({ success: true })
    await flush()
    await tick(3 * POLL_MS)

    expect(ids()).toEqual([])
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it('reviewer repro 2: a DELETE event while the create is pending prevents any retry or lookup', async () => {
    seed(RETRO_A, [])
    h.createCard.mockImplementation(hang)
    await mountBoard()
    await addCardViaUi('idea')
    channel().db('retro_cards', 'DELETE', undefined, { id: TEMP })
    expect(ids()).toEqual([])

    await tick(CARD_WRITE_TIMEOUT_MS)

    expect(h.createCard).toHaveBeenCalledTimes(1)
    expect(server.lookups).toEqual([]) // no lookup either
    expect(ids()).toEqual([])
    expect(store().cardSync.pending).toEqual({})
    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.toastWarning).not.toHaveBeenCalled()
  })

  it('a late successful answer cannot restore a card whose deletion was observed', async () => {
    seed(RETRO_A, [])
    const first = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValueOnce(first.promise)
    await mountBoard()
    await addCardViaUi('idea')
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    channel().db('retro_cards', 'DELETE', undefined, { id: TEMP })

    first.resolve({ card: card(TEMP, { content: 'idea' }) })
    await flush()
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' })) // a late echo too

    expect(ids()).toEqual([])
    expect(h.toastError).not.toHaveBeenCalled()
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
  })

  it('a stale lookup answer cannot restore a card deleted while it was out', async () => {
    disconnectedChannel() // 5 s cadence: holds card queries from mount (the lookup is the first)
    seed(RETRO_A, [])
    h.createCard.mockRejectedValueOnce(new Error('Failed to fetch'))
    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row) // committed
    server.held.add('retro_cards') // the lookup is slow
    await mountBoard()
    await addCardViaUi('idea')

    serverDelete(TEMP)
    channel().db('retro_cards', 'DELETE', undefined, { id: TEMP })
    await release('retro_cards') // the lookup read the row before the delete

    expect(ids()).toEqual([])
    expect(store().cardSync.pending).toEqual({})
  })

  it.each([
    ['throws, lookup finds nothing', 'throw', 'absent'],
    ['throws, lookup fails', 'throw', 'error'],
    ['throws, lookup times out', 'throw', 'hang'],
    ['times out, lookup finds nothing', 'hang', 'absent'],
    ['times out, lookup fails', 'hang', 'error'],
  ] as const)('an ambiguous outcome (%s) never claims a definite failure', async (_name, attempt, lookup) => {
    seed(RETRO_A, [])
    if (attempt === 'throw') h.createCard.mockRejectedValueOnce(new Error('Failed to fetch'))
    else h.createCard.mockImplementationOnce(hang)
    if (lookup === 'error') server.failing.set('retro_cards', new Set([1]))
    if (lookup === 'hang') server.hanging.set('retro_cards', new Set([1]))
    await mountBoard()

    await addCardViaUi('idea')
    await tick(2 * CARD_WRITE_TIMEOUT_MS + 1)
    // Within the grace period after settling, the card is still shown as unconfirmed.

    expect(h.toastError).not.toHaveBeenCalled()
    expect(h.toastWarning).toHaveBeenCalledTimes(1)
    expect(cardSyncSent()).not.toContainEqual({ action: 'delete', cardId: TEMP })
    expect(store().cardSync.pending).toEqual({})
    expect(h.createCard).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a returned error', { error: 'Too many cards. Slow down.' }, 'Too many cards. Slow down.'],
  ])('only definite evidence fails at once: %s', async (_name, answer, message) => {
    seed(RETRO_A, [])
    h.createCard.mockResolvedValueOnce(answer)
    await mountBoard()

    await addCardViaUi('idea')

    expect(ids()).toEqual([])
    expect(h.toastError).toHaveBeenCalledWith(message)
    expect(cardSyncSent()).toContainEqual({ action: 'delete', cardId: TEMP })
  })
})

// ================================================================ adaptive polling (PR 5)
// These run on a healthy (subscribed) channel unless a test changes it.

/** Full reconciliations and retro-only checks among the requests since `mark`. */
function pollsSince(mark: number) {
  const reqs = server.requests.slice(mark)
  const full = reqs.filter((t) => t === 'retro_participants').length
  return { full, retro: reqs.filter((t) => t === 'retros').length - full }
}
const mark = () => server.requests.length
const status = (s: string) => act(() => { channel().status!(s) })
/** A committed phase change and its realtime event (the event follows the commit). */
const phaseEvent = (phase: string, over: Record<string, unknown> = {}) => {
  Object.assign(server.db.retros[0], { phase, ...over })
  channel().db('retros', 'UPDATE', { ...server.db.retros[0] }, { id: RETRO_A })
}

describe('adaptive polling: modes', () => {
  async function mounted(phase = 'write', over: Record<string, unknown> = {}) {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    server.db.retros[0] = { ...server.db.retros[0], phase, ...over }
    useRetroStore.setState({ retro: { ...retroRow(RETRO_A, phase), ...over } as never })
    const hook = mountHook()
    await flush() // the catch-up reconciliation on the first subscription
    return hook
  }

  it('reconciles fully as soon as the channel first subscribes', async () => {
    await mounted()
    expect(pollsSince(0)).toEqual({ full: 1, retro: 0 })
  })

  it('healthy and visible: the retro row every 10 s, everything every 20 s, never both at once', async () => {
    await mounted()
    const m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 })
  })

  it('disconnected: everything every 5 s; reconnecting catches up at once, then back to healthy', async () => {
    await mounted()
    status('CHANNEL_ERROR')
    let m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 12, retro: 0 })

    m = mark()
    status('SUBSCRIBED')
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
    m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 })
  })

  it('hidden: everything every 60 s; back in the foreground, at once', async () => {
    await mounted()
    setVisibility('hidden')
    let m = mark()
    await tick(120_000)
    expect(pollsSince(m)).toEqual({ full: 2, retro: 0 })

    m = mark()
    setVisibility('visible')
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it('offline: no polling at all; back online, a reconciliation at once', async () => {
    await mounted()
    setOnline(false)
    let m = mark()
    await tick(5 * 60_000)
    expect(server.requests.length).toBe(m)

    m = mark()
    setOnline(true)
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it.each([
    ['summary phase', 'summary', {}],
    ['archived retro', 'discuss', { archived_at: AT }],
  ])('%s: everything every 60 s', async (_name, phase, over) => {
    await mounted(phase, over)
    const m = mark()
    await tick(120_000)
    expect(pollsSince(m)).toEqual({ full: 2, retro: 0 })
  })

  it('leaving the summary phase backwards reconciles at once and polls as healthy again', async () => {
    await mounted('summary')
    let m = mark()
    phaseEvent('review')
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
    m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 })
  })

  it('precedence: hidden beats disconnected; offline beats everything', async () => {
    await mounted()
    status('CHANNEL_ERROR')
    setVisibility('hidden')
    let m = mark()
    await tick(120_000)
    expect(pollsSince(m)).toEqual({ full: 2, retro: 0 })

    setOnline(false)
    m = mark()
    await tick(120_000)
    expect(server.requests.length).toBe(m)
  })
})

describe('adaptive polling: immediate reconciliations', () => {
  it('triggers fired together collapse into one reconciliation', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()
    const m = mark()
    act(() => {
      channel().status!('SUBSCRIBED')
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('online'))
    })
    phaseEvent('group')
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it('triggers during a running reconciliation queue exactly one more, never an overlap', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()
    server.held.add('retro_participants')
    await tick(POLL_INTERVALS.healthyFullMs) // a full reconciliation is now held
    const m = mark()
    status('SUBSCRIBED')
    setVisibility('visible')
    setOnline(true)
    phaseEvent('vote')
    await flush()
    expect(pollsSince(m)).toEqual({ full: 0, retro: 0 })

    server.held.clear()
    await release('retro_participants')
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it.each([
    ['forward', 'write', 'group'],
    ['backward', 'vote', 'group'],
  ])('a %s phase transition reconciles at once', async (_name, from, to) => {
    seed(RETRO_A, [])
    useRetroStore.setState({ retro: retroRow(RETRO_A, from) })
    server.db.retros[0] = { ...server.db.retros[0], phase: from }
    mountHook()
    await flush()
    const m = mark()
    phaseEvent(to)
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it('a phase change missed by realtime is found by the 10 s retro check, which then reconciles everything', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()
    server.db.retros[0] = { ...server.db.retros[0], phase: 'group' } // no event
    const m = mark()
    await tick(POLL_INTERVALS.healthyRetroMs)
    expect(store().retro?.phase).toBe('group')
    expect(pollsSince(m)).toEqual({ full: 1, retro: 1 })
  })
})

describe('adaptive polling: PR 4 guarantees on a healthy channel', () => {
  it('a missed DELETE is reconciled by the next full reconciliation (within 20 s)', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER }), card('c2', { author_id: OTHER })])
    mountHook()
    await flush()
    serverDelete('c2')

    await tick(POLL_INTERVALS.healthyFullMs - 1)
    expect(ids()).toEqual(['c1', 'c2'])
    await tick(1)
    expect(ids()).toEqual(['c1'])
  })

  it('a broadcast placeholder goes when its grace ends, not at the next regular poll', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })

    await tick(BROADCAST_GRACE_MS - 1)
    expect(ids()).toEqual([REAL])
    await tick(1)
    expect(ids()).toEqual([])
  })

  it('an unconfirmed creation is settled 15 s after it, not at the next regular poll', async () => {
    seed(RETRO_A, [])
    h.createCard.mockRejectedValueOnce(new Error('Failed to fetch'))
    await mountBoard()
    await addCardViaUi('idea') // lookup finds nothing: unconfirmed
    expect(store().cardSync.placeholders[TEMP]).toBeDefined()
    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row) // it lands late

    await tick(BROADCAST_GRACE_MS)
    expect(store().cardSync.placeholders).toEqual({})
    expect(contents()).toEqual(['idea'])
  })

  it('a pending creation and a stale snapshot behave as before', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()
    await addCardViaUi('idea')
    await tick(POLL_INTERVALS.healthyFullMs + 5_000) // still within the 30 s create timeout
    expect(contents()).toEqual(['idea'])

    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row)
    create.resolve({ card: card(TEMP, { content: 'idea' }) })
    await flush()
    await poll()
    expect(ids()).toEqual([TEMP])
  })

  it('a hung reconciliation is abandoned 15 s after its last answer and polling carries on', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    await flush()
    server.hanging.set('retro_groups', new Set([2])) // the next full reconciliation
    await tick(POLL_INTERVALS.healthyFullMs)
    serverDelete('c1')

    await tick(POLL_STALL_MS)
    expect(ids()).toEqual([])
  })

  it('after unmount nothing is requested any more', async () => {
    seed(RETRO_A, [])
    const hook = mountHook()
    await flush()
    server.held.add('retro_cards')
    await tick(POLL_INTERVALS.healthyFullMs) // in flight
    hook.unmount()
    const m = mark()
    await tick(5 * 60_000)
    expect(server.requests.length).toBe(m)
  })
})

describe('adaptive polling: drift detection', () => {
  async function healthyBoard() {
    seed(RETRO_A, [card('c1', { author_id: OTHER }), card('c2', { author_id: OTHER })])
    mountHook()
    await flush()
  }
  /** Fulls per minute from now: 12 while degraded, 3 (plus 3 retro checks) while healthy. */
  async function cadence() {
    const m = mark()
    await tick(60_000)
    return pollsSince(m)
  }

  it('a change realtime never delivered switches to 5 s polling for 120 s, then back', async () => {
    await healthyBoard()
    serverDelete('c2') // DELETE event missed
    await tick(POLL_INTERVALS.healthyFullMs) // found here
    await tick(DRIFT_CONFIRM_MS) // no late event: drift
    expect(await cadence()).toEqual({ full: 12, retro: 0 })

    await tick(DRIFT_WINDOW_MS) // window over
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
  })

  it('no drift when the event arrives a little after the reconciliation', async () => {
    await healthyBoard()
    serverDelete('c2')
    await tick(POLL_INTERVALS.healthyFullMs)
    await tick(2_000)
    channel().db('retro_cards', 'DELETE', undefined, { id: 'c2' }) // just late
    await tick(DRIFT_CONFIRM_MS)
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
  })

  it('no drift when the event for a row arrived while the reconciliation was running', async () => {
    const group = (name: string) => ({ id: 'g1', retro_id: RETRO_A, name, created_at: AT })
    seed(RETRO_A, [])
    server.db.retro_groups.push(group('Old'))
    useRetroStore.setState({ groups: [group('Old')] as never })
    mountHook()
    await flush()
    server.held.add('retro_groups')
    await tick(POLL_INTERVALS.healthyFullMs) // the reconciliation read 'Old'…
    server.db.retro_groups[0] = group('New') // …then the rename commits
    channel().db('retro_groups', 'UPDATE', group('New'), { id: 'g1' }) // and its event arrives
    server.held.clear()
    await release('retro_groups') // the older read changes the row (RN-047), but realtime is fine

    await tick(DRIFT_CONFIRM_MS + 1_000)
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
    expect(store().groups[0].name).toBe('New') // the next reconciliation reads it again
  })

  it('no drift from initial hydration or a reconnect catch-up', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    server.db.retro_cards.push(card('c-new', { author_id: OTHER }) as Row) // joined the board before the channel
    mountHook()
    await flush()
    expect(ids()).toEqual(['c-new', 'c1'])

    status('CHANNEL_ERROR')
    serverDelete('c1') // while disconnected
    status('SUBSCRIBED')
    await flush()
    expect(ids()).toEqual(['c-new'])
    await tick(DRIFT_CONFIRM_MS)
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
  })

  it('no drift from a pending creation, its realtime echo, or a placeholder expiring', async () => {
    seed(RETRO_A, [])
    const create = deferred<{ card?: CardRow; error?: string }>()
    h.createCard.mockReturnValue(create.promise)
    await mountBoard()
    await addCardViaUi('idea')
    server.db.retro_cards.push(card(TEMP, { content: 'idea' }) as Row) // committed, answer pending
    channel().broadcast('card_sync', { action: 'insert', card: card(REAL, { author_id: OTHER, content: '' }) })

    await tick(POLL_INTERVALS.healthyFullMs) // sees the pending row; the placeholder expires
    channel().db('retro_cards', 'INSERT', card(TEMP, { content: 'idea' }))
    create.resolve({ card: card(TEMP, { content: 'idea' }) })
    await flush()
    await tick(DRIFT_CONFIRM_MS)
    expect(ids()).toEqual([TEMP])
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
  })

  it('no drift from a local edit and its echo', async () => {
    seed(RETRO_A, [card('c1', { content: 'old' })])
    h.updateCardContent.mockImplementation(async (id: string, content: string) => {
      serverUpdate(id, { content })
      return { success: true }
    })
    await mountBoard()
    await editCardViaUi('new')
    await tick(POLL_INTERVALS.healthyFullMs)
    channel().db('retro_cards', 'UPDATE', card('c1', { content: 'new' }), { id: 'c1' })
    await tick(DRIFT_CONFIRM_MS)
    expect(byId('c1')?.content).toBe('new')
    expect(await cadence()).toEqual({ full: 3, retro: 3 })
  })
})

// ================================================================ PR 5 review round 1

describe('PR5 CR-01 a retro read before a newer change does not overwrite it', () => {
  async function heldRetroCheck(phase = 'write') {
    seed(RETRO_A, [])
    useRetroStore.setState({ retro: retroRow(RETRO_A, phase) })
    server.db.retros[0] = { ...server.db.retros[0], phase }
    mountHook()
    await flush()
    server.held.add('retros')
    await tick(POLL_INTERVALS.healthyRetroMs) // the retro check reads the row, answer delayed
  }

  it('reviewer repro: a stale retro answer does not undo a newer phase', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()

    server.held.add('retros')
    await tick(10000)

    phaseEvent('group')
    await flush()

    expect(store().retro?.phase).toBe('group')

    await release('retros')

    expect(store().retro?.phase).toBe('group')
  })

  it('a backward phase change is kept as well (no phase ordering)', async () => {
    await heldRetroCheck('vote')
    phaseEvent('group')
    await flush()
    await release('retros') // reads 'vote'
    expect(store().retro?.phase).toBe('group')
  })

  it.each([
    ['moderator', { moderator_id: OTHER }],
    ['phase start time', { phase_started_at: '2026-02-02T00:00:00Z' }],
  ])('a %s change delivered during the read is kept', async (_name, change) => {
    await heldRetroCheck()
    Object.assign(server.db.retros[0], change)
    channel().db('retros', 'UPDATE', { ...server.db.retros[0] }, { id: RETRO_A })
    await release('retros')
    expect(store().retro).toMatchObject(change)
  })

  it('a local discussion-card change outlives a stale read, even after its short guard', async () => {
    await heldRetroCheck('discuss')
    act(() => store().setLocalDiscussionCard('c9'))
    Object.assign(server.db.retros[0], { current_discussion_card_id: 'c9' })
    await tick(5_000) // beyond LOCAL_DISCUSSION_CARD_GUARD_MS
    await release('retros') // read before the change: null
    expect(store().retro?.current_discussion_card_id).toBe('c9')
  })

  it('a stale read during a reconnect is ignored and the catch-up reads the current row', async () => {
    await heldRetroCheck()
    status('CHANNEL_ERROR')
    phaseEvent('vote') // committed (and, say, delivered just before the drop)
    status('SUBSCRIBED') // catch-up queued behind the held check
    server.held.clear()
    const m = mark()
    await release('retros')
    expect(store().retro?.phase).toBe('vote')
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })

  it('a read with no newer change still applies (a missed change is still found)', async () => {
    await heldRetroCheck()
    server.db.retros[0] = { ...server.db.retros[0], phase: 'group' } // no event
    server.held.clear()
    await release('retros', 0, { data: { ...server.db.retros[0] }, error: null })
    expect(store().retro?.phase).toBe('group')
  })
})

describe('PR5 CR-02 an earlier event for a row does not hide a different missed change', () => {
  it('reviewer repro: an UPDATE does not mask a later missed DELETE', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER })])
    mountHook()
    await flush()

    await tick(1000)
    serverUpdate('c1', { content: 'changed' })

    channel().db(
      'retro_cards', 'UPDATE',
      { ...serverCard('c1') },
      { id: 'c1' }
    )

    await tick(1000)
    serverDelete('c1')
    await tick(23000)

    expect(ids()).toEqual([])

    const m = mark()
    await tick(60000)

    expect(pollsSince(m)).toEqual({ full: 12, retro: 0 })
  })

  it('an UPDATE does not mask a later, different missed UPDATE', async () => {
    seed(RETRO_A, [card('c1', { author_id: OTHER, content: 'one' })], 'group')
    mountHook()
    await flush()
    await tick(1000)
    serverUpdate('c1', { content: 'two' })
    channel().db('retro_cards', 'UPDATE', { ...serverCard('c1') }, { id: 'c1' })
    await tick(1000)
    serverUpdate('c1', { content: 'three' }) // missed
    await tick(23000)
    expect(byId('c1')?.content).toBe('three')

    const m = mark()
    await tick(60000)
    expect(pollsSince(m)).toEqual({ full: 12, retro: 0 })
  })

  it('restoring exactly what realtime delivered is still not drift', async () => {
    const group = (name: string) => ({ id: 'g1', retro_id: RETRO_A, name, created_at: AT })
    seed(RETRO_A, [])
    server.db.retro_groups.push(group('Old'))
    useRetroStore.setState({ groups: [group('Old')] as never })
    mountHook()
    await flush()
    await tick(1000)
    server.db.retro_groups[0] = group('New')
    channel().db('retro_groups', 'UPDATE', group('New'), { id: 'g1' })
    act(() => store().updateGroup(group('Old') as never)) // a stale local overwrite (RN-047)
    await tick(19000) // the next full reconciliation restores 'New'
    expect(store().groups[0].name).toBe('New')

    const m = mark()
    await tick(60000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 })
  })
})

describe('PR5 CR-03 going offline during a poll', () => {
  async function offlineDuringPoll() {
    seed(RETRO_A, [])
    mountHook()
    await flush()
    await tick(10000)
    server.held.add('retros')
    await tick(10000) // a full reconciliation is held at the retro row
    networkOnline = false
    window.dispatchEvent(new Event('offline'))
  }

  it('reviewer repro: the active poll stops; nothing more is requested', async () => {
    seed(RETRO_A, [])
    mountHook()
    await flush()

    await tick(10000)
    server.held.add('retros')
    await tick(10000)

    networkOnline = false
    window.dispatchEvent(new Event('offline'))

    const m = mark()
    await release('retros')
    await tick(1000)

    expect(server.requests.slice(m)).toEqual([])
  })

  it('its late answer writes nothing to the store', async () => {
    await offlineDuringPoll()
    await release('retros', 0, { data: { ...server.db.retros[0], phase: 'vote' }, error: null })
    expect(store().retro?.phase).toBe('write')
  })

  it('no watchdog restart, trigger or queued poll while offline', async () => {
    await offlineDuringPoll()
    const m = mark()
    phaseEvent('group')
    status('SUBSCRIBED')
    document.dispatchEvent(new Event('visibilitychange'))
    await tick(5 * 60_000)
    expect(server.requests.slice(m)).toEqual([])
  })

  it('back online: exactly one full reconciliation, then the normal schedule', async () => {
    await offlineDuringPoll()
    await tick(60_000)
    server.held.clear()
    const m = mark()
    setOnline(true)
    await flush()
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
    await release('retros') // the abandoned answer changes nothing
    expect(pollsSince(m)).toEqual({ full: 1, retro: 0 })
  })
})

// ---------------------------------------------------------------- votes

describe('votes on the other screens', () => {
  const vote = (id: string, over: Row = {}) => ({ id, retro_id: RETRO_A, card_id: 'c1', participant_id: 'p-other', created_at: AT, ...over })
  const votes = () => store().votes.map((v) => v.id).sort()
  const start = async (rows: Row[] = []) => {
    seed(RETRO_A, [card('c1')])
    server.db.retro_votes.push(...rows)
    useRetroStore.setState({ votes: rows.map((r) => ({ ...r })) as never })
    mountHook()
    await flush()
  }
  /** A read of the votes that began before `change` and is answered after it. */
  const readAround = async (change: () => void) => {
    server.held.add('retro_votes')
    await poll()
    change()
    await tick(10)
    await release('retro_votes')
    server.held.delete('retro_votes')
  }

  it('a vote is shown when it is announced, before it is saved, and becomes its row', async () => {
    await start()
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    expect(store().votes).toMatchObject([{ id: 'v1', card_id: 'c1', retro_id: RETRO_A, participant_id: null }])
    channel().db('retro_votes', 'INSERT', vote('v1'))
    expect(store().votes).toEqual([vote('v1')])
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    expect(store().votes).toEqual([vote('v1')])
  })
  it('a vote taken back disappears at once, and its late row does not bring it back', async () => {
    await start()
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    channel().broadcast('vote_sync', { action: 'delete', id: 'v1' })
    channel().db('retro_votes', 'INSERT', vote('v1'))
    expect(votes()).toEqual([])
    channel().db('retro_votes', 'DELETE', undefined, { id: 'v1' })
    expect(votes()).toEqual([])
  })
  it('taking it back failed: announced again, it is there again', async () => {
    await start([vote('v1')])
    channel().broadcast('vote_sync', { action: 'delete', id: 'v1' })
    expect(votes()).toEqual([])
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    expect(votes()).toEqual(['v1'])
  })
  it('an announced vote that is never saved goes with a read after the grace period, not before', async () => {
    disconnectedChannel()
    await start()
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    await tick(BROADCAST_GRACE_MS - 1000)
    expect(votes()).toEqual(['v1'])
    await tick(POLL_MS + 1000)
    expect(votes()).toEqual([])
  })
  it('an announced deletion that never happened is undone the same way', async () => {
    disconnectedChannel()
    await start([vote('v1')])
    channel().broadcast('vote_sync', { action: 'delete', id: 'v1' })
    await tick(BROADCAST_GRACE_MS - 1000)
    expect(votes()).toEqual([])
    await tick(POLL_MS + 1000)
    expect(votes()).toEqual(['v1'])
  })
  it('a vote that arrives while the votes are read is not removed by that read', async () => {
    await start()
    await readAround(() => { server.db.retro_votes.push(vote('v1')); channel().db('retro_votes', 'INSERT', vote('v1')) })
    expect(votes()).toEqual(['v1'])
  })
  it('a vote deleted while the votes are read is not brought back by that read', async () => {
    await start([vote('v1')])
    await readAround(() => { server.db.retro_votes = []; channel().db('retro_votes', 'DELETE', undefined, { id: 'v1' }) })
    expect(votes()).toEqual([])
  })
  it('missed events are still caught up on: new, gone and, for an announced one, whose it is', async () => {
    await start([vote('gone')])
    channel().broadcast('vote_sync', { action: 'insert', id: 'v1', card_id: 'c1' })
    server.db.retro_votes = [vote('v1'), vote('new')]
    await poll()
    expect(votes()).toEqual(['new', 'v1'])
    expect(store().votes.every((v) => v.participant_id === 'p-other')).toBe(true)
  })
  it.each([[undefined], [{}], [{ action: 'insert', id: 'v1' }], [{ action: 'insert', id: 1, card_id: 'c1' }], [{ action: 'other', id: 'v0', card_id: 'c1' }]])('ignores a malformed announcement: %j', async (payload) => {
    await start([vote('v0')])
    channel().broadcast('vote_sync', payload as never)
    expect(store().votes).toEqual([vote('v0')])
  })
})

// ---------------------------------------------------------------- one's own and the others' cards

describe('texts are open from grouping on, and an author is known once revealed', () => {
  /** A row the way realtime delivers it: without its author and its text. */
  const delivered = (over: Partial<CardRow> & { id: string }) => {
    const { author_id, participant_id, content, ...row } = card(over.id, over)
    void author_id; void participant_id; void content
    return row as Row
  }
  const theirs = (over: Partial<CardRow> = {}) => card('c1', { author_id: OTHER, content: 'their text', ...over })
  const cardReads = () => server.requests.filter((t) => t === 'retro_cards').length
  /** What the page knows at the start: what board_cards() gave the server. */
  const open = async (cards: CardRow[], phase: string) => {
    seed(RETRO_A, cards, phase)
    useRetroStore.setState({ cards: cards.map(asBoardCard(ME, server.db.retros) as never) })
    mountHook()
    await flush()
    server.requests.length = 0
  }

  it('going back to writing takes the texts of others out of the page, in the same step, and keeps one\'s own', async () => {
    await open([theirs(), card('mine', { content: 'my text' })], 'group')
    expect(byId('c1')?.content).toBe('their text')
    const seen: string[] = []
    const stop = useRetroStore.subscribe((s) => { if (s.retro?.phase === 'write') seen.push(JSON.stringify(s)) })
    phaseEvent('write')
    await flush()
    stop()
    expect(seen.length).toBeGreaterThan(0)
    expect(seen.join()).not.toContain('their text')
    expect([ids(), byId('mine')?.content]).toEqual([['c1', 'mine'], 'my text'])
  })

  it('an answer from before that, and a late row, bring no text back', async () => {
    await open([theirs()], 'group')
    server.held.add('retro_cards')
    await tick(POLL_INTERVALS.healthyFullMs) // this read still finds the text
    phaseEvent('write')
    server.held.clear()
    await release('retro_cards')
    expect(byId('c1')?.content).toBe('')
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'c1', content: 'their text', column_name: 'Stop' }), { id: 'c1' })
    channel().db('retro_cards', 'UPDATE', theirs() as Row, { id: 'c1' }) // with its author, as before
    await tick(100)
    expect(JSON.stringify(store().cards)).not.toMatch(/their text|000000000002/)
  })

  it('when writing ends, one read brings the texts at once, and nothing counts as missed', async () => {
    await open([theirs(), card('mine')], 'write')
    expect(byId('c1')).toMatchObject({ content: '', author_id: null })
    phaseEvent('group')
    await flush()
    expect(byId('c1')).toMatchObject({ content: 'their text', author_id: null })
    expect(cardReads()).toBe(1)
    const m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 }) // still the healthy schedule
  })

  it('texts that did not come are asked for again, cards only, and not for ever', async () => {
    await open([theirs()], 'write')
    server.failing.set('retro_cards', new Set(Array.from({ length: 50 }, (_, i) => i + 1)))
    phaseEvent('group')
    await flush()
    expect(byId('c1')?.content).toBe('')
    server.requests.length = 0
    await tick(2_000)
    expect(server.requests).toEqual(['retro_cards'])
    await tick(4_000)
    await tick(8_000)
    await tick(1_000)
    expect(cardReads()).toBeLessThanOrEqual(3)
    server.failing.clear()
    await tick(POLL_INTERVALS.healthyFullMs)
    expect(byId('c1')?.content).toBe('their text')
  })

  it('cards that others write are found by the regular read without counting as missed', async () => {
    await open([], 'write')
    server.db.retro_cards.push(theirs() as Row)
    await poll()
    expect(byId('c1')).toMatchObject({ content: '', author_id: null })
    const m = mark()
    await tick(60_000)
    expect(pollsSince(m)).toEqual({ full: 3, retro: 3 })
  })

  it('a missed change of somebody else\'s card still does count, once the texts are open', async () => {
    await open([theirs()], 'group')
    serverUpdate('c1', { group_id: 'g1' })
    await poll()
    await tick(DRIFT_CONFIRM_MS)
    const m = mark()
    await tick(20_000)
    expect(pollsSince(m).full).toBe(4) // every 5 s
  })

  it('a card announced while people write costs one read of the cards, not of everything', async () => {
    await open([], 'write')
    await tick(1_000)
    channel().broadcast('card_sync', { action: 'insert', card: { id: REAL, retro_id: RETRO_A, column_name: 'Start', content: '' } })
    expect(byId(REAL)).toMatchObject({ column_name: 'Start', content: '', author_id: null, author_revealed: false })
    server.db.retro_cards.push(theirs({ id: REAL }) as Row)
    server.requests.length = 0
    await tick(BROADCAST_GRACE_MS)
    expect(server.requests.filter((t) => t !== 'retros')).toEqual(['retro_cards'])
    expect(store().cardSync.placeholders).toEqual({})
  })

  it('a card written in another tab is recognised as one\'s own after one read, and so is an edit made there', async () => {
    seed(RETRO_A, [])
    await mountBoard()
    server.requests.length = 0
    channel().broadcast('card_sync', { action: 'insert', card: { id: 'c9', retro_id: RETRO_A, column_name: 'Start', content: '' } })
    server.db.retro_cards.push(card('c9', { column_name: 'Start', content: 'from the other tab' }) as Row)
    channel().db('retro_cards', 'INSERT', delivered({ id: 'c9', column_name: 'Start', content: 'from the other tab' }))
    await tick(100)
    expect(screen.getByText('from the other tab')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Edit card' })).toBeInTheDocument()
    expect(cardReads()).toBe(1)
    serverUpdate('c9', { content: 'edited there' })
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'c9', column_name: 'Start' }), delivered({ id: 'c9', column_name: 'Start' }))
    await tick(100)
    expect(screen.getByText('edited there')).toBeInTheDocument()
    expect(cardReads()).toBe(2)
  })

  it('a revealed author arrives with one read, however it is announced', async () => {
    await open([theirs()], 'discuss')
    serverUpdate('c1', { author_revealed: true })
    channel().broadcast('card_reveal', { card_id: 'c1' })
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'c1', content: 'their text', author_revealed: true }), { id: 'c1' })
    await tick(200)
    expect(byId('c1')).toMatchObject({ author_id: OTHER, author_revealed: true })
    channel().broadcast('card_reveal', { card_id: 'c1' })
    await tick(200)
    expect(cardReads()).toBe(1)
  })

  it('a notice alone reveals nobody', async () => {
    await open([theirs()], 'discuss')
    channel().broadcast('card_reveal', { card_id: 'c1' })
    channel().broadcast('card_reveal', {})
    await tick(200)
    expect(byId('c1')).toMatchObject({ author_id: null, author_revealed: false })
  })

  it('notices repeated without a reveal do not make the page read again and again; the row still does at once', async () => {
    await open([theirs()], 'discuss')
    for (let i = 0; i < 40; i++) {
      channel().broadcast('card_reveal', { card_id: 'c1' })
      channel().broadcast('card_reveal', { card_id: `unknown-${i}` })
      await tick(100)
    }
    expect(cardReads()).toBe(1)
    serverUpdate('c1', { author_revealed: true })
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'c1', content: 'their text', author_revealed: true }), { id: 'c1' })
    await tick(100)
    expect(byId('c1')?.author_id).toBe(OTHER)
  })

  it('a read that breaks off does not stop the later ones', async () => {
    await open([theirs(), theirs({ id: 'c2' })], 'discuss')
    server.throwNext.add('retro_cards')
    channel().broadcast('card_reveal', { card_id: 'c1' })
    await tick(200)
    serverUpdate('c2', { author_revealed: true })
    channel().broadcast('card_reveal', { card_id: 'c2' })
    await tick(200)
    expect(byId('c2')?.author_id).toBe(OTHER)
  })

  it('several revealed together are read together; a failed read is made up for by the regular one', async () => {
    await open([theirs(), theirs({ id: 'c2' }), theirs({ id: 'c3' })], 'discuss')
    server.throwNext.clear()
    server.failing.set('retro_cards', new Set(Array.from({ length: 20 }, (_, i) => i + 1)))
    for (const id of ['c1', 'c2', 'c3']) { serverUpdate(id, { author_revealed: true }); channel().broadcast('card_reveal', { card_id: id }) }
    await tick(200)
    expect(cardReads()).toBe(1)
    server.failing.clear()
    await poll()
    expect(store().cards.map((c) => c.author_id)).toEqual([OTHER, OTHER, OTHER])
  })

  it('an author once known is not lost to a row, an edit or an older read', async () => {
    await open([theirs({ author_revealed: true }), card('mine')], 'discuss')
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'c1', content: 'their text', author_revealed: true, group_id: 'g' }), { id: 'c1' })
    channel().db('retro_cards', 'UPDATE', delivered({ id: 'mine', group_id: 'g' }), { id: 'mine' })
    await tick(200)
    expect([byId('c1')?.author_id, byId('mine')?.author_id, byId('mine')?.group_id]).toEqual([OTHER, ME, 'g'])
    expect(cardReads()).toBe(0)
  })
})

describe('rows bring no text: what is saved now is read', () => {
  const row = (over: Partial<CardRow> & { id: string }) => {
    const { author_id, participant_id, content, ...rest } = card(over.id, over)
    void author_id; void participant_id; void content
    return rest as Row
  }
  const reads = () => server.requests.filter((t) => t === 'retro_cards').length
  const open = async (phase: string, cards = [card('c1', { author_id: OTHER, content: 'final text' })]) => {
    seed(RETRO_A, cards, phase)
    useRetroStore.setState({ cards: cards.map(asBoardCard(ME, server.db.retros) as never) })
    mountHook()
    await flush()
    server.requests.length = 0
  }

  it('an edit saved at the last moment reaches the others as it was saved, with one read each', async () => {
    await open('group')
    serverUpdate('c1', { content: 'corrected' })
    channel().db('retro_cards', 'UPDATE', row({ id: 'c1' }), row({ id: 'c1' }))
    await tick(100)
    expect(byId('c1')?.content).toBe('corrected')
    expect(reads()).toBe(1)
  })

  it('several edits in a row end with the last one', async () => {
    await open('group')
    server.held.add('retro_cards')
    serverUpdate('c1', { content: 'second' })
    channel().db('retro_cards', 'UPDATE', row({ id: 'c1' }), row({ id: 'c1' }))
    await tick(60) // this read finds the second version
    serverUpdate('c1', { content: 'third' })
    channel().db('retro_cards', 'UPDATE', row({ id: 'c1' }), row({ id: 'c1' }))
    server.held.clear()
    await release('retro_cards')
    await tick(100)
    expect(byId('c1')?.content).toBe('third')
  })

  it('grouping, moving and leaving a group keep the text and read nothing', async () => {
    await open('group')
    channel().db('retro_cards', 'UPDATE', row({ id: 'c1', group_id: 'g1' }), row({ id: 'c1' }))
    channel().db('retro_cards', 'UPDATE', row({ id: 'c1', column_name: 'Stop' }), row({ id: 'c1', group_id: 'g1' }))
    await tick(200)
    expect(byId('c1')).toMatchObject({ content: 'final text', column_name: 'Stop', group_id: null })
    expect(reads()).toBe(0)
  })

  it('a card that arrives after writing ended gets its text; a deleted one stays away', async () => {
    await open('group', [])
    server.db.retro_cards.push(card('late', { author_id: OTHER, content: 'late text' }) as Row)
    channel().db('retro_cards', 'INSERT', row({ id: 'late' }))
    await tick(100)
    expect(byId('late')?.content).toBe('late text')
    server.held.add('retro_cards')
    channel().db('retro_cards', 'UPDATE', row({ id: 'late' }), row({ id: 'late' }))
    await tick(60)
    serverDelete('late')
    channel().db('retro_cards', 'DELETE', undefined, { id: 'late' })
    server.held.clear()
    await release('retro_cards')
    expect(byId('late')).toBeUndefined()
  })

  it('a card known from its announcement alone gets its text when the row arrives after writing ended', async () => {
    await open('group', [])
    useRetroStore.getState().applyBroadcastCard(card('c5', { author_id: null, content: '' }) as never)
    server.db.retro_cards.push(card('c5', { author_id: OTHER, content: 'announced before' }) as Row)
    channel().db('retro_cards', 'INSERT', row({ id: 'c5' }))
    await tick(100)
    expect(byId('c5')?.content).toBe('announced before')
    expect(reads()).toBe(1)
  })

  it('without 070 the row still brings the text itself', async () => {
    await open('group')
    channel().db('retro_cards', 'UPDATE', card('c1', { author_id: OTHER, content: 'corrected' }) as Row, row({ id: 'c1' }))
    await tick(100)
    expect(byId('c1')?.content).toBe('corrected')
    expect(reads()).toBe(0)
  })
})

describe('what a card tells the others before it is saved', () => {
  it('its column only; the typing indicator has an id for this one text, which ends with the card', async () => {
    seed(RETRO_A, [])
    let n = 0
    vi.mocked(globalThis.crypto.randomUUID).mockImplementation(() => `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}` as never)
    h.createCard.mockImplementation(async (_r: string, content: string, _c: string, id: string) => ({ card: card(id, { content }) }))
    await mountBoard()
    await addCardViaUi('one')
    await addCardViaUi('two')
    const sent = channel().sent.map((m) => [m.event, m.payload] as const)
    expect(sent.map(([event]) => event)).toEqual(['typing', 'card_sync', 'typing', 'card_sync'])
    const typing = sent.filter(([e]) => e === 'typing').map(([, p]) => p.user_id)
    const cards = sent.filter(([e]) => e === 'card_sync').map(([, p]) => p)
    expect(new Set(typing).size).toBe(2)
    expect(cards.map((p) => p.draft_id)).toEqual(typing)
    for (const p of cards) expect(Object.keys(p.card as object).sort()).toEqual(['column_name', 'content', 'id', 'retro_id'])
    expect(JSON.stringify(sent)).not.toMatch(new RegExp(`${ME}|one"|two"`))
  })

  it('receiving: the indicator goes when its card arrives, also from a tab that still names the writer', async () => {
    seed(RETRO_A, [])
    await mountBoard()
    const typing = (user_id: string) => channel().broadcast('typing', { user_id, draft: { column: 'Start', length: 3 } })
    typing('one-text'); typing(OTHER)
    expect(screen.getAllByText('Someone is typing...')).toHaveLength(2)
    channel().broadcast('card_sync', { action: 'insert', draft_id: 'one-text', card: { id: 'n1', retro_id: RETRO_A, column_name: 'Start', content: '' } })
    expect(screen.getAllByText('Someone is typing...')).toHaveLength(1)
    channel().broadcast('card_sync', { action: 'insert', card: card('n2', { author_id: OTHER, content: '' }) })
    expect(screen.queryByText('Someone is typing...')).toBeNull()
    expect(JSON.stringify(store().cards)).not.toContain(OTHER)
  })
})
