/**
 * PR 5 (RN-008): measurements and budgets for the realtime hook's polling.
 *
 * The real useRetroRealtime, retro store and heartbeat run against a fake
 * Supabase transport that answers at once from synthetic boards and counts
 * every request, row and payload byte. Time is fake: each scenario runs for 10
 * simulated minutes, the same scenarios as the phase 1 baseline (before: the
 * fixed 5 s poll read all six tables, 720 reads per 10 minutes on the small
 * board; see task/pr5-baseline.json). Requests made at mount or right after a
 * trigger (reconnect, foreground, online) are counted apart from steady-state
 * polling. Set RETRO_BENCH_OUT to a file path to write the measurements as JSON.
 */
import { act, renderHook } from '@testing-library/react'
import { writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRetroRealtime } from '@/hooks/use-retro-realtime'
import { useEngagementStore } from '@/lib/engagement/store'
import { useRetroStore } from '@/lib/store/retro-store'
import { asBoardCard } from './helpers/board-cards'

type Row = Record<string, unknown>

const h = vi.hoisted(() => ({ client: null as unknown }))
vi.mock('@/lib/supabase/client', () => ({ createClient: () => h.client }))
vi.mock('@/app/actions/retro', () => ({ autoTransferModerator: vi.fn() }))

const RETRO = '00000000-0000-4000-8000-0000000000aa'
const ME = '00000000-0000-4000-8000-000000000001'
const AT = '2026-01-01T00:00:00Z'
const MINUTE = 60_000
const DURATION = 10 * MINUTE
const STEP = 1_000

// ---------------------------------------------------------------- transport

type Request = { table: string; at: number; head: boolean; rows: number; bytes: number; columns?: string }

class FakeChannel {
  handlers: { type: string; filter: Record<string, string>; cb: (p: unknown) => void }[] = []
  status: ((s: string) => void) | null = null
  on(type: string, filter: Record<string, string>, cb: (p: unknown) => void) {
    this.handlers.push({ type, filter, cb })
    return this
  }
  subscribe(cb: (s: string) => void) {
    this.status = cb
    cb('SUBSCRIBED')
    return this
  }
  track = vi.fn(async () => 'ok')
  send = vi.fn(async () => 'ok')
  presenceState() {
    return {}
  }
}

class FakeSupabase {
  db: Record<string, Row[]> = {}
  rowCap = 1000
  requests: Request[] = []
  /** The rocket's step (089). Undefined: this database has no such column. */
  step: number | null | undefined
  playful: object | null = null
  rpcs: { name: string; at: number }[] = []
  channels: FakeChannel[] = []
  auth = { getUser: vi.fn(async () => ({ data: { user: { id: ME } } })) }
  channel() {
    const c = new FakeChannel()
    this.channels.push(c)
    return c
  }
  removeChannel = vi.fn(async () => 'ok')
  rpc = vi.fn((name: string, args?: { p_retro_id: string }, options?: { count?: string; head?: boolean }) => {
    if (name.startsWith('board_cards')) return new FakeQuery(this, 'retro_cards', asBoardCard(ME, this.db.retros)).select('*', options).eq('retro_id', args!.p_retro_id)
    this.rpcs.push({ name, at: Date.now() })
    return Promise.resolve({ data: name === 'playful_state' ? this.playful : null, error: null })
  })
  from(table: string) {
    return new FakeQuery(this, table)
  }
}

