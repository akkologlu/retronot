// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { describeAuthError, redactString, sanitizeSentryEvent, toSafeError } from '@/lib/redact'

// Artificial values only; each is unmistakable if it survives.
const S = {
  access: 'SYNTHaccess0001',
  refresh: 'SYNTHrefresh002',
  password: 'SYNTH pass word 003',
  email: 'synthetic.person@example.test',
  jwt: 'eyJzeW50aGV0aWMiOiJ5ZXMifQ.eyJzdWIiOiJTWU5USCJ9.SYNTHsignature004',
  bearer: 'SYNTHbearer005',
  cookie: 'SYNTHcookie006',
  blob: 'base64-U1lOVEhibG9iMDA3',
  code: 'SYNTHcode008',
  name: 'Synthetic Person Nine',
}

const expectNoSecrets = (value: unknown) => {
  const serialized = JSON.stringify(value)
  for (const [label, secret] of Object.entries(S)) {
    expect(serialized, label).not.toContain(secret)
  }
  expect(serialized).not.toContain('SYNTH')
}

describe('redactString', () => {
  it.each([
    ['property assignment on a serialised session', `Cannot create property 'user' on string '{"access_token":"${S.access}","x":"it's ${S.refresh}"}'`],
    ['a truncated session in an error', `Cannot create property 'user' on string '{"access_token":"${S.access.slice(0, 9)}...`],
    ['in-operator on a string', `Cannot use 'in' operator to search for 'access_token' in ${S.access}`],
    ['JSON.parse snippet', `Unexpected token 'S', "${S.access}"... is not valid JSON`],
    ['serialised fields', `{"access_token":"${S.access}","refresh_token": "${S.refresh}","password":"${S.password}"}`],
    ['doubly serialised fields', JSON.stringify(JSON.stringify({ refresh_token: S.refresh, password: S.password }))],
    ['an unterminated field', `bad session {"refresh_token":"${S.refresh}`],
    ['unquoted assignments', `refresh_token=${S.refresh}&password=${S.code}`],
    ['URL parameters', `GET /auth/callback?code=${S.code}&next=/x#access_token=${S.access}`],
    ['a JWT', `rejected ${S.jwt}`],
    ['a bearer header', `Authorization: Bearer ${S.bearer}`],
    ['a bearer token in prose', `used Bearer ${S.bearer} twice`],
    ['session cookies', `sb-abcd-auth-token.0=${S.cookie}; sb-abcd-auth-token.1=${S.cookie}`],
    // auth-js 2.111+ names: <key>-flow-<id>-code-verifier (id up to 64 characters) and <key>-flows-code-verifier.
    ['PKCE verifier cookies', `sb-abcd-auth-token-code-verifier=${S.cookie}; sb-abcd-auth-token-flows-code-verifier=${S.cookie}`],
    ['a per-flow PKCE verifier cookie', `sb-abcd-auth-token-flow-${'f'.repeat(32)}-code-verifier=${S.cookie}`],
    ['a per-flow PKCE verifier cookie with the longest flow id', `sb-abcd-auth-token-flow-${'f'.repeat(64)}-code-verifier=${S.cookie}`],
    ['an encoded session', `stored ${S.blob}`],
    ['an email address', `user ${S.email} not found`],
  ])('redacts %s', (_label, input) => {
    expectNoSecrets(redactString(input))
  })

  it.each([
    'Invalid login credentials',
    'duplicate key value violates unique constraint "retro_votes_pkey"',
    "Cannot read properties of undefined (reading 'id')",
    'AuthApiError: refresh_token_not_found (status 400)',
    'at getUser (node_modules/@supabase/auth-js/dist/module/GoTrueClient.js:1232:5)',
    'password must be at least 6 characters',
  ])('keeps ordinary text: %s', (input) => {
    expect(redactString(input)).toBe(input)
  })

  it('keeps the stack frames that follow a redacted value', () => {
    const out = redactString(`TypeError: Cannot create property 'user' on string '${S.access}'\n    at f (auth.js:1:2)`)
    expect(out).toContain('at f (auth.js:1:2)')
    expectNoSecrets(out)
  })
})

