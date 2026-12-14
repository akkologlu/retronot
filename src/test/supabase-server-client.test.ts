// @vitest-environment node
/** createClient() from server.ts, used by actions, route handlers and Server Components. */
import { RequestCookies } from 'next/dist/compiled/@edge-runtime/cookies'
import { RequestCookiesAdapter } from 'next/dist/server/web/spec-extension/adapters/request-cookies'
import { stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as authCallback } from '@/app/auth/callback/route'
import { createClient } from '@/lib/supabase/server'
import { captureConsole, cookiesFor, KEY, session, stubAuthServer, SUPABASE_URL } from './helpers/supabase-session'

const jar = new Map<string, string>()
const writableStore = {
  getAll: () => [...jar].map(([name, value]) => ({ name, value })),
  // Next.js accepts both (name, value, options) and ({ name, value, ...options }).
  set: (name: string | { name: string; value: string }, value = '') => {
    if (typeof name === 'string') jar.set(name, value)
    else jar.set(name.name, name.value)
  },
}
let store: unknown = writableStore

vi.mock('next/headers', () => ({ cookies: async () => store }))

const stored = () => [...jar].filter(([, value]) => value !== '').map(([name]) => name).sort()
const seed = (cookies: { name: string; value: string }[]) =>
  cookies.forEach(({ name, value }) => jar.set(name, value))

let logs: () => string

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key')
  logs = captureConsole()
  jar.clear()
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
    expect(stored()).toEqual([`${KEY}-code-verifier`])

    const response = await authCallback(
      new Request('http://localhost:3000/auth/callback?code=synthetic-code&next=/teams')
    )

    expect(response.headers.get('location')).toBe('http://localhost:3000/teams')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stored().length).toBeGreaterThanOrEqual(3)
    expect(stored()).not.toContain(`${KEY}-code-verifier`)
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
