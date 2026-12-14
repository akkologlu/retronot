// @vitest-environment node
/** createClient() from server.ts, used by actions, route handlers and Server Components. */
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies'
import { RequestCookiesAdapter } from 'next/dist/server/web/spec-extension/adapters/request-cookies'
import { stringFromBase64URL, stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as authCallback } from '@/app/auth/callback/route'
import { createClient } from '@/lib/supabase/server'
import { captureConsole, cookiesFor, KEY, session, stubAuthServer, SUPABASE_URL } from './helpers/supabase-session'

type Write = { name: string; value: string; maxAge?: number }
const jar = new Map<string, string>()
const maxAges = new Map<string, number | undefined>()
const writableStore = {
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  // Next.js accepts both (name, value, options) and ({ name, value, ...options }).
  set: (name: string | Write, value = '', options?: { maxAge?: number }) => {
    const write = typeof name === 'string' ? { name, value, maxAge: options?.maxAge } : name
    jar.set(write.name, write.value)
    maxAges.set(write.name, write.maxAge)
  },
}
/** The cookie store of one request: it reads a snapshot and collects that response's writes. */
const requestStore = (snapshot: { name: string; value: string }[], writes: Write[]) => ({
  getAll: () => snapshot,
  set: (name: string, value: string, options?: { maxAge?: number }) =>
    void writes.push({ name, value, maxAge: options?.maxAge }),
})
let store: unknown = writableStore

vi.mock('next/headers', () => ({ cookies: async () => store }))

const stored = () => [...jar].filter(([, value]) => value !== '').map(([name]) => name).sort()
/** Decodes a single-cookie value written with the SSR package's base64url encoding. */
const readStored = (name: string): unknown =>
  JSON.parse(stringFromBase64URL(jar.get(name)!.slice('base64-'.length)))
const tokenRequest = (fetchMock: ReturnType<typeof stubAuthServer>) =>
  JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body)) as { code_verifier?: string }

const FIXED_VERIFIER = `${KEY}-code-verifier`
const FLOW_INDEX = `${KEY}-flows-code-verifier`
const FLOW_SLOT = new RegExp(`^${KEY}-flow-[A-Za-z0-9_-]{8,64}-code-verifier$`)
const SESSION_CHUNK = new RegExp(`^${KEY}(\\.\\d+)?$`)
const seed = (cookies: { name: string; value: string }[]) =>
  cookies.forEach(({ name, value }) => jar.set(name, value))