describe('URL redaction', () => {
  const T = 'SYNTHtoken0123456789abcdef'

  it.each([
    ['a relative invitation path', `/invite/${T}`],
    ['an absolute invitation URL', `https://www.example.test/invite/${T}?retroId=1`],
    ['a login redirect to an invitation', `/login?next=/invite/${T}`],
    ['an encoded invitation path', `/auth/callback?next=%2Finvite%2F${T}`],
    ['a doubly encoded invitation path', `?redirect_to=x%253Fnext%253D%252Finvite%252F${T}`],
    ['an invitation inside an exception message', `Failed to fetch https://x.test/invite/${T}: timeout`],
    ['the invite lookup sent to the database', `GET https://p.example.test/rest/v1/invite_links?select=*&token=eq.${T}`],
    ['the join RPC argument', `{"p_token":"${T}"}`],
    ['an OAuth callback code', `https://x.test/auth/callback?code=${T}&next=/teams`],
    ['a recovery page code', `/reset-password?mode=reset&code=${T}`],
    ['a magic link', `https://p.example.test/auth/v1/verify?token=${T}&type=magiclink`],
    ['a token hash', `/auth/confirm?token_hash=${T}&type=recovery`],
    ['an implicit-flow fragment', `/reset-password#access_token=${T}&expires_in=3600&refresh_token=${T}&type=recovery`],
    ['OAuth state', `https://accounts.example.test/o/oauth2/auth?client_id=1&state=${T}`],
    ['an encoded callback inside another URL', `/authorize?redirect_to=https%3A%2F%2Fx.test%2Fcallback%3Fcode%3D${T}`],
    ['a query string without its "?"', `code=${T}&next=/x`],
    ['an encoded email', '/login?u=synthetic.person%40example.test'],
  ])('redacts %s', (_label, input) => {
    const out = redactString(input)
    expect(out).not.toContain(T)
    expect(out).not.toContain('synthetic.person')
    expect(out).toContain('[REDACTED')
  })

  it.each([
    ['Chrome', `POST https://fcm.googleapis.com/fcm/send/${T}:APA91b failed`],
    ['Firefox', `https://updates.push.services.mozilla.com/wpush/v2/${T}`],
    ['Safari', `https://web.push.apple.com/${T}`],
    ['Edge', `https://wns2-am3p.notify.windows.com/w/?token=${T}`],
    ['a saved subscription', `{"endpoint":"https://fcm.googleapis.com/fcm/send/${T}","p256dh":"${T}","auth":"${T}"}`],
    ['the call of the server to the database', `{"p_secret":"${T}","p_retro_id":"1"}`],
  ])('removes the push address of a browser: %s', (_label, input) => {
    expect(redactString(input)).not.toContain(T)
    expect(JSON.stringify(sanitizeSentryEvent({ extra: { endpoint: T, p256dh: T, note: input } }))).not.toContain(T)
  })

  it('keeps the route and the ordinary parameters', () => {
    expect(redactString(`https://x.test/invite/${T}?retroId=42`)).toBe('https://x.test/invite/[REDACTED]?retroId=42')
    expect(redactString(`/auth/callback?code=${T}&next=/teams#top`)).toBe('/auth/callback?code=[REDACTED]&next=/teams#top')
    expect(redactString(`/login?next=%2Finvite%2F${T}%3FretroId%3D42`)).toBe('/login?next=%2Finvite%2F[REDACTED]%3FretroId%3D42')
  })

  it.each([
    '/dashboard',
    '/teams/3f2b9c1a-0000-4000-8000-000000000001?tab=retros',
    '/retro/3f2b9c1a-0000-4000-8000-000000000001/board',
    'GET /invite/[token]',
    'src/app/invite/[token]/page.tsx',
    'https://x.test/_next/static/chunks/app/invite/%5Btoken%5D/page.js',
    'POST /rest/v1/retro_cards?select=*&retro_id=eq.42',
    '/search?postcode=ab1&encode=true',
    'AuthApiError code: refresh_token_not_found',
  ])('keeps a non-sensitive value: %s', (input) => {
    expect(redactString(input)).toBe(input)
  })

  it.each(['http://[', '%', '%2Finvite%2F', '/invite/', '?code=', '#access_token', 'https://%zz/invite//?code=&token'])(
    'accepts the malformed value %s',
    (input) => {
      expect(() => redactString(input)).not.toThrow()
    }
  )

  it('removes URL secrets everywhere in a serialised event', () => {
    const url = `https://x.test/invite/${T}`
    const clean = sanitizeSentryEvent({
      transaction: `GET /invite/${T}`,
      exception: { values: [{ value: `navigation to ${url} failed` }] },
      breadcrumbs: [
        { category: 'navigation', data: { from: `/invite/${T}`, to: `/login?next=%2Finvite%2F${T}` } },
        { category: 'fetch', data: { url: `/rest/v1/invite_links?token=eq.${T}` } },
      ],
      request: { url, query_string: [['code', T]], headers: { Referer: url } },
      spans: [{ description: `GET ${url}`, data: { 'http.query': `?code=${T}`, 'url.fragment': `access_token=${T}` } }],
      contexts: { params: { token: T } },
      urls: [`/auth/callback?code=${T}`],
    })

    expect(JSON.stringify(clean)).not.toContain('SYNTH')
  })

  it.each(['a', 'a@', 'sb-', '\n', '/invite/', '%2525', "on string '", 'token\\'])(
    'stays fast on a long adversarial input (%j)',
    (unit) => {
      const started = performance.now()
      redactString(unit.repeat(Math.ceil(100_000 / unit.length)))
      expect(performance.now() - started).toBeLessThan(1000)
    }
  )
})

