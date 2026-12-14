/**
 * For responses that carry authentication state where @supabase/ssr does not
 * supply its own cache headers: the middleware's cleanup of malformed session
 * cookies and the auth callback redirect. When the SDK writes cookies itself it
 * passes a stricter set to setAll, which the middleware forwards.
 */
export const NO_STORE = 'private, no-store'
