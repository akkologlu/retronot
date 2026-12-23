/**
 * Removes authentication data and personal data from values before they are
 * logged or reported. Pattern based: it lowers the risk of a leak, it cannot
 * guarantee that every secret is recognised.
 */

const REDACTED = '[REDACTED]'
const MAX_DEPTH = 12

// Compared against keys lowercased with "-" and "_" removed.
const SENSITIVE_KEY =
  /(token|tokenhash|password|secret|cookie|cookies|apikey|authorization|codeverifier)$|^(session|currentsession|jwt|otp|email|phone|fullname|content|cardcontent|endpoint|p256dh)$/

// Source code shown around stack frames; it never holds runtime values.
const SOURCE_KEYS = new Set(['context_line', 'pre_context', 'post_context'])

const SECRET_FIELDS =
  '(?:access_token|refresh_token|provider_token|provider_refresh_token|id_token|token_hash|p_token|p_secret|p256dh|code_verifier|client_secret|password|apikey|api_key|email|phone|full_name|(?<=["\'])(?:token|auth))'

// A URL delimiter, plain or percent-encoded (also repeatedly, as in ?next=).
const SLASH = '(?:/|%(?:25)*2F)'
const QUERY_START = '(?:^|[?&#]|%(?:25)*(?:3F|26|23))'
const EQUALS = '(?:=|%(?:25)*3D)'
const SECRET_PARAMS =
  '(?:code|token|token_hash|access_token|refresh_token|provider_token|provider_refresh_token|id_token|otp|apikey|state|email)'