describe('sanitizeSentryEvent', () => {
  const event = () => ({
    event_id: 'abc123',
    level: 'error',
    message: `session ${S.jwt}`,
    exception: {
      values: [
        {
          type: 'TypeError',
          value: `Cannot create property 'user' on string '{"access_token":"${S.access}"}'`,
          stacktrace: {
            frames: [{ filename: 'auth.js', lineno: 7, function: 'recover', vars: { currentSession: { a: S.access } } }],
          },
        },
      ],
    },
    breadcrumbs: [
      { category: 'console', message: `bad ${S.blob}`, data: { arguments: [`Bearer ${S.bearer}`] } },
      { category: 'fetch', data: { url: `https://x.test/t?code=${S.code}`, email: S.email, full_name: S.name, content: S.cookie, method: 'POST' } },
    ],
    request: {
      url: `https://x.test/auth/callback?code=${S.code}`,
      query_string: `code=${S.code}`,
      headers: { Authorization: `Bearer ${S.bearer}`, Cookie: `sb-a-auth-token=${S.cookie}`, 'user-agent': 'test-agent' },
      cookies: {
        'sb-a-auth-token': S.cookie,
        [`sb-a-auth-token-flow-${'f'.repeat(32)}-code-verifier`]: S.cookie,
        'sb-a-auth-token-flows-code-verifier': S.cookie,
      },
    },
    extra: {
      nested: { deeper: [{ access_token: S.access, refreshToken: S.refresh, newPassword: S.password }] },
      headerPairs: [['cookie', S.cookie]],
      error: new Error(`failed for ${S.email}`),
      nothing: null,
      missing: undefined,
      retroId: 'retro-42',
    },
    user: { id: 'user-1', email: S.email },
  })

  it('leaves none of the synthetic values anywhere in the serialised event', () => {
    expectNoSecrets(sanitizeSentryEvent(event()))
  })

  it('keeps useful debugging information', () => {
    const clean = sanitizeSentryEvent(event())!

    expect(clean.event_id).toBe('abc123')
    expect(clean.exception.values[0].type).toBe('TypeError')
    expect(clean.exception.values[0].value).toContain("Cannot create property 'user' on string")
    expect(clean.exception.values[0].stacktrace.frames[0]).toMatchObject({ filename: 'auth.js', lineno: 7, function: 'recover' })
    expect(clean.request.headers['user-agent']).toBe('test-agent')
    expect(clean.breadcrumbs[1].data.method).toBe('POST')
    expect(clean.extra.retroId).toBe('retro-42')
    expect(clean.user.id).toBe('user-1')
    expect(clean.extra.nothing).toBeNull()
  })

  it('does not modify the original object', () => {
    const original = event()
    sanitizeSentryEvent(original)
    expect(original.user.email).toBe(S.email)
  })

  it('handles cycles, deep nesting and odd values', () => {
    const cyclic: Record<string, unknown> = { token: S.access, big: BigInt(1), fn: () => 0 }
    cyclic.self = cyclic
    let deep: Record<string, unknown> = { token: S.access }
    for (let i = 0; i < 40; i++) deep = { deep }

    const clean = sanitizeSentryEvent({ cyclic, deep, list: [null, undefined] }) as { cyclic: Record<string, unknown> }

    expect(clean.cyclic.self).toBe('[Circular]')
    expect(JSON.stringify(sanitizeSentryEvent({ deep }))).not.toContain(S.access)
  })

  it('marks a value that cannot be read, without throwing', () => {
    const list = new Proxy([S.access], {
      get() {
        throw new Error('boom')
      },
    })

    expect(sanitizeSentryEvent<object>({ list })).toEqual({ list: '[Unreadable]' })
  })

  it('drops the contents instead of passing them through when sanitising fails', () => {
    const hostile = new Proxy(
      { event_id: 'abc', secret: S.access },
      {
        ownKeys() {
          throw new Error('boom')
        },
      }
    )

    const clean = sanitizeSentryEvent<object>(hostile)

    // Dropped (CR-06): the fallback no longer reads event_id from the original.
    expect(clean).toBeNull()
    expectNoSecrets(clean)
  })
})