let logs: () => string

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key')
  logs = captureConsole()
  jar.clear()
  maxAges.clear()
  store = writableStore
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('server client', () => {
  it('stores every chunk on email and password sign-in', async () => {
    stubAuthServer(session({ padding: 9000, tag: 'new' }))
    const supabase = await createClient()

    const { error } = await supabase.auth.signInWithPassword({
      email: 'synthetic@example.test',
      password: 'synthetic-password',
    })

    expect(error).toBeNull()
    expect(stored().length).toBeGreaterThanOrEqual(3)
  })

  it('removes all chunks on sign-out', async () => {
    stubAuthServer()
    seed(cookiesFor(session({ padding: 20000 })))
    const supabase = await createClient()

    await supabase.auth.signOut()

    expect(stored()).toEqual([])
  })

  it('completes the OAuth and magic link callback with the PKCE verifier', async () => {
    const fetchMock = stubAuthServer(session({ padding: 9000, tag: 'new' }))
    const supabase = await createClient()
    await supabase.auth.signInWithOAuth({ provider: 'google' })

    // auth-js keeps each flow's verifier in its own slot, lists pending flows
    // in an index and still mirrors the latest verifier to the fixed key.
    const slot = stored().find((name) => FLOW_SLOT.test(name))!
    expect(stored()).toEqual([FIXED_VERIFIER, slot, FLOW_INDEX].sort())
    const verifier = readStored(FIXED_VERIFIER)
    expect(readStored(slot)).toBe(verifier)

    const response = await authCallback(
      new Request('http://localhost:3000/auth/callback?code=synthetic-code&next=/teams')
    )

    expect(response.headers.get('location')).toBe('http://localhost:3000/teams')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(tokenRequest(fetchMock).code_verifier).toBe(verifier)
    expect(stored().filter((name) => SESSION_CHUNK.test(name)).length).toBeGreaterThanOrEqual(3)
    expect(stored()).not.toContain(FIXED_VERIFIER)
    // The callback has no flow id, so only the fixed key is consumed. The slot
    // and index stay until sign-out or until newer flows evict them (at most five).
    expect(stored()).toEqual(expect.arrayContaining([slot, FLOW_INDEX]))
  })

  it('completes a flow started before the upgrade, which has only the fixed verifier cookie', async () => {
    const fetchMock = stubAuthServer(session({ tag: 'new' }))
    seed(cookiesFor('synthetic-legacy-verifier', FIXED_VERIFIER))

    const response = await authCallback(
      new Request('http://localhost:3000/auth/callback?code=synthetic-code')
    )

    expect(response.headers.get('location')).toBe('http://localhost:3000/dashboard')
    expect(tokenRequest(fetchMock).code_verifier).toBe('synthetic-legacy-verifier')
    expect(stored()).toEqual([KEY])
  })

  it('uses the most recent verifier when overlapping flows reach the callback without a flow id', async () => {
    const fetchMock = stubAuthServer(session({ tag: 'new' }))
    await (await createClient()).auth.signInWithOAuth({ provider: 'google' })
    const first = readStored(FIXED_VERIFIER)
    await (await createClient()).auth.signInWithOAuth({ provider: 'google' })
    const second = readStored(FIXED_VERIFIER)

    expect(second).not.toBe(first)
    expect(stored().filter((name) => FLOW_SLOT.test(name))).toHaveLength(2)
    expect(readStored(FLOW_INDEX)).toHaveLength(2)

    await authCallback(new Request('http://localhost:3000/auth/callback?code=synthetic-code'))

    expect(tokenRequest(fetchMock).code_verifier).toBe(second)
  })

  it('removes every pending verifier on sign-out', async () => {
    stubAuthServer()
    seed(cookiesFor(session()))
    const supabase = await createClient()
    await supabase.auth.signInWithOAuth({ provider: 'google' })
    expect(stored()).toEqual(expect.arrayContaining([FIXED_VERIFIER, FLOW_INDEX]))

    await supabase.auth.signOut()

    expect(stored()).toEqual([])
  })

  it('writes every verifier cookie with the 400-day SDK cookie lifetime', async () => {
    stubAuthServer()
    await (await createClient()).auth.signInWithOAuth({ provider: 'google' })

    const names = stored()
    expect(names).toHaveLength(3)
    for (const name of names) expect(maxAges.get(name), name).toBe(400 * 24 * 60 * 60)
  })

  it('keeps five indexed flows when flows start one after another, evicting the oldest', async () => {
    stubAuthServer()
    const slots: string[] = []
    for (let i = 0; i < 6; i++) {
      const before = new Set(stored())
      await (await createClient()).auth.signInWithOAuth({ provider: 'google' })
      slots.push(stored().find((name) => FLOW_SLOT.test(name) && !before.has(name))!)
    }

    expect(stored().filter((name) => FLOW_SLOT.test(name))).toEqual(slots.slice(1).sort())
    expect(readStored(FLOW_INDEX)).toHaveLength(5)
    expect(readStored(FIXED_VERIFIER)).toBe(readStored(slots[5]))
  })

  it('orphans a verifier slot when two flows start concurrently, and sign-out leaves it', async () => {
    const fetchMock = stubAuthServer()
    // Two requests (e.g. two tabs) start a flow from the same cookies; the
    // browser then applies their responses one after the other.
    const snapshot = cookiesFor(session())
    seed(snapshot)
    const responses: Write[][] = [[], []]
    for (const writes of responses) {
      store = requestStore(snapshot, writes)
      await (await createClient()).auth.signInWithOAuth({ provider: 'google' })
    }
    store = writableStore
    responses.flat().forEach((write) => writableStore.set(write.name, write.value, write))

    const [first, second] = responses.map((writes) => writes.find((w) => FLOW_SLOT.test(w.name))!.name)
    expect(stored()).toEqual(expect.arrayContaining([first, second]))
    // The later response overwrote the index, so the first flow is no longer listed.
    expect(readStored(FLOW_INDEX)).toEqual([second.slice(`${KEY}-flow-`.length, -'-code-verifier'.length)])
    // A callback without a flow id presents the later flow's verifier, also for the first tab's code.
    const secondVerifier = readStored(second)
    await authCallback(new Request('http://localhost:3000/auth/callback?code=synthetic-code-of-first-tab'))
    expect(tokenRequest(fetchMock).code_verifier).toBe(secondVerifier)

    await (await createClient()).auth.signOut()

    expect(stored()).toEqual([first])
  })

  it('logs only allowlisted metadata when the callback exchange fails', async () => {
    stubAuthServer()
    seed(cookiesFor('synthetic-verifier', `${KEY}-code-verifier`))

    const response = await authCallback(
      new Request('http://localhost:3000/auth/callback?code=SYNTHETIC-CODE')
    )

    expect(response.headers.get('location')).toBe('http://localhost:3000/auth/auth-code-error')
    expect(logs()).toContain('auth_callback_exchange_failed')
    expect(logs()).toContain('refresh_token_not_found')
    expect(logs()).not.toContain('SYNTHETIC-CODE')
    expect(logs()).not.toContain('synthetic-verifier')
  })

  it('treats a malformed session as signed out and clears stale chunks on the next sign-in', async () => {
    const secret = 'SYNTHETIC-SECRET-VALUE'
    seed([
      { name: `${KEY}.0`, value: 'base64-' + stringToBase64URL(`{"access_token":"${secret}`) },
      { name: `${KEY}.1`, value: secret },
    ])
    stubAuthServer(session({ tag: 'new' }))
    const supabase = await createClient()

    const { data } = await supabase.auth.getSession()
    expect(data.session).toBeNull()
    await supabase.auth.signInWithPassword({ email: 'synthetic@example.test', password: 'x' })

    expect(stored()).toEqual([KEY])
    expect(logs()).not.toContain(secret)
  })

  it('ignores only the Server Component write restriction', async () => {
    stubAuthServer(session({ tag: 'new' }))
    // The read-only store Next.js gives Server Components.
    store = RequestCookiesAdapter.seal(new RequestCookies(new Headers()))
    const readOnly = await createClient()

    const { error } = await readOnly.auth.signInWithPassword({ email: 'a@example.test', password: 'x' })
    expect(error).toBeNull()

    store = {
      getAll: () => [],
      set: () => {
        throw new Error('synthetic storage failure')
      },
    }
    const failing = await createClient()

    await expect(
      failing.auth.signInWithPassword({ email: 'a@example.test', password: 'x' })
    ).rejects.toThrow('synthetic storage failure')
  })
})