class FakeQuery implements PromiseLike<unknown> {
  private filters: ((r: Row) => boolean)[] = []
  private single_ = false
  private head = false
  private counted = false
  private orderBy: string | null = null
  private max = Infinity
  constructor(private s: FakeSupabase, private table: string, private view = (r: Row) => r) {}
  private columns = '*'
  select(cols = '*', opts?: { count?: string; head?: boolean }) {
    this.columns = cols
    this.counted = !!opts?.count
    this.head = !!opts?.head
    return this
  }
  eq(c: string, v: unknown) { this.filters.push((r) => r[c] === v); return this }
  gt(c: string, v: unknown) { this.filters.push((r) => String(r[c]) > String(v)); return this }
  order(c: string) { this.orderBy = c; return this }
  limit(n: number) { this.max = n; return this }
  abortSignal() { return this }
  single() { this.single_ = true; return this }
  maybeSingle() { this.single_ = true; return this }
  then<A, B>(ok?: ((v: unknown) => A | PromiseLike<A>) | null, fail?: ((e: unknown) => B | PromiseLike<B>) | null) {
    const matching = (this.s.db[this.table] ?? []).filter((r) => this.filters.every((f) => f(r)))
    if (this.orderBy) {
      const k = this.orderBy
      matching.sort((a, b) => (String(a[k]) < String(b[k]) ? -1 : 1))
    }
    const rows = matching.slice(0, Math.min(this.max, this.s.rowCap)).map(this.view)
    const withStep = this.columns.includes('build_step')
    const missing = withStep && this.s.step === undefined
    if (withStep) rows.forEach((r, i) => { rows[i] = { ...r, build_step: this.s.step } })
    const data = this.head || missing ? null : this.single_ ? rows[0] ?? null : rows
    const result = { data, error: missing ? { code: '42703' } : null, count: this.counted ? matching.length : null }
    this.s.requests.push({
      table: this.table,
      ...(withStep ? { columns: this.columns } : {}),
      at: Date.now(),
      head: this.head,
      rows: this.head ? 0 : this.single_ ? (rows[0] ? 1 : 0) : rows.length,
      bytes: JSON.stringify(data ?? '').length,
    })
    return Promise.resolve(result).then(ok, fail)
  }
}

// ---------------------------------------------------------------- boards

type Size = { participants: number; cards: number; groups: number; votes: number; actionItems: number }
const SMALL: Size = { participants: 6, cards: 12, groups: 4, votes: 18, actionItems: 3 }
const LARGE: Size = { participants: 40, cards: 2_500, groups: 150, votes: 800, actionItems: 40 }

const pad = (n: number) => String(n).padStart(12, '0')
const uuid = (kind: number, n: number) => `00000000-0000-4000-${8000 + kind}-${pad(n)}`

function board(size: Size, phase: string) {
  const users = Array.from({ length: size.participants }, (_, i) => (i === 0 ? ME : uuid(1, i)))
  const participants = users.map((u, i) => ({
    id: uuid(2, i), retro_id: RETRO, user_id: u, joined_at: AT, online: true,
    users: { id: u, full_name: `Participant ${i}`, avatar_url: null, email: `p${i}@example.test` },
  }))
  const groups = Array.from({ length: size.groups }, (_, i) => ({ id: uuid(3, i), retro_id: RETRO, name: `Group ${i}`, created_at: AT }))
  const cards = Array.from({ length: size.cards }, (_, i) => ({
    id: uuid(4, i), retro_id: RETRO, author_id: users[i % users.length], participant_id: null,
    content: `Synthetic card ${i} with a sentence of typical length for a retro`, column_name: ['Start', 'Stop', 'Continue'][i % 3],
    group_id: size.groups && i % 2 ? groups[i % size.groups].id : null, author_revealed: false, created_at: AT,
  }))
  const votes = Array.from({ length: size.votes }, (_, i) => ({ id: uuid(5, i), retro_id: RETRO, card_id: cards[i % cards.length].id, participant_id: participants[i % participants.length].id, created_at: AT }))
  const actionItems = Array.from({ length: size.actionItems }, (_, i) => ({
    id: uuid(6, i), retro_id: RETRO, card_id: null, title: `Action ${i}`, assignee_id: null, status: 'open',
    due_date: null, created_at: AT,
  }))
  const retro = {
    id: RETRO, team_id: 'team-1', name: 'Synthetic retro', template_type: 'start-stop-continue', config: {},
    phase, created_by: ME, moderator_id: ME, created_at: AT, current_discussion_card_id: null,
    archived_at: phase === 'summary' ? AT : null, phase_started_at: AT,
  }
  return { retros: [retro], retro_participants: participants, retro_groups: groups, retro_cards: cards, retro_votes: votes, action_items: actionItems }
}

// ---------------------------------------------------------------- harness

let server: FakeSupabase
let visibility: DocumentVisibilityState = 'visible'
let networkOnline = true