describe('error helpers', () => {
  it('allowlists authentication error metadata', () => {
    expect(
      describeAuthError({ name: 'AuthApiError', code: 'bad_jwt', status: 401, message: S.access, session: S.access })
    ).toEqual({ name: 'AuthApiError', code: 'bad_jwt', status: 401 })
    expect(describeAuthError({ code: `x ${S.email}` })).toEqual({ name: 'UnknownError', code: 'unrecognized' })
    expect(describeAuthError(null)).toEqual({ name: 'UnknownError' })
  })

  it('copies errors without raw values, and accepts non-errors', () => {
    const source = Object.assign(new Error(`bad ${S.jwt}`), { session: S.access })
    const safe = toSafeError(source)

    expectNoSecrets([safe.message, safe.stack, { ...safe }])
    expect(toSafeError(undefined).message).toBe('Non-error value thrown')
  })
})

describe('CR-06: sanitizer failure handling', () => {
  const thrower = () => {
    throw new Error(`boom ${S.access}`)
  }

  it('survives a throwing event_id getter', () => {
    const event = { message: `failed for ${S.email}`, extra: { token: S.access } }
    Object.defineProperty(event, 'event_id', { enumerable: true, get: thrower })

    let result: unknown
    expect(() => (result = sanitizeSentryEvent(event))).not.toThrow()
    expect(JSON.stringify(result) ?? '').not.toContain('SYNTH')
  })

  it('survives a getter that throws when the fallback reads it', () => {
    // Enumeration fails first, so event_id is only read by a fallback.
    const event = new Proxy(
      { event_id: 'abc', level: 'error', secret: S.access },
      {
        ownKeys: thrower,
        get(target, key) {
          if (key === 'event_id') throw new Error(`fallback read ${S.refresh}`)
          return Reflect.get(target, key)
        },
      }
    )

    expect(() => sanitizeSentryEvent(event)).not.toThrow()
  })

  it('survives a Proxy that refuses enumeration and every read', () => {
    const event = new Proxy(
      { event_id: 'abc', secret: S.access },
      { ownKeys: thrower, get: thrower, getOwnPropertyDescriptor: thrower, has: thrower }
    )

    expect(() => sanitizeSentryEvent(event)).not.toThrow()
  })

  it('drops the event, so no hook sends anything of the original', () => {
    const event = new Proxy({ event_id: 'abc', message: `token ${S.jwt}`, user: { email: S.email } }, { ownKeys: thrower })

    const result = sanitizeSentryEvent(event)

    expect(result).toBeNull()
    expect(JSON.stringify(result)).not.toContain('SYNTH')
  })

  it('keeps ordinary safe metadata unchanged', () => {
    const event = { event_id: 'abc123', type: 'transaction', level: 'info', timestamp: 1700000000.5, platform: 'javascript', release: 'retro@1.2.3' }
    expect(sanitizeSentryEvent(event)).toEqual(event)
  })
})

describe('CR-07: safe authentication error metadata', () => {
  it('replaces unknown error names, even ones that look harmless', () => {
    expect(describeAuthError({ name: 'SYNTHsecret_name_0001' })).toEqual({ name: 'UnknownError' })
    expect(describeAuthError({ name: 'Error' })).toEqual({ name: 'Error' })
  })

  it('normalises unknown codes that passed the old format check', () => {
    const result = describeAuthError({ name: 'AuthApiError', code: 'SYNTHcode_with_valid_chars', status: 400 })
    expect(result).toEqual({ name: 'AuthApiError', code: 'unrecognized', status: 400 })
    expect(JSON.stringify(result)).not.toContain('SYNTH')
  })

  it.each([
    ['AuthApiError', 'refresh_token_not_found'],
    ['AuthApiError', 'bad_code_verifier'],
    ['AuthApiError', 'flow_state_expired'],
    ['AuthApiError', 'otp_expired'],
    ['AuthApiError', 'over_request_rate_limit'],
    ['AuthPKCEGrantCodeExchangeError', undefined],
    ['AuthSessionMissingError', undefined],
    ['AuthRetryableFetchError', undefined],
  ])('keeps the recognised error %s / %s', (name, code) => {
    expect(describeAuthError({ name, code })).toEqual({ name, code })
  })

  it.each([NaN, Infinity, -Infinity, -1, 0, 99, 600, 401.5, '401', null])('drops the invalid status %s', (status) => {
    expect(describeAuthError({ name: 'AuthApiError', status })).toEqual({ name: 'AuthApiError' })
  })

  it('keeps valid statuses', () => {
    expect(describeAuthError({ status: 100 }).status).toBe(100)
    expect(describeAuthError({ status: 599 }).status).toBe(599)
  })

  it('reads nothing it cannot read', () => {
    const unreadable = new Proxy({}, { get: () => { throw new Error(S.access) } })
    const getters = Object.defineProperties({}, {
      name: { get: () => { throw new Error(S.access) } },
      code: { get: () => { throw new Error(S.access) } },
    })

    expect(describeAuthError(unreadable)).toEqual({ name: 'UnknownError' })
    expect(describeAuthError(getters)).toEqual({ name: 'UnknownError' })
    expect(describeAuthError('SYNTH string error')).toEqual({ name: 'UnknownError' })
  })
})

