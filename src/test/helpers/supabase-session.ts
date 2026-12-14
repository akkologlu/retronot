/** Synthetic sessions and an in-memory auth server. Nothing leaves the process. */
import { createChunks, stringToBase64URL } from '@supabase/ssr'
import { vi } from 'vitest'

export const SUPABASE_URL = 'http://127.0.0.1:54321'
export const KEY = 'sb-127-auth-token'

const now = () => Math.floor(Date.now() / 1000)

export const user = (padding = 0) => ({
  id: '00000000-0000-4000-8000-000000000001',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'synthetic@example.test',
  app_metadata: {},
  user_metadata: { full_name: 'Şükrü Çağrı', padding: 'x'.repeat(padding) },
  created_at: '2026-01-01T00:00:00Z',
})

export function session({ padding = 0, expired = false, tag = 'old' } = {}) {
  return {
    access_token: `synthetic-access-${tag}`,
    refresh_token: `synthetic-refresh-${tag}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: now() + (expired ? -60 : 3600),
    user: user(padding),
  }
}

/** The cookies the SSR package itself would write for a value. */
export const cookiesFor = (value: unknown, key = KEY) =>
  createChunks(key, 'base64-' + stringToBase64URL(JSON.stringify(value)))

export function stubAuthServer(refreshed?: ReturnType<typeof session>) {
  // Typed as fetch so tests can read the request options auth-js sends.
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = String(input)
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

    if (url.startsWith(`${SUPABASE_URL}/auth/v1/user`)) return json(user())
    if (url.startsWith(`${SUPABASE_URL}/auth/v1/logout`)) return json({})
    if (url.startsWith(`${SUPABASE_URL}/auth/v1/token`)) {
      return refreshed
        ? json(refreshed)
        : json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400)
    }
    throw new Error(`Unexpected request in test: ${new URL(url).pathname}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

export function captureConsole() {
  const lines: string[] = []
  for (const method of ['log', 'warn', 'error', 'info', 'debug'] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(args.map((a) => (a instanceof Error ? `${a.stack}` : JSON.stringify(a))).join(' '))
    })
  }
  return () => lines.join('\n')
}