function setVisibility(v: DocumentVisibilityState) {
  visibility = v
  document.dispatchEvent(new Event('visibilitychange'))
}
function setOnline(v: boolean) {
  networkOnline = v
  window.dispatchEvent(new Event(v ? 'online' : 'offline'))
}

beforeEach(() => {
  vi.useFakeTimers()
  server = new FakeSupabase()
  h.client = server
  visibility = 'visible'
  networkOnline = true
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibility === 'hidden' })
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => networkOnline })
  Object.defineProperty(navigator, 'sendBeacon', { value: vi.fn(() => true), configurable: true })
  useRetroStore.getState().reset()
})

afterEach(() => {
  vi.useRealTimers()
  useRetroStore.getState().reset()
})

type Control = {
  /** Runs `fn` at `ms` after mount; a trigger's polls count as event-triggered. */
  at: (ms: number, fn: () => void, trigger?: boolean) => void
  channel: () => FakeChannel
}
type Scenario = { size?: Size; phase?: string; archived?: boolean; script?: (ctl: Control) => void }
type Poll = { at: number; scope: 'full' | 'retro'; reads: number; kind: 'initial' | 'triggered' | 'steady' }

/** Mounts the hook as a whole-store subscriber (as RetroInitializer is) and runs 10 minutes. */
async function run({ size = SMALL, phase = 'write', archived = false, script }: Scenario) {
  const data = board(size, phase)
  if (archived) data.retros[0].archived_at = AT
  server.db = structuredClone(data) as unknown as Record<string, Row[]>
  useRetroStore.setState({
    retro: structuredClone(data.retros[0]) as never,
    participants: structuredClone(data.retro_participants) as never,
    cards: structuredClone(data.retro_cards) as never,
    groups: structuredClone(data.retro_groups) as never,
    votes: structuredClone(data.retro_votes) as never,
    actionItems: structuredClone(data.action_items) as never,
  })

  let renders = 0
  let writes = 0
  const unsubscribe = useRetroStore.subscribe(() => { writes++ })
  const start = Date.now()
  const timeline: { at: number; fn: () => void; trigger: boolean }[] = []
  const triggers: number[] = []
  const hook = renderHook(() => {
    renders++
    useRetroRealtime(RETRO, ME)
  })
  // The catch-up reconciliation on the first subscription (initial hydration).
  await act(async () => { await vi.advanceTimersByTimeAsync(0) })
  script?.({ at: (ms, fn, trigger = false) => timeline.push({ at: start + ms, fn, trigger }), channel: () => server.channels.at(-1)! })
  timeline.sort((a, b) => a.at - b.at)

  renders = 0
  writes = 0
  for (let t = 0; t < DURATION; t += STEP) {
    while (timeline.length && timeline[0].at <= Date.now()) {
      const { fn, trigger } = timeline.shift()!
      if (trigger) triggers.push(Date.now())
      act(() => { fn() }) // never hand act a promise (the status callback is async)
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(STEP) })
  }
  unsubscribe() // the unmount's own reset is not part of the measurement
  hook.unmount()

  // Group reads into polls: the fake answers at once, so one poll's reads
  // share a timestamp. A full reconciliation reads the participants.
  const polls: Poll[] = []
  server.requests.forEach((r) => {
    const last = polls.at(-1)
    if (last && last.at === r.at) {
      last.reads++
      if (r.table === 'retro_participants') last.scope = 'full'
      return
    }
    polls.push({
      at: r.at,
      scope: r.table === 'retro_participants' ? 'full' : 'retro',
      reads: 1,
      kind: r.at === start ? 'initial' : triggers.includes(r.at) ? 'triggered' : 'steady',
    })
  })
  const steadyAt = new Set(polls.filter((p) => p.kind === 'steady').map((p) => p.at))
  const steady = server.requests.filter((r) => steadyAt.has(r.at))
  const byTable: Record<string, number> = {}
  const kilobytesByTable: Record<string, number> = {}
  steady.forEach((r) => {
    const key = r.table + (r.head ? ' (count)' : '')
    byTable[key] = (byTable[key] ?? 0) + 1
    kilobytesByTable[r.table] = (kilobytesByTable[r.table] ?? 0) + r.bytes / 1024
  })
  Object.keys(kilobytesByTable).forEach((k) => { kilobytesByTable[k] = Math.round(kilobytesByTable[k]) })
  const count = (kind: Poll['kind'], scope?: Poll['scope']) =>
    polls.filter((p) => p.kind === kind && (!scope || p.scope === scope))
  return {
    steady: {
      reads: steady.length,
      fullPolls: count('steady', 'full').length,
      retroChecks: count('steady', 'retro').length,
      byTable,
      kilobytes: Math.round(steady.reduce((n, r) => n + r.bytes, 0) / 1024),
      kilobytesByTable,
      rowsRead: steady.reduce((n, r) => n + r.rows, 0),
    },
    initialReads: count('initial').reduce((n, p) => n + p.reads, 0),
    triggeredReads: count('triggered').reduce((n, p) => n + p.reads, 0),
    heartbeats: server.rpcs.filter((r) => r.name === 'touch_participant').length,
    storeWrites: writes,
    rendersOfWholeStoreSubscriber: renders,
    recoveryLatencyMs: triggers.map((t) => (polls.find((p) => p.at >= t && p.scope === 'full')?.at ?? Infinity) - t),
  }
}