describe('CR-07: toSafeError', () => {
  const serialise = (error: Error) => JSON.stringify([error.name, error.message, error.stack, { ...error }])

  it.each([TypeError, RangeError, SyntaxError, ReferenceError, URIError, EvalError])(
    'keeps the built-in %o',
    (Type) => {
      const safe = toSafeError(new Type('ordinary failure'))
      expect(safe.name).toBe(Type.name)
      expect(safe.stack?.split('\n')[0]).toBe(`${Type.name}: ordinary failure`)
    }
  )

  it('keeps recognised Supabase error names', () => {
    const source = Object.assign(new Error('Auth session missing!'), { name: 'AuthSessionMissingError' })
    expect(toSafeError(source).name).toBe('AuthSessionMissingError')
  })

  it('replaces an unknown name, also in the first line of the stack', () => {
    const source = new Error(`refused ${S.jwt}`)
    source.name = `SYNTHname ${S.access}`
    // V8 fixes the first line of the stack when the error is created.
    source.stack = `${source.name}: ${source.message}\n    at handler (src/lib/auth.ts:10:5)\n    at run (node:internal/x:1:1)`

    const safe = toSafeError(source)

    expect(safe.name).toBe('Error')
    expect(safe.stack?.split('\n')).toEqual([
      'Error: refused [REDACTED]',
      '    at handler (src/lib/auth.ts:10:5)',
      '    at run (node:internal/x:1:1)',
    ])
    expect(serialise(safe)).not.toContain('SYNTH')
  })

  it('does not repeat message lines that look like frames', () => {
    const source = new TypeError(`first line\n    at fakeFrame (${S.jwt})`)
    const safe = toSafeError(source)
    const lines = safe.stack!.split('\n')

    expect(lines.slice(0, 2)).toEqual(['TypeError: first line', '    at fakeFrame ([REDACTED])'])
    expect(lines.filter((line) => line.includes('fakeFrame'))).toHaveLength(1)
    expect(lines.length).toBeGreaterThan(2)
    expect(serialise(safe)).not.toContain('SYNTH')
  })

  it.each([
    ['a non-coercible name', () => Object.create(null)],
    ['a name with a throwing toString', () => ({ toString: () => { throw new Error(S.access) } })],
  ])('handles %s without coercing it', (_label, makeName) => {
    const source = new TypeError(`failed ${S.jwt}`)
    // V8 formats the stack on first access; do that before the name changes.
    void source.stack
    Object.defineProperty(source, 'name', { value: makeName() })

    let safe: Error | undefined
    expect(() => (safe = toSafeError(source))).not.toThrow()
    expect(safe!.name).toBe('Error')
    expect(safe!.stack?.split('\n')[0]).toBe('Error: failed [REDACTED]')
    expect(safe!.stack).toMatch(/\n {4}at /)
    expect(serialise(safe!)).not.toContain('SYNTH')
  })

  it('handles errors whose properties cannot be read', () => {
    const getters = new Error('x')
    for (const key of ['name', 'message', 'stack']) {
      Object.defineProperty(getters, key, { get: () => { throw new Error(S.access) } })
    }
    const proxy = new Proxy(new Error('x'), { get: () => { throw new Error(S.access) } })
    const prototypeTrap = new Proxy({}, { getPrototypeOf: () => { throw new Error(S.access) } })

    for (const value of [getters, proxy, prototypeTrap]) {
      let safe: Error | undefined
      expect(() => (safe = toSafeError(value))).not.toThrow()
      expect(safe).toBeInstanceOf(Error)
      expect(serialise(safe!)).not.toContain('SYNTH')
    }
  })
})
