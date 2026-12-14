import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { Database } from '@/types/supabase'
import { findMalformedSessionCookies } from '@/lib/supabase/session-cookies'

import { SupabaseClient } from '@supabase/supabase-js'

export async function createClient(): Promise<SupabaseClient<Database, 'public'>> {
  const cookieStore = await cookies()
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL!

  return createServerClient<Database>(
    supabaseUrl,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        async getAll() {
          const all = cookieStore.getAll()
          const malformed = await findMalformedSessionCookies(all, supabaseUrl)
          // Blanked rather than omitted: the client still needs the names so it
          // can remove stale chunks when it next writes a session.
          return all.map(({ name, value }) => ({
            name,
            value: malformed.includes(name) ? '' : value,
          }))
        },
        // The cache headers @supabase/ssr passes as a second argument cannot be
        // set through cookies(). The callback route, the only GET handler that
        // writes a session, sends no-store itself; the other writers are Server
        // Actions and POST handlers, whose responses shared caches do not store.
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch (error) {
            // Server Components cannot write cookies; the middleware refreshes
            // the session for them. Anything else is a real failure.
            if (!isReadOnlyCookiesError(error)) throw error
          }
        },
      },
    }
  )
}

function isReadOnlyCookiesError(error: unknown): boolean {
  // Next.js does not export its ReadonlyRequestCookiesError class.
  return (
    error instanceof Error &&
    error.message.startsWith('Cookies can only be modified in a Server Action or Route Handler')
  )
}