const results: Record<string, unknown> = {}
const record = <T,>(name: string, value: T) => {
  results[name] = value
  return value
}

afterAll(() => {
  if (process.env.RETRO_BENCH_OUT) writeFileSync(process.env.RETRO_BENCH_OUT, JSON.stringify(results, null, 2))
})

// 10 minutes of heartbeats: one on mount, two early follow-ups, one every 20 s.
const HEARTBEATS = 1 + 2 + 30

// Phase 1 baseline (fixed 5 s, six tables): reads per 10 minutes.
const BEFORE = { small: 720, large: 1080 }
const reduction = (after: number, before: number) => 1 - after / before

// ---------------------------------------------------------------- budgets

describe('healthy visible tab, 10 minutes', () => {
  it.each(['lobby', 'write', 'group', 'vote', 'discuss', 'review'])('phase %s, small board', async (phase) => {
    const r = record(`healthy ${phase} small`, await run({ phase }))
    expect(r.steady.fullPolls).toBe(30) // every 20 s
    expect(r.steady.retroChecks).toBe(30) // every 20 s, between them
    expect(r.steady.reads).toBe(30 * 6 + 30)
    expect(reduction(r.steady.reads, BEFORE.small)).toBeGreaterThanOrEqual(0.7)
    expect(r.initialReads).toBe(6) // one catch-up on the first subscription
    expect(r.heartbeats).toBe(HEARTBEATS) // unchanged by the schedule
    expect(r.storeWrites).toBe(0) // unchanged data: nothing written
    expect(r.rendersOfWholeStoreSubscriber).toBe(0)
  })

  it('large board (2,500 cards, 1,000-row cap)', async () => {
    const r = record('healthy write large', await run({ size: LARGE }))
    expect(r.steady.fullPolls).toBe(30)
    expect(r.steady.byTable).toEqual({
      retros: 60, retro_participants: 30, retro_groups: 30, retro_cards: 90, 'retro_cards (count)': 30,
      retro_votes: 30, action_items: 30,
    })
    expect(reduction(r.steady.reads, BEFORE.large)).toBeGreaterThanOrEqual(0.7)
    expect(r.storeWrites).toBe(0)
    expect(r.rendersOfWholeStoreSubscriber).toBe(0)
  })
})

