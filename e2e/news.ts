import { createClient } from '@supabase/supabase-js'
import { NEWS, SEEN_KEY } from '../src/lib/whats-new'

const env = process.env
const ACCOUNTS = [
  [env.E2E_TEST_EMAIL, env.E2E_TEST_PASSWORD],
  [env.E2E_MOD_EMAIL, env.E2E_MOD_PASSWORD],
  [env.E2E_USER2_EMAIL, env.E2E_USER2_PASSWORD],
  [env.E2E_USER3_EMAIL, env.E2E_USER3_PASSWORD],
]

/** The "What's new" window would cover the page the specs click on, so the test accounts have seen it. */
export async function setNewsSeen(seen: boolean, accounts = ACCOUNTS) {
  for (const [email, password] of accounts) {
    if (!email || !password) continue
    const client = createClient(env.NEXT_PUBLIC_SUPABASE_URL!, env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error } = await client.auth.signInWithPassword({ email, password })
    if (error) throw error
    const { error: notSaved } = await client.auth.updateUser({ data: { [SEEN_KEY]: seen ? NEWS.id : null } })
    if (notSaved) throw notSaved
  }
}
