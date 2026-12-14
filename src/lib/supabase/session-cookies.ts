import { combineChunks, isChunkLike, stringFromBase64URL } from '@supabase/ssr'

const BASE64_PREFIX = 'base64-'

/**
 * Returns the names of the session cookies when together they do not decode to
 * a session object, and an empty list otherwise.
 *
 * auth-js assigns properties onto whatever it reads from storage. For a value
 * that is not an object this throws a TypeError whose message contains the
 * whole value, which auth-js then writes to the console. Such cookies must
 * therefore never reach the Supabase client.
 */
export async function findMalformedSessionCookies(
  cookies: { name: string; value: string }[],
  supabaseUrl: string
): Promise<string[]> {
  // Same storage key that supabase-js derives from the project URL.
  const storageKey = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`
  const stored = await combineChunks(
    storageKey,
    async (name: string) => cookies.find((cookie) => cookie.name === name)?.value
  )

  if (!stored || isSessionObject(stored)) return []

  return cookies.map((cookie) => cookie.name).filter((name) => isChunkLike(name, storageKey))
}

function isSessionObject(stored: string): boolean {
  try {
    const decoded = stored.startsWith(BASE64_PREFIX)
      ? stringFromBase64URL(stored.slice(BASE64_PREFIX.length))
      : stored
    const parsed: unknown = JSON.parse(decoded)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
  } catch {
    // Decoding failures are the condition being detected; nothing is hidden.
    return false
  }
}
