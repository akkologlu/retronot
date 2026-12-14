// @vitest-environment node
/** Cache-Control on everything that reads a one-time code or writes a session cookie. */
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GET as authCallback } from '@/app/auth/callback/route'
import { updateSession } from '@/lib/supabase/middleware'
import { captureConsole, cookiesFor, KEY, session, stubAuthServer, SUPABASE_URL } from './helpers/supabase-session'

const callbackCookies = new Map<string, string>()
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...callbackCookies].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void callbackCookies.set(name, value),
  }),
}))

const requestTo = (path: string, cookies: { name: string; value: string }[] = []) =>
  new NextRequest(`http://localhost:3000${path}`, {
    headers: cookies.length
      ? { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') }
      : {},
  })

const NO_STORE = 'private, no-store'
/** What @supabase/ssr passes to setAll together with its cookie writes. */
const SDK_CACHE_CONTROL = 'private, no-cache, no-store, must-revalidate, max-age=0'

const expectSdkCacheHeaders = (response: Response) => {
  expect(response.headers.get('cache-control')).toBe(SDK_CACHE_CONTROL)
  expect(response.headers.get('expires')).toBe('0')
  expect(response.headers.get('pragma')).toBe('no-cache')
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key')
  captureConsole()
  callbackCookies.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('middleware cache policy', () => {
  it('protects a session refresh', async () => {
    stubAuthServer(session({ padding: 9000, tag: 'new' }))
    const response = await updateSession(requestTo('/dashboard', cookiesFor(session({ expired: true }))))

    expect(response.headers.getSetCookie().length).toBeGreaterThan(1)
    expectSdkCacheHeaders(response)
  })

  it('protects a session cookie removal', async () => {
    stubAuthServer()
    const response = await updateSession(requestTo('/dashboard', cookiesFor(session({ expired: true }))))

    expect(response.cookies.get(KEY)?.value).toBe('')
    expectSdkCacheHeaders(response)
  })

  it('protects the cleanup of a malformed session, also on a public page', async () => {
    stubAuthServer()
    const response = await updateSession(requestTo('/terms', [{ name: KEY, value: 'base64-bm90anNvbg' }]))

    // The SDK never sees these cookies, so the middleware's own policy applies.
    expect(response.headers.getSetCookie()).toHaveLength(1)
    expect(response.headers.get('cache-control')).toBe(NO_STORE)
    expect(response.headers.has('expires')).toBe(false)
    expect(response.headers.has('pragma')).toBe(false)
  })

  it.each([
    ['without authentication cookies', []],
    ['with a valid session and no cookie changes', cookiesFor(session())],
  ])('leaves caching alone for a request %s', async (_label, cookies) => {
    stubAuthServer()
    const response = await updateSession(requestTo('/terms', cookies))

    expect(response.headers.getSetCookie()).toEqual([])
    expect(response.headers.has('cache-control')).toBe(false)
    expect(response.headers.has('expires')).toBe(false)
    expect(response.headers.has('pragma')).toBe(false)
  })
})

describe('auth callback cache policy', () => {
  it.each([
    ['a successful exchange', '?code=synthetic-code', true, '/dashboard'],
    ['a failed exchange', '?code=synthetic-code', false, '/auth/auth-code-error'],
    ['a request without a code', '', false, '/auth/auth-code-error'],
  ])('protects the redirect after %s', async (_label, query, succeeds, target) => {
    stubAuthServer(succeeds ? session() : undefined)
    cookiesFor('synthetic-verifier', `${KEY}-code-verifier`).forEach(({ name, value }) =>
      callbackCookies.set(name, value)
    )

    const response = await authCallback(new Request(`http://localhost:3000/auth/callback${query}`))

    expect(response.status).toBe(307)
    expect(response.headers.get('location')).toBe(`http://localhost:3000${target}`)
    expect(response.headers.get('cache-control')).toBe(NO_STORE)
  })
})
