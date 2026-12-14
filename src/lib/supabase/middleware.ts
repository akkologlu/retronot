import { createServerClient, DEFAULT_COOKIE_OPTIONS, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { toSafeError } from '@/lib/redact'
import { NO_STORE } from '@/lib/supabase/cache-policy'
import { findMalformedSessionCookies } from '@/lib/supabase/session-cookies'

export async function updateSession(request: NextRequest) {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!
  // Cookie writes are collected and applied to a single response at the end.
  const pending: { name: string; value: string; options: CookieOptions }[] = []
  // The cache headers @supabase/ssr sends along with its first cookie write.
  const sdkHeaders: Record<string, string> = {}

  const malformed = await findMalformedSessionCookies(request.cookies.getAll(), supabaseUrl)
  if (malformed.length > 0) {
    malformed.forEach((name) => {
      request.cookies.delete(name)
      // Expire them in the browser too, so the next sign-in starts clean.
      pending.push({ name, value: '', options: { ...DEFAULT_COOKIE_OPTIONS, maxAge: 0 } })
    })
    console.warn('[auth] auth_session_cookie_malformed')
  }

  const supabase = createServerClient(
    supabaseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          pending.push(...cookiesToSet)
          Object.assign(sdkHeaders, headers)
        },
      },
    }
  )

  try {
    await supabase.auth.getUser()
  } catch (error) {
    // Still fails the request, but without raw values in the framework's logs.
    throw toSafeError(error)
  }

  // Created only now, so that it forwards the final request cookies to the app.
  const response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  })

  if (pending.length > 0) {
    pending.forEach(({ name, value, options }) =>
      response.cookies.set(
        name,
        value,
        // When a Server Component redirects, Next.js copies these cookies onto
        // the redirect but drops Max-Age=0; a past Expires keeps it a removal.
        value === '' ? { ...options, expires: new Date(0) } : options
      )
    )
    // A shared cache must never replay one visitor's Set-Cookie to another.
    // This covers the malformed-cookie cleanup, which the SDK does not see.
    response.headers.set('Cache-Control', NO_STORE)
  }
  // The SDK's own set is stricter and also applies to its writes.
  Object.entries(sdkHeaders).forEach(([name, value]) => response.headers.set(name, value))

  return response
}
