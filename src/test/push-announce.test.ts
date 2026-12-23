// @vitest-environment node
/** From createRetro() to the push services. Only the database and web-push are replaced. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sendTestNotification } from '@/app/actions/notifications'
import { createRetro } from '@/app/actions/retro'
import { pushConfig, pushConfigProblems } from '@/lib/push/config'
import { retroStartedMessage } from '@/lib/push/retro-started'
import { sendPush } from '@/lib/push/send'

const USER = '00000000-0000-4000-8000-000000000001'
const TEAM = '00000000-0000-4000-8000-000000000010'
const RETRO = '3f2b9c1a-0000-4000-8000-000000000001'
const h = vi.hoisted(() => ({
  send: vi.fn(), rpc: vi.fn(), insert: vi.fn(), existing: vi.fn(), user: { id: '' } as { id: string } | null,
  later: [] as (() => Promise<void>)[], order: [] as string[],
}))

vi.mock('web-push', () => ({ sendNotification: h.send }))
vi.mock('next/server', () => ({ after: (work: () => Promise<void>) => { h.later.push(work) } }))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next/navigation', () => ({ redirect: (to: string) => { h.order.push(`redirect ${to}`); throw new Error('NEXT_REDIRECT') } }))
vi.mock('@/lib/supabase/server', () => ({
  createClient: async () => ({
    auth: { getUser: async () => ({ data: { user: h.user } }) },
    rpc: h.rpc,
    from: (table: string) => {
      const query = { eq: () => query, select: () => query, maybeSingle: async () => ({ data: h.existing() }) }
      return {
        ...query,
        insert: (values: { id?: string }) => {
          h.order.push(`insert ${table}`)
          const result = h.insert(table, values)
          return { select: () => ({ single: async () => result }), then: (ok: (v: unknown) => void) => ok(result) }
        },
      }
    },
  }),
}))

const device = (n: number, endpoint = `https://fcm.googleapis.com/fcm/send/SYNTH-${n}`) => ({ id: `d${n}`, endpoint, p256dh: 'p'.repeat(87), auth: 'a'.repeat(22) })
const announcement = (devices = [device(1)]) => ({ retro: 'Sprint 24 Retrospective', team: 'Falcon', creator: 'Abdullah', devices })
const answers = (statusCode: number) => Object.assign(new Error('Received unexpected response code'), { statusCode, endpoint: 'https://fcm.googleapis.com/fcm/send/SYNTH', body: 'SYNTH' })
const form = (extra: Record<string, string> = {}) => {
  const data = new FormData()
  for (const [k, v] of Object.entries({ name: 'Sprint 24 Retrospective', teamId: TEAM, templateType: 'start-stop-continue', ...extra })) data.set(k, v)
  return data
}
const create = async (extra?: Record<string, string>) => {
  const result = await createRetro(form(extra)).catch((e: Error) => e.message)
  for (const work of h.later.splice(0)) await work()
  return result
}
const rpcs = () => h.rpc.mock.calls.map(([name]) => name)
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 200 })
  for (const mock of [h.send, h.rpc, h.insert, h.existing]) mock.mockReset()
  h.user = { id: USER }
  h.later.length = h.order.length = 0
  h.insert.mockImplementation((table: string, values: { id?: string }) => (table === 'retros' ? { data: { id: values.id ?? RETRO }, error: null } : { error: null }))
  h.rpc.mockImplementation(async (name: string) => ({ data: name === 'claim_retro_notification' ? announcement() : null, error: null }))
  h.send.mockResolvedValue({ statusCode: 201 })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.stubEnv('VAPID_PUBLIC_KEY', 'B'.repeat(87))
  vi.stubEnv('VAPID_PRIVATE_KEY', 'v'.repeat(43))
  vi.stubEnv('VAPID_SUBJECT', 'https://www.example.test')
  vi.stubEnv('PUSH_SENDER_SECRET', 'SYNTHsecret'.repeat(4))
})
afterEach(() => {
  // Whatever went wrong: no address, key or secret in the log.
  expect(JSON.stringify(warn.mock.calls)).not.toContain('SYNTH')
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('creating a retro', () => {
  it('announces it after the answer, with what the database says', async () => {
    expect(await create()).toBe('NEXT_REDIRECT')
    expect(h.order).toEqual(['insert retros', 'insert retro_participants', `redirect /retro/${RETRO}/lobby`])
    expect(h.rpc).toHaveBeenCalledWith('claim_retro_notification', { p_secret: 'SYNTHsecret'.repeat(4), p_retro_id: RETRO })
    const [subscription, payload, options] = h.send.mock.calls[0]
    expect(subscription.endpoint).toBe(device(1).endpoint)
    expect(JSON.parse(payload)).toEqual({
      title: 'A new retrospective has started!', body: 'Abdullah started Sprint 24 Retrospective in Falcon.', url: `/retro/${RETRO}`, tag: `retro-${RETRO}`,
    })
    expect(options).toMatchObject({ TTL: 900, topic: expect.stringMatching(/^[0-9a-f]{32}$/), timeout: 8000 })
    // Unlike the message, the topic is not encrypted.
    expect(options.topic).not.toBe(RETRO.replace(/-/g, ''))
  })

  it.each([
    ['the database refuses', () => h.rpc.mockResolvedValue({ data: null, error: { code: 'PGRST202', message: 'SYNTH' } })],
    ['the database cannot be reached', () => h.rpc.mockRejectedValue(new Error('SYNTH'))],
    ['the push service is down', () => h.send.mockRejectedValue(answers(503))],
    ['the push service never answers', () => h.send.mockRejectedValue(new Error('Socket timeout SYNTH'))],
    ['the library fails', () => h.send.mockImplementation(() => { throw new Error('SYNTH') })],
  ])('succeeds when %s', async (_what, breakIt) => {
    breakIt()
    expect(await create()).toBe('NEXT_REDIRECT')
    expect(h.order.at(-1)).toBe(`redirect /retro/${RETRO}/lobby`)
    expect(warn).toHaveBeenCalled()
  })

  it('announces nothing when it fails', async () => {
    h.insert.mockReturnValue({ data: null, error: { code: '42501', message: 'no' } })
    expect(await create()).toEqual({ error: 'no' })
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('announces nothing where notifications are not set up', async () => {
    vi.stubEnv('PUSH_SENDER_SECRET', '')
    expect(await create()).toBe('NEXT_REDIRECT')
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it('sends nothing when it was announced before, or nobody is to be told', async () => {
    h.rpc.mockResolvedValueOnce({ data: null, error: null }).mockResolvedValueOnce({ data: announcement([]), error: null })
    await create()
    await create()
    expect(h.send).not.toHaveBeenCalled()
  })

  it('a repeated request leads to the retro that is there, not to a second one', async () => {
    const requestId = '3f2b9c1a-0000-4000-8000-00000000000f'
    h.insert.mockReturnValue({ data: null, error: { code: '23505', message: 'duplicate key' } })
    h.existing.mockReturnValue({ id: requestId })
    expect(await create({ requestId })).toBe('NEXT_REDIRECT')
    expect(h.order).toEqual(['insert retros', `redirect /retro/${requestId}`])
    // Of somebody else: the ordinary error.
    h.existing.mockReturnValue(null)
    expect(await create({ requestId })).toEqual({ error: 'duplicate key' })
  })
})

describe('sending', () => {
  const send = (devices = [device(1)]) => sendPush(pushConfig()!, devices, retroStartedMessage(RETRO, announcement()))

  it.each([404, 410])('%i: the browser is gone, and is removed', async (status) => {
    h.rpc.mockResolvedValueOnce({ data: announcement([device(1), device(2)]), error: null })
    h.send.mockRejectedValueOnce(answers(status))
    await create()
    expect(h.send).toHaveBeenCalledTimes(2)
    expect(h.rpc).toHaveBeenLastCalledWith('drop_push_subscriptions', { p_secret: expect.any(String), p_ids: ['d1'] })
  })

  it.each([429, 500, 503])('%i: tries once more', async (status) => {
    h.send.mockRejectedValueOnce(answers(status))
    expect(await send()).toEqual({ sent: 1, gone: [], failed: {} })
    expect(h.send.mock.calls[0][2].topic).toBe(h.send.mock.calls[1][2].topic)
  })

  it.each([400, 401, 403, 413])('%i: does not repeat it, and keeps the browser', async (status) => {
    h.send.mockRejectedValue(answers(status))
    expect(await send()).toEqual({ sent: 0, gone: [], failed: { [status]: 1 } })
    expect(h.send).toHaveBeenCalledTimes(1)
  })

  it('one failing browser does not keep the others from hearing', async () => {
    h.send.mockImplementation(async ({ endpoint }) => { if (endpoint.endsWith('-3')) throw answers(410) })
    expect(await send(Array.from({ length: 45 }, (_, n) => device(n)))).toEqual({ sent: 44, gone: ['d3'], failed: {} })
  })

  it('never contacts an address that is not a push service', async () => {
    expect(await send([device(1, 'https://169.254.169.254/latest'), device(2, 'http://localhost/x')])).toEqual({ sent: 0, gone: [], failed: { address: 2 } })
    expect(h.send).not.toHaveBeenCalled()
  })
})

describe('the text', () => {
  const body = (names: Partial<ReturnType<typeof announcement>>) => retroStartedMessage(RETRO, { ...announcement(), ...names }).body
  it('has no name to show: says teammate, never an email address', () => {
    expect(body({ creator: null as never })).toBe('A teammate started Sprint 24 Retrospective in Falcon.')
  })
  it('is one short line, whatever the names contain', () => {
    expect(body({ retro: 'a\u202Eb\n\n  c', creator: 'Ayşe 👩‍💻' })).toBe('Ayşe 👩‍💻 started a b c in Falcon.')
    expect(body({ retro: 'x'.repeat(200) })).toContain(`${'x'.repeat(79)}…`)
  })
})

describe('a test notification', () => {
  const endpoint = device(1).endpoint
  const claim = (data: object) => h.rpc.mockImplementation(async (name: string) => ({ data: name === 'claim_test_notification' ? data : null, error: null }))

  it('goes to the browser the database found for the caller', async () => {
    claim({ status: 'ready', device: device(1) })
    expect(await sendTestNotification(endpoint)).toEqual({})
    expect(JSON.parse(h.send.mock.calls[0][1])).toMatchObject({ url: '/settings', test: true })
  })

  it.each([
    ['too often', { status: 'wait' }, /wait a few seconds/], ['not theirs', { status: 'missing' }, /not subscribed/],
  ])('%s: sends nothing', async (_what, answer, message) => {
    claim(answer)
    expect((await sendTestNotification(endpoint)).error).toMatch(message)
    expect(h.send).not.toHaveBeenCalled()
  })

  it('a browser that is gone is removed', async () => {
    claim({ status: 'ready', device: device(1) })
    h.send.mockRejectedValue(answers(410))
    expect((await sendTestNotification(endpoint)).error).toMatch(/not subscribed/)
    expect(rpcs()).toEqual(['claim_test_notification', 'drop_push_subscriptions'])
  })

  it('needs a login and a push service', async () => {
    expect((await sendTestNotification('https://localhost/')).error).toBeTruthy()
    h.user = null
    expect(await sendTestNotification(endpoint)).toEqual({ error: 'Not authenticated' })
    expect(h.rpc).not.toHaveBeenCalled()
  })
})

it.each([
  ['VAPID_PUBLIC_KEY', 'short'], ['VAPID_PRIVATE_KEY', ''], ['VAPID_SUBJECT', 'http://localhost'], ['PUSH_SENDER_SECRET', 'short'],
])('is off when %s is "%s", and names only the variable', (name, value) => {
  vi.stubEnv(name, value)
  expect(pushConfig()).toBeNull()
  expect(pushConfigProblems()).toEqual([name])
})
