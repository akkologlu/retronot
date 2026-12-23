// The push services of Chrome and most other browsers, Firefox, Safari and Edge.
// The same list is in the database, is_push_endpoint() of migration 072.
const HOSTS =
  /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([a-z0-9-]+\.)+push\.apple\.com|([a-z0-9-]+\.)+notify\.windows\.com)$/

/**
 * Whether this is an address of a browser's push service. It comes from the browser
 * and the server sends a request to it, so nothing else may get through: no other
 * host, port or protocol, and nothing that a URL parser would read differently.
 */
export function isPushEndpoint(endpoint: unknown): endpoint is string {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false
  try {
    const url = new URL(endpoint)
    return url.protocol === 'https:' && url.port === '' && HOSTS.test(url.hostname) && url.href === endpoint
      && url.username === '' && url.password === '' && url.pathname.length > 1
  } catch {
    return false
  }
}