describe('the rocket', () => {
  const steps = () => server.requests.filter((r) => r.columns)
  it('comes with the row of the retro within 10 s, without a request more and without a change of the retro', async () => {
    server.step = 0
    server.playful = { offers: ['build', 'polls'], polls: [], build: 0 }
    const seen: number[] = []
    let kept: object | null = null
    const r = await run({ script: ({ at }) => {
      useEngagementStore.subscribe((s, p) => { if (s.build !== p.build && s.build) seen.push(Date.now()) })
      at(61_000, () => { server.step = 1; server.playful = { offers: ['build', 'polls'], polls: [], build: 1 } })
      at(100_000, () => { kept = useRetroStore.getState().retro })
      at(195_000, () => { server.step = 4; server.playful = { offers: ['build', 'polls'], polls: [], build: 4 } })
    } })
    const start = server.requests[0].at
    expect(seen.map((t) => t - start)).toEqual([70_000, 200_000])
    expect([r.steady.fullPolls, r.steady.retroChecks, r.steady.reads]).toEqual([30, 30, 30 * 6 + 30])
    expect(r.storeWrites).toBe(0)
    expect(steps()).toHaveLength(20) // no longer asked for once it has lifted off
    expect(kept).toMatchObject({ id: RETRO })
    expect(kept).not.toHaveProperty('build_step')
  })
  it('is not asked for where there is none', async () => {
    server.playful = { offers: ['build', 'polls'], polls: [], build: null }
    await run({})
    expect(steps()).toEqual([])
  })
  it('a database that has lost the column costs one read more, once', async () => {
    server.playful = { offers: ['build', 'polls'], polls: [], build: 0 }
    const r = await run({})
    expect(steps()).toHaveLength(1)
    expect(r.steady.reads).toBe(30 * 6 + 30 + 1)
    expect(r.steady.byTable.retros).toBe(61)
  })
})

describe('hidden, summary and archived: full reconciliation every 60 s', () => {
  it.each([
    ['hidden', { script: (c: Control) => c.at(0, () => setVisibility('hidden')) }],
    ['summary', { phase: 'summary' }],
    ['archived', { phase: 'discuss', archived: true }],
  ] as const)('%s', async (name, scenario) => {
    const r = record(name, await run(scenario as Scenario))
    expect(r.steady.fullPolls).toBe(10)
    expect(r.steady.retroChecks).toBe(0)
    expect(reduction(r.steady.reads, BEFORE.small)).toBeGreaterThanOrEqual(0.9)
    expect(r.heartbeats).toBe(HEARTBEATS)
    expect(r.rendersOfWholeStoreSubscriber).toBe(0)
  })
})

describe('connection changes', () => {
  it('disconnected for 10 minutes: everything every 5 s, as before', async () => {
    const r = record('disconnected', await run({ script: (c) => c.at(0, () => c.channel().status!('CHANNEL_ERROR')) }))
    expect(r.steady.fullPolls).toBe(120)
    expect(r.steady.reads).toBe(BEFORE.small)
    expect(r.heartbeats).toBe(HEARTBEATS)
    expect(r.rendersOfWholeStoreSubscriber).toBe(0)
  })

  it('reconnect after 2 minutes down: one catch-up at once', async () => {
    const r = record('reconnect', await run({
      script: (c) => {
        c.at(1 * MINUTE + 2_000, () => c.channel().status!('CHANNEL_ERROR'))
        c.at(3 * MINUTE + 2_000, () => c.channel().status!('SUBSCRIBED'), true)
      },
    }))
    expect(r.recoveryLatencyMs).toEqual([0])
    expect(r.triggeredReads).toBe(6)
  })

  it('back in the foreground after 5 minutes hidden: one catch-up at once', async () => {
    const r = record('foreground', await run({
      script: (c) => {
        c.at(1 * MINUTE + 2_000, () => setVisibility('hidden'))
        c.at(6 * MINUTE + 2_000, () => setVisibility('visible'), true)
      },
    }))
    expect(r.recoveryLatencyMs).toEqual([0])
    expect(r.triggeredReads).toBe(6)
  })

  it('offline for 5 minutes: no polling, heartbeat unchanged, one catch-up when back', async () => {
    const r = record('offline', await run({
      script: (c) => {
        c.at(1 * MINUTE + 2_000, () => setOnline(false))
        c.at(6 * MINUTE + 2_000, () => setOnline(true), true)
      },
    }))
    expect(r.recoveryLatencyMs).toEqual([0])
    expect(r.heartbeats).toBe(HEARTBEATS) // the heartbeat is not part of the schedule
    expect(r.steady.fullPolls).toBeLessThan(30) // nothing for the 5 offline minutes
  })
})
