// @vitest-environment node
/**
 * updateSession() against the installed @supabase/ssr and auth-js, including
 * their real chunking. Only fetch is replaced.
 */
import { NextRequest, type NextResponse } from 'next/server'
import { stringToBase64URL } from '@supabase/ssr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateSession } from '@/lib/supabase/middleware'
import { captureConsole, cookiesFor, KEY, session, stubAuthServer, SUPABASE_URL } from './helpers/supabase-session'

type Cookie = { name: string; value: string }

const requestWith = (cookies: Cookie[]) =>
  new NextRequest('http://localhost:3000/dashboard', {
    headers: cookies.length
      ? { cookie: cookies.map(({ name, value }) => `${name}=${value}`).join('; ') }
      : {},
  })

const written = (response: NextResponse) =>
  response.cookies.getAll().filter((c) => c.value !== '').map((c) => c.name).sort()
const expired = (response: NextResponse) =>
  response.cookies.getAll().filter((c) => c.value === '').map((c) => c.name).sort()
const setCookieHeader = (response: NextResponse, name: string) =>
  response.headers.getSetCookie().find((header) => header.startsWith(`${name}=`))

let logs: () => string

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key')
  logs = captureConsole()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('updateSession: existing behaviour', () => {
  it('does nothing for a request without authentication cookies', async () => {
    const fetchMock = stubAuthServer()
    const response = await updateSession(requestWith([]))

    expect(response.headers.getSetCookie()).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('validates a normal single-cookie session with the auth server and leaves it alone', async () => {
    const fetchMock = stubAuthServer()
    const cookies = cookiesFor(session())
    expect(cookies.map((c) => c.name)).toEqual([KEY])

    const request = requestWith(cookies)
    const response = await updateSession(request)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(String(fetchMock.mock.calls[0][0])).toBe(`${SUPABASE_URL}/auth/v1/user`)
    expect(response.headers.getSetCookie()).toEqual([])
    expect(request.cookies.get(KEY)?.value).toBe(cookies[0].value)
  })

  it('keeps a valid multi-chunk session with non-ASCII metadata', async () => {
    stubAuthServer()
    const cookies = cookiesFor(session({ padding: 9000 }))
    expect(cookies.length).toBeGreaterThan(1)

    const response = await updateSession(requestWith(cookies))

    expect(response.headers.getSetCookie()).toEqual([])
    expect(logs()).not.toContain('malformed')
  })

  it('expires every chunk when the refresh token is rejected', async () => {
    stubAuthServer()
    const cookies = cookiesFor(session({ padding: 9000, expired: true }))

    const response = await updateSession(requestWith(cookies))

    expect(expired(response)).toEqual(cookies.map((c) => c.name).sort())
  })
})

describe('updateSession: cookie writes during a refresh', () => {
  async function refresh(oldPadding: number, newPadding: number) {
    const next = session({ padding: newPadding, tag: 'new' })
    stubAuthServer(next)
    const oldCookies = cookiesFor(session({ padding: oldPadding, expired: true }))
    const request = requestWith(oldCookies)
    const response = await updateSession(request)
    return {
      request,
      response,
      oldCookies,
      oldNames: oldCookies.map((c) => c.name),
      newNames: written(response),
      // Every chunk of the refreshed session, also those the SDK need not rewrite.
      nextCookies: cookiesFor(next),
    }
  }

  it('writes every chunk of a large session and removes the single cookie it replaces', async () => {
    const { response, newNames } = await refresh(0, 9000)

    expect(newNames.length).toBeGreaterThanOrEqual(3)
    expect(newNames).toEqual(newNames.map((_, i) => `${KEY}.${i}`))
    expect(expired(response)).toEqual([KEY])
    expect(response.headers.getSetCookie()).toHaveLength(newNames.length + 1)
  })

  it('replaces a multi-chunk session with a smaller one', async () => {
    const { response, oldNames } = await refresh(9000, 0)

    expect(written(response)).toEqual([KEY])
    expect(expired(response)).toEqual(oldNames.sort())
  })

  it('removes only the obsolete chunk when the session shrinks by one', async () => {
    const { response, oldNames, nextCookies } = await refresh(9000, 6000)
    const nextNames = nextCookies.map((c) => c.name)

    expect(oldNames.length).toBe(nextNames.length + 1)
    expect(expired(response)).toEqual(oldNames.filter((n) => !nextNames.includes(n)).sort())
  })

  it('rewrites only the chunks whose value changed', async () => {
    const { response, oldCookies, nextCookies } = await refresh(9000, 6000)
    const before = new Map(oldCookies.map((c) => [c.name, c.value]))
    const changed = nextCookies.filter((c) => before.get(c.name) !== c.value)

    // Unchanged chunks stay in the browser; the request already carries them.
    expect(changed.length).toBeLessThan(nextCookies.length)
    expect(written(response)).toEqual(changed.map((c) => c.name).sort())
    for (const { name, value } of changed) expect(response.cookies.get(name)?.value).toBe(value)
  })

  it('handles sessions larger than five chunks', async () => {
    const { response, oldNames } = await refresh(20000, 0)

    expect(oldNames.length).toBeGreaterThan(5)
    expect(expired(response)).toEqual(oldNames.sort())
  })

  it('sends the cookie attributes for both writes and removals', async () => {
    const { response, newNames } = await refresh(0, 9000)

    for (const name of newNames) {
      expect(setCookieHeader(response, name)).toMatch(/Path=\//)
      expect(setCookieHeader(response, name)).toContain('Max-Age=34560000')
      expect(setCookieHeader(response, name)).toMatch(/SameSite=lax/i)
    }
    expect(setCookieHeader(response, KEY)).toContain('Max-Age=0')
  })

  it('exposes the refreshed session to the rest of the request', async () => {
    const { request, response, newNames } = await refresh(0, 9000)
    const forwarded = response.headers.get('x-middleware-request-cookie') ?? ''

    for (const name of newNames) {
      const value = response.cookies.get(name)!.value
      expect(request.cookies.get(name)?.value).toBe(value)
      expect(forwarded).toContain(`${name}=${value}`)
    }
    expect(request.cookies.get(KEY)?.value).toBe('')
  })
})

describe('updateSession: malformed session cookies', () => {
  const secret = 'SYNTHETIC-SECRET-VALUE'
  const truncated =
    'base64-' + stringToBase64URL(`{"access_token":"${secret}","refresh_token":"${secret}","user":{"id"`)

  it.each([
    ['truncated JSON', [{ name: KEY, value: truncated }]],
    ['a JSON string instead of an object', [{ name: KEY, value: JSON.stringify(secret) }]],
    ['invalid base64url', [{ name: KEY, value: `base64-!!!${secret}` }]],
    ['invalid UTF-8', [{ name: KEY, value: 'base64-_____w' }]],
    ['mismatched chunks', [{ name: `${KEY}.0`, value: truncated }, { name: `${KEY}.1`, value: secret }]],
  ])('discards %s without logging it', async (_label, cookies) => {
    const fetchMock = stubAuthServer()
    const request = requestWith(cookies)

    const response = await updateSession(request)
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(logs()).not.toContain(secret)
    expect(logs()).not.toContain('TypeError')
    expect(logs()).toContain('auth_session_cookie_malformed')
    expect(expired(response)).toEqual(cookies.map((c) => c.name).sort())
    for (const { name } of cookies) {
      expect(setCookieHeader(response, name)).toContain('Max-Age=0')
      expect(request.cookies.has(name)).toBe(false)
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('leaves unrelated cookies and the PKCE code verifier in place', async () => {
    stubAuthServer()
    const request = requestWith([
      { name: KEY, value: truncated },
      { name: `${KEY}-code-verifier`, value: 'synthetic-verifier' },
      { name: 'theme', value: 'dark' },
    ])

    const response = await updateSession(request)

    expect(request.cookies.get(`${KEY}-code-verifier`)?.value).toBe('synthetic-verifier')
    expect(request.cookies.get('theme')?.value).toBe('dark')
    expect(expired(response)).toEqual([KEY])
  })
})
