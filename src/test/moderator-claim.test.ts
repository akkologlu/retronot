/** CR-03: when a claim is sent, how often, and never two at a time. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createModeratorClaim } from '@/lib/realtime/moderator-claim'

const MINUTE = 60_000
let absent: string | null
let sent: number[]
let answer: () => Promise<{ error?: string }>
let claim: ReturnType<typeof createModeratorClaim>
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
const change = (moderator: string | null) => { absent = moderator; claim.update() }
/** Seconds between the requests, the first counted from the start. */
const gaps = () => sent.map((at, i) => (at - (sent[i - 1] ?? 0)) / 1000)

beforeEach(() => {
  vi.useFakeTimers({ now: 0 })
  absent = null
  sent = []
  answer = async () => ({})
  claim = createModeratorClaim(() => absent, () => { sent.push(Date.now()); return answer() })
})
afterEach(() => { claim.stop(); vi.useRealTimers() })

it('one request after 10 seconds, and none after it was accepted', async () => {
  change('m')
  await wait(9_999)
  expect(sent).toEqual([])
  await wait(10 * MINUTE)
  expect(gaps()).toEqual([10])
})

it('repeated updates neither delay nor multiply the request', async () => {
  change('m')
  for (let i = 0; i < 100; i++) { await wait(100); claim.update() }
  expect(gaps()).toEqual([10])
})

describe('failures', () => {
  it.each<[string, () => Promise<{ error?: string }>]>([
    ['refused for another reason', async () => ({ error: 'Not authorized' })],
    ['rejected', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('%s: 5, 10, 20, 40 seconds, then once a minute', async (_name, fails) => {
    answer = fails
    change('m')
    await wait(6 * MINUTE)
    expect(gaps()).toEqual([10, 5, 10, 20, 40, 60, 60, 60, 60])
  })
  it('the moderator’s heartbeat is still young: every 20 seconds, long enough for it to expire, then once a minute', async () => {
    answer = async () => ({ error: 'A moderator is already active' })
    change('m')
    await wait(5 * MINUTE)
    expect(gaps()).toEqual([10, 20, 20, 20, 20, 20, 60, 60, 60])
    expect(sent[5]).toBeGreaterThan(90_000)
  })
  it('a request without an answer is given up after 30 seconds; before that there is no second one', async () => {
    answer = () => new Promise(() => {})
    change('m')
    await wait(39_999 + 5_000)
    expect(gaps()).toEqual([10])
    await wait(1)
    expect(gaps()).toEqual([10, 35])
  })
})

describe('an absence that ends', () => {
  it.each([['before the request', 5_000], ['between two attempts', 12_000]])('%s: nothing more is sent', async (_name, at) => {
    answer = async () => ({ error: 'x' })
    change('m')
    await wait(at)
    const before = sent.length
    change(null)
    await wait(10 * MINUTE)
    expect(sent).toHaveLength(before)
  })
  it('without an update being called: checked again right before sending', async () => {
    change('m')
    absent = null
    await wait(MINUTE)
    expect(sent).toEqual([])
  })
  it('CR-08: another moderator is absent instead when the timer fires: 10 seconds of their own first', async () => {
    change('m')
    await wait(9_999)
    absent = 'n' // nobody called update()
    await wait(1)
    expect(sent).toEqual([])
    await wait(9_999)
    expect(sent).toEqual([])
    await wait(1)
    expect(gaps()).toEqual([20])
  })
  it('CR-08: the same at a retry', async () => {
    answer = async () => ({ error: 'x' })
    change('m')
    await wait(14_999)
    absent = 'n'
    await wait(1 + 9_999)
    expect(gaps()).toEqual([10])
    await wait(1)
    expect(gaps()).toEqual([10, 15])
  })
  it('while the request is out: its late failure starts no retry', async () => {
    let fail: (v: { error: string }) => void = () => {}
    answer = () => new Promise((resolve) => { fail = resolve })
    change('m')
    await wait(11_000)
    change(null)
    fail({ error: 'x' })
    await wait(10 * MINUTE)
    expect(gaps()).toEqual([10])
  })
  it('a new absence during that request waits for its answer, then sends its own', async () => {
    let settle: (v: { error?: string }) => void = () => {}
    answer = () => new Promise((resolve) => { settle = resolve })
    change('m')
    await wait(10_000)
    change('n')
    await wait(15_000)
    expect(gaps()).toEqual([10]) // due after 10 s, but the first one is still out
    settle({})
    await wait(0)
    expect(gaps()).toEqual([10, 15])
  })
  it('the failure of an earlier request does not hurry the claim of a new absence', async () => {
    let fail: (v: { error: string }) => void = () => {}
    answer = () => new Promise((resolve) => { fail = resolve })
    change('m')
    await wait(10_000)
    change('n')
    fail({ error: 'x' })
    await wait(9_999)
    expect(gaps()).toEqual([10])
    await wait(1)
    expect(gaps()).toEqual([10, 10])
  })
  it('stop() ends everything', async () => {
    change('m')
    claim.stop()
    await wait(10 * MINUTE)
    expect(sent).toEqual([])
  })
})