const STRING_RULES: [RegExp, string][] = [
  // The address of somebody's browser at its push service (src/lib/push/endpoint.ts).
  [
    /(https:\/\/(?:fcm\.googleapis\.com|[a-z0-9.-]+\.(?:services\.mozilla\.com|push\.apple\.com|notify\.windows\.com))\/)[^\s"'<>\\]+/gi,
    `$1${REDACTED}`,
  ],
  // Invitation links grant team membership. "[token]" is the route, not a value.
  [new RegExp(`(${SLASH}invite${SLASH})(?![[:])[^/?#&%\\s"'<>]+`, 'gi'), `$1${REDACTED}`],
  // Query and fragment parameters of the OAuth, magic link and recovery flows.
  [
    new RegExp(
      `(${QUERY_START}${SECRET_PARAMS}${EQUALS})(?:(?!%(?:25)*(?:26|23))[^&#\\s"'<>])+`,
      'gi'
    ),
    `$1${REDACTED}`,
  ],
  // V8 puts the whole primitive into these messages.
  [/(\bon string )['"](?:(?!\n[ \t]+at )[\s\S])*/g, `$1'${REDACTED}'`],
  [/(Cannot use 'in' operator to search for '[^'\n]{0,200}' in )[^\n]*/g, `$1${REDACTED}`],
  [/(Unexpected token [^\n]{0,40}?, )(?:\.{3})?"[^\n]*/g, `$1"${REDACTED}"`],
  [/base64-[A-Za-z0-9_+/=-]+/g, REDACTED],
  // The suffix covers chunks and PKCE verifiers, including -flow-<id up to 64>-code-verifier.
  [/(sb-[A-Za-z0-9-]{1,64}-auth-token[A-Za-z0-9._-]{0,96})=[^;\s"',]*/g, `$1=${REDACTED}`],
  [/\b(authorization|set-cookie|cookie)(\s*:\s*)[^\n]+/gi, `$1$2${REDACTED}`],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`],
  [/eyJ[A-Za-z0-9_-]{8,}(?:\.[A-Za-z0-9_-]*){0,2}/g, REDACTED],
  // Quoted values, also inside doubly serialised JSON (\"key\":\"value\").
  [
    new RegExp(`(${SECRET_FIELDS}\\\\*["']?\\s*[:=]\\s*(\\\\*["']))(?:(?!(?<!\\\\)\\2)[\\s\\S])*`, 'gi'),
    `$1${REDACTED}`,
  ],
  [
    new RegExp(`(${SECRET_FIELDS}\\s*[:=]\\s*)(?!["'\\\\\\[])[^&,;\\s}\\]]+`, 'gi'),
    `$1${REDACTED}`,
  ],
  // The lookbehind makes each run of characters be tried once, not from every position.
  [/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+(?:@|%40)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]'],
]

export function redactString(value: string): string {
  return STRING_RULES.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), value)
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY.test(key.toLowerCase().replace(/[-_]/g, ''))
}

function redactEntry(key: string, value: unknown, ancestors: Set<object>, depth: number): unknown {
  if (SOURCE_KEYS.has(key)) return value
  if (value != null && typeof value !== 'boolean' && isSensitiveKey(key)) return REDACTED
  return redactValue(value, ancestors, depth)
}

/** Returns a redacted copy; the input is not modified. */
export function redactValue(value: unknown, ancestors = new Set<object>(), depth = 0): unknown {
  if (typeof value === 'string') return redactString(value)
  if (typeof value !== 'object' || value === null || value instanceof Date) return value
  if (ancestors.has(value)) return '[Circular]'
  if (depth >= MAX_DEPTH) return '[Truncated]'

  ancestors.add(value)
  let result: unknown

  if (Array.isArray(value)) {
    // Headers and query strings can be lists of [name, value] pairs.
    result =
      value.length === 2 && typeof value[0] === 'string' && isSensitiveKey(value[0])
        ? [value[0], REDACTED]
        : value.map((item) => redactValue(item, ancestors, depth + 1))
  } else {
    const source =
      value instanceof Error
        ? { ...value, name: value.name, message: value.message, stack: value.stack }
        : (value as Record<string, unknown>)
    result = Object.fromEntries(
      Object.keys(source).map((key) => {
        try {
          return [key, redactEntry(key, (source as Record<string, unknown>)[key], ancestors, depth + 1)]
        } catch {
          return [key, '[Unreadable]']
        }
      })
    )
  }

  ancestors.delete(value)
  return result
}

/**
 * For Sentry's beforeSend, beforeSendTransaction, event processor and replay
 * beforeAddRecordingEvent hooks. Never throws. If the event cannot be
 * sanitised it returns null, which every one of these hooks treats as "drop
 * the event". The original is not read again: whatever made sanitising fail
 * could fail again, or expose the values that were meant to be removed.
 */
export function sanitizeSentryEvent<T extends object>(event: T): T | null {
  try {
    // Internal SDK state: holds class instances and is stripped before sending.
    const { sdkProcessingMetadata, ...payload } = event as Record<string, unknown>
    const clean = redactValue(payload) as Record<string, unknown>

    // A query string has no leading "?", and "code" is too common a key to
    // treat as secret anywhere else.
    const request = clean.request as Record<string, unknown> | undefined
    if (request?.query_string !== undefined) request.query_string = REDACTED

    if (sdkProcessingMetadata !== undefined) clean.sdkProcessingMetadata = sdkProcessingMetadata
    return clean as T
  } catch {
    console.warn('[sentry] event_dropped_sanitization_failed')
    return null
  }
}

// Error classes of the JavaScript runtime and of @supabase/auth-js.
const KNOWN_ERROR_NAMES = new Set([
  'Error',
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'AuthError',
  'AuthApiError',
  'AuthUnknownError',
  'AuthSessionMissingError',
  'AuthInvalidTokenResponseError',
  'AuthInvalidCredentialsError',
  'AuthImplicitGrantRedirectError',
  'AuthPKCEGrantCodeExchangeError',
  'AuthRetryableFetchError',
  'AuthWeakPasswordError',
  'AuthInvalidJwtError',
])

// Supabase Auth codes the sign-in, callback and session refresh flows can
// return. Others are reported as "unrecognized".
const KNOWN_AUTH_CODES = new Set([
  'bad_code_verifier',
  'bad_jwt',
  'bad_oauth_callback',
  'bad_oauth_state',
  'email_not_confirmed',
  'email_provider_disabled',
  'flow_state_expired',
  'flow_state_not_found',
  'invalid_credentials',
  'otp_expired',
  'over_request_rate_limit',
  'provider_disabled',
  'refresh_token_already_used',
  'refresh_token_not_found',
  'request_timeout',
  'session_expired',
  'session_not_found',
  'unexpected_failure',
  'user_banned',
  'user_not_found',
  'validation_failed',
])

/** A property of an untrusted value, or undefined if it cannot be read. */
function readProperty(value: unknown, key: string): unknown {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return undefined
  try {
    return (value as Record<string, unknown>)[key]
  } catch {
    return undefined
  }
}

const knownName = (value: unknown) =>
  typeof value === 'string' && KNOWN_ERROR_NAMES.has(value) ? value : undefined

/** Allowlisted metadata of an authentication error, safe to log. */
export function describeAuthError(error: unknown) {
  const code = readProperty(error, 'code')
  const status = readProperty(error, 'status')

  return {
    name: knownName(readProperty(error, 'name')) ?? 'UnknownError',
    code:
      typeof code === 'string' ? (KNOWN_AUTH_CODES.has(code) ? code : 'unrecognized') : undefined,
    status:
      typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599
        ? status
        : undefined,
  }
}

/**
 * A copy of an error with an allowlisted name, a redacted message and the
 * redacted stack frames of the original, and no other fields. Never throws.
 */
export function toSafeError(error: unknown): Error {
  let isError = false
  try {
    isError = error instanceof Error
  } catch {
    // A Proxy can refuse to reveal its prototype.
  }
  if (!isError) return new Error('Non-error value thrown')

  const rawName = readProperty(error, 'name')
  const rawMessage = readProperty(error, 'message')
  const rawStack = readProperty(error, 'stack')

  const name = knownName(rawName) ?? 'Error'
  const message =
    typeof rawMessage === 'string' ? redactString(rawMessage) : '[unreadable error message]'

  let frames: string[] = []
  if (typeof rawStack === 'string') {
    // V8 starts the stack with "<name>: <message>", fixed when the error was
    // created. Skip it, since the name is not trusted and the message may
    // contain lines that look like frames, and keep only the frames.
    // Never coerce an untrusted name: objects can throw from toString.
    const headerName = typeof rawName === 'string' ? rawName : 'Error'
    const header =
      typeof rawMessage === 'string' && rawMessage !== ''
        ? `${headerName}: ${rawMessage}`
        : headerName
    const body = rawStack.startsWith(header) ? rawStack.slice(header.length) : rawStack
    frames = body
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .map(redactString)
  }

  const safe = new Error(message)
  safe.name = name
  safe.stack = [`${name}: ${message}`, ...frames].join('\n')
  return safe
}
