// @vitest-environment node
/** The malformed-session check compared with what the installed SDK accepts and writes. */
import { createChunks, createServerClient, stringToBase64URL } from '@supabase/ssr'
import { NextRequest, type NextResponse } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { updateSession } from '@/lib/supabase/middleware'
import { createClient } from '@/lib/supabase/server'
import { findMalformedSessionCookies } from '@/lib/supabase/session-cookies'
import { captureConsole, cookiesFor, KEY, session, stubAuthServer, SUPABASE_URL } from './helpers/supabase-session'

type Cookie = { name: string; value: string }

const jar = new Map<string, string>()
vi.mock('next/headers', () => ({
  cookies: async () => ({
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string) => void jar.set(name, value),
  }),
}))

const seed = (cookies: Cookie[]) => {
  jar.clear()
  cookies.forEach(({ name, value }) => jar.set(name, value))
}
const header = (cookies: Cookie[]) =>
  cookies.map(({ name, value }) => `${name}=${encodeURIComponent(value)}`).join('; ')
const requestWith = (cookies: Cookie[]) =>
  new NextRequest('http://localhost:3000/', {
    headers: cookies.length ? { cookie: header(cookies) } : {},
  })
const removed = (response: NextResponse) =>
  response.cookies.getAll().filter((c) => c.value === '').map((c) => c.name)

/** The SDK on its own, without any check in front of it. */
async function sdkSession(cookies: Cookie[]) {
  const client = createServerClient(SUPABASE_URL, 'synthetic-anon-key', {
    cookies: { getAll: () => cookies, setAll: () => {} },
  })
  const { data } = await client.auth.getSession()
  return data.session
}

let logs: () => string

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', SUPABASE_URL)
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'synthetic-anon-key')
  logs = captureConsole()
  stubAuthServer()
  jar.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const encoded = (text: string) => [{ name: KEY, value: 'base64-' + stringToBase64URL(text) }]

const supported: [string, Cookie[]][] = [
  ['a current single cookie', cookiesFor(session())],
  ['current chunked cookies', cookiesFor(session({ padding: 9000 }))],
  ['legacy unencoded JSON', [{ name: KEY, value: JSON.stringify(session()) }]],
  ['legacy unencoded chunks', createChunks(KEY, JSON.stringify(session({ padding: 9000 })))],
  ['a valid base cookie next to a stale chunk', [...cookiesFor(session()), { name: `${KEY}.1`, value: 'stale' }]],
]

const unsupported: [string, Cookie[]][] = [
  ['truncated JSON', encoded('{"access_token":"a"')],
  ['a double-encoded session', encoded(JSON.stringify(JSON.stringify(session())))],
  ['the old auth-helpers array', encoded('["access","refresh",null,null,null]')],
  ['a number', encoded('123')],
  ['complete chunks followed by a stale one', [...cookiesFor(session({ padding: 9000 })), { name: `${KEY}.4`, value: 'stale' }]],
]

describe('agreement with the installed SDK', () => {
  it.each(supported)('accepts %s, as the SDK does', async (_label, cookies) => {
    expect(await findMalformedSessionCookies(cookies, SUPABASE_URL)).toEqual([])
    expect(await sdkSession(cookies)).not.toBeNull()

    // Middleware and server adapter reach the same verdict.
    expect((await updateSession(requestWith(cookies))).headers.getSetCookie()).toEqual([])
    seed(cookies)
    expect((await (await createClient()).auth.getSession()).data.session).not.toBeNull()
  })

  it.each(unsupported)('rejects %s, which the SDK cannot use either', async (_label, cookies) => {
    expect(await findMalformedSessionCookies(cookies, SUPABASE_URL)).not.toEqual([])
    expect(await sdkSession(cookies)).toBeNull()

    expect(removed(await updateSession(requestWith(cookies)))).toEqual(cookies.map((c) => c.name))
    seed(cookies)
    expect((await (await createClient()).auth.getSession()).data.session).toBeNull()
  })

  it('accepts what the SDK itself writes, under the storage key it uses', async () => {
    stubAuthServer(session({ padding: 9000 }))
    await (await createClient()).auth.signInWithPassword({ email: 'a@example.test', password: 'x' })
    const written = [...jar].map(([name, value]) => ({ name, value }))

    expect(written.map((c) => c.name)).toContain(`${KEY}.0`)
    expect(await findMalformedSessionCookies(written, SUPABASE_URL)).toEqual([])
  })
})

describe('scope of the cleanup', () => {
  const bystanders: Cookie[] = [
    { name: `${KEY}-code-verifier`, value: 'synthetic-verifier' },
    { name: `${KEY}-code-verifier.0`, value: 'synthetic-verifier-chunk' },
    { name: `${KEY}-user`, value: 'not-json' },
    { name: 'sb-otherprojectref-auth-token', value: 'not-json' },
    { name: 'sb-otherprojectref-auth-token.0', value: 'not-json' },
    { name: 'theme', value: 'dark' },
  ]

  it('removes only the session cookies of this project', async () => {
    const request = requestWith([...encoded('not json'), ...bystanders])
    const response = await updateSession(request)

    expect(removed(response)).toEqual([KEY])
    for (const { name, value } of bystanders) expect(request.cookies.get(name)?.value).toBe(value)
  })

  it('does nothing when only other cookies are present, whatever they contain', async () => {
    const response = await updateSession(requestWith(bystanders))
    expect(response.headers.getSetCookie()).toEqual([])
  })

  it('ignores an orphaned chunk, which the next sign-in removes', async () => {
    const orphan = [{ name: `${KEY}.1`, value: 'orphan' }]
    expect(await findMalformedSessionCookies(orphan, SUPABASE_URL)).toEqual([])

    stubAuthServer(session())
    seed(orphan)
    await (await createClient()).auth.signInWithPassword({ email: 'a@example.test', password: 'x' })
    expect(jar.get(`${KEY}.1`)).toBe('')
  })
})

describe('cleanup', () => {
  it('happens once: the following request is an ordinary signed-out one', async () => {
    const browser = new Map(encoded('not json').map((c) => [c.name, c.value]))
    const visit = async () => {
      const cookies = [...browser].map(([name, value]) => ({ name, value }))
      const response = await updateSession(requestWith(cookies))
      for (const c of response.cookies.getAll()) if (c.value === '') browser.delete(c.name)
      return response
    }

    expect((await visit()).headers.getSetCookie()).toHaveLength(1)
    expect((await visit()).headers.getSetCookie()).toEqual([])
    expect(logs().match(/auth_session_cookie_malformed/g)).toHaveLength(1)
  })

  it('uses the same cookie attributes as a removal by the SDK', async () => {
    const bySdk = await updateSession(requestWith(cookiesFor(session({ expired: true }))))
    const byCheck = await updateSession(requestWith(encoded('not json')))

    expect(byCheck.headers.getSetCookie()).toEqual(bySdk.headers.getSetCookie())
    expect(byCheck.headers.getSetCookie()[0]).not.toMatch(/Domain=|Secure|HttpOnly/i)
  })
})
