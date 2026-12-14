// @vitest-environment node
/** The cookie adapter in isolation: call patterns the library may use. */
import { NextRequest, NextResponse } from 'next/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CookieMethodsServer } from '@supabase/ssr'
import { RequestCookies, ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies'
import {
  appendMutableCookies,
  MutableRequestCookiesAdapter,
} from 'next/dist/server/web/spec-extension/adapters/request-cookies'
import { updateSession } from '@/lib/supabase/middleware'

const getUser = vi.fn<(cookies: CookieMethodsServer) => Promise<unknown>>()

vi.mock('@supabase/ssr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@supabase/ssr')>()),
  createServerClient: (_url: string, _key: string, options: { cookies: CookieMethodsServer }) => ({
    auth: { getUser: () => getUser(options.cookies) },
  }),
}))

vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://127.0.0.1:54321')

afterEach(() => getUser.mockReset())

describe('updateSession cookie adapter', () => {
  it('keeps the cookies and attributes across several setAll calls', async () => {
    getUser.mockImplementation(async (cookies) => {
      await cookies.setAll!([
        { name: 'first', value: '1', options: { path: '/', httpOnly: true, secure: true, sameSite: 'strict', maxAge: 60 } },
      ], {})
      await cookies.setAll!([{ name: 'second', value: '2', options: { path: '/app' } }], {})
    })

    const response = await updateSession(new NextRequest('http://localhost:3000/'))
    const [first, second] = response.headers.getSetCookie()

    expect(first).toMatch(/^first=1;/)
    expect(first).toContain('Max-Age=60')
    expect(first).toContain('HttpOnly')
    expect(first).toContain('Secure')
    expect(first).toMatch(/SameSite=strict/i)
    expect(second).toMatch(/^second=2; Path=\/app/)
  })

  it('builds one response that carries every write, header and request cookie', async () => {
    const createResponse = vi.spyOn(NextResponse, 'next')
    getUser.mockImplementation(async (cookies) => {
      await cookies.setAll!([
        { name: 'chunk.0', value: 'a', options: { path: '/' } },
        { name: 'chunk.1', value: 'b', options: { path: '/' } },
      ], {})
      await cookies.setAll!([
        { name: 'chunk.1', value: '', options: { path: '/', maxAge: 0 } },
        { name: 'chunk.0', value: 'c', options: { path: '/' } },
      ], {})
    })

    const response = await updateSession(
      new NextRequest('http://localhost:3000/', { headers: { 'x-app-header': 'kept', cookie: 'theme=dark' } })
    )

    expect(createResponse).toHaveBeenCalledTimes(1)
    const setCookies = response.headers.getSetCookie()
    expect(setCookies).toHaveLength(2)
    expect(setCookies[0]).toMatch(/^chunk\.0=c;/)
    expect(setCookies[1]).toMatch(/^chunk\.1=;.*Max-Age=0/)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    // What Next.js forwards to Server Components and route handlers.
    expect(response.headers.get('x-middleware-override-headers')?.split(',')).toEqual(
      expect.arrayContaining(['cookie', 'x-app-header'])
    )
    expect(response.headers.get('x-middleware-request-x-app-header')).toBe('kept')
    expect(response.headers.get('x-middleware-request-cookie')).toBe('theme=dark; chunk.0=c; chunk.1=')
    createResponse.mockRestore()
  })

  it('forwards the cache headers that come with the first write and keeps them for later writes', async () => {
    const sdkHeaders = {
      'Cache-Control': 'private, no-cache, no-store, must-revalidate, max-age=0',
      Expires: '0',
      Pragma: 'no-cache',
    }
    getUser.mockImplementation(async (cookies) => {
      await cookies.setAll!([{ name: 'chunk.0', value: 'a', options: { path: '/' } }], sdkHeaders)
      // Later writes from the same client arrive without headers.
      await cookies.setAll!([{ name: 'chunk.1', value: 'b', options: { path: '/' } }], {})
    })

    const response = await updateSession(new NextRequest('http://localhost:3000/'))

    expect(response.headers.getSetCookie()).toHaveLength(2)
    expect(response.headers.get('cache-control')).toBe(sdkHeaders['Cache-Control'])
    expect(response.headers.get('expires')).toBe('0')
    expect(response.headers.get('pragma')).toBe('no-cache')
  })

  it('keeps removals effective when Next.js copies them onto a Server Component redirect', async () => {
    getUser.mockImplementation(async (cookies) => {
      await cookies.setAll!([
        { name: 'chunk', value: '', options: { path: '/', sameSite: 'lax', maxAge: 0 } },
        { name: 'chunk.0', value: 'a', options: { path: '/', sameSite: 'lax', maxAge: 60 } },
      ], {})
    })
    const response = await updateSession(new NextRequest('http://localhost:3000/'))

    // What Next.js does with x-middleware-set-cookie before redirect() in a page.
    const copied = new ResponseCookies(
      new Headers(response.headers.getSetCookie().map((c): [string, string] => ['set-cookie', c]))
    )
    const mutable = MutableRequestCookiesAdapter.wrap(new RequestCookies(new Headers()), () => {})
    copied.getAll().forEach((cookie) => mutable.set(cookie))
    const redirect = new Headers()
    appendMutableCookies(redirect, mutable)

    const [removal, write] = redirect.getSetCookie()
    expect(removal).not.toContain('Max-Age=0')
    expect(removal).toMatch(/^chunk=; .*Expires=Thu, 01 Jan 1970 00:00:00 GMT/)
    expect(write).toMatch(/^chunk\.0=a; .*Max-Age=60/)
  })

  it('still fails the request on an unexpected error, with the message redacted', async () => {
    const secret = 'SYNTHETIC-SECRET-VALUE'
    getUser.mockRejectedValue(
      new TypeError(`Cannot create property 'user' on string '{"access_token":"${secret}"}'`)
    )

    const error = await updateSession(new NextRequest('http://localhost:3000/')).catch((e: Error) => e)

    expect(error).toBeInstanceOf(Error)
    expect((error as Error).name).toBe('TypeError')
    expect(`${(error as Error).message}${(error as Error).stack}`).not.toContain(secret)
    expect((error as Error).stack).toContain('at ')
  })
})
