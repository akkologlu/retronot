import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { describeAuthError } from '@/lib/redact'
import { NO_STORE } from '@/lib/supabase/cache-policy'

// The URL carries a one-time code and the response may set session cookies.
const redirectTo = (url: string) =>
  NextResponse.redirect(url, { headers: { 'Cache-Control': NO_STORE } })

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const rawNext = searchParams.get('next') ?? '/dashboard'
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/dashboard'

  if (code) {
    const supabase = await createClient()
    const { error } = await supabase.auth.exchangeCodeForSession(code)
    if (!error) {
      return redirectTo(`${origin}${next}`)
    }
    console.warn('[auth] auth_callback_exchange_failed', describeAuthError(error))
  }

  // return the user to an error page with instructions
  return redirectTo(`${origin}/auth/auth-code-error`)
}
