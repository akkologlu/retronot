import { useEffect } from 'react'
import { createClient } from '@/lib/supabase/client'

/**
 * A retro is open for one account. Tabs share the login: when somebody signs out
 * or changes the account in another tab, this one would go on for the first
 * account with the rights of the second. It is loaded again instead, and the
 * server decides what the account may see.
 */
export function useSameAccount(userId: string) {
  useEffect(() => {
    const { auth } = createClient()
    let reloading = false
    const check = (id: string | undefined) => {
      if (id === userId || reloading) return
      reloading = true
      window.location.reload()
    }

    // Signing out reaches every open tab. Nothing may be asked of `auth` in here.
    const { data: { subscription } } = auth.onAuthStateChange((event, session) => {
      if (session || event === 'SIGNED_OUT') check(session?.user.id)
    })

    // Signing in happens on the server and tells no tab. A session that could not
    // be read, for example without a network, says nothing about the account.
    const look = async () => {
      if (document.visibilityState === 'hidden') return
      const { data: { session }, error } = await auth.getSession()
      if (session || !error) check(session?.user.id)
    }
    document.addEventListener('visibilitychange', look)
    window.addEventListener('pageshow', look)
    return () => {
      reloading = true
      subscription.unsubscribe()
      document.removeEventListener('visibilitychange', look)
      window.removeEventListener('pageshow', look)
    }
  }, [userId])
}
