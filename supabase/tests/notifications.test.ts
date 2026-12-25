/** Notifications for new retros (072): who can register, who is told, and that nobody reads a subscription. */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { isPushEndpoint } from '@/lib/push/endpoint'
import { MEMBER, MOD, OTHER_TEAM, OUTSIDER, reset, retro, TEAM } from './fixtures'
import { createReviewDb, type PgReviewDb } from './review-db'

const read = (file: string) => fs.readFileSync(`supabase/${file}`, 'utf8')
const M072 = read('migrations/072_retro_notifications.sql')
const UNDO = read('operations/rollback_072_retro_notifications.sql')
const PREFLIGHT = read('checks/989_notifications_preflight.sql')
const READINESS = read('checks/995_verify_production_readiness.sql')
const withoutTransaction = (sql: string) => sql.replace(/^(BEGIN|COMMIT);$/gm, '')

const id = (n: number) => `00000000-0000-4000-8000-${String(7000 + n).padStart(12, '0')}`
const [NEW_RETRO, SECOND, FOREIGN_NEW] = [1, 2, 3].map(id)
const SECRET = 'a-secret-only-the-server-knows-0123456789'
const session = (user: string, n = 0) => `${user.slice(0, -4)}${String(9000 + n * 100 + Number(user.slice(-2)))}`
const device = (name: string) => ({
  endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
  p256dh: name.padEnd(87, 'p').slice(0, 87),
  auth: name.padEnd(22, 'a').slice(0, 22),
})
type Row = Record<string, unknown>
type Answer = { rows: Row[]; error: string | null; code?: string }

describe.each(['review_062', 'baseline_062'])('notifications on %s', (name) => {
  let db: PgReviewDb
  beforeAll(async () => { db = await createReviewDb(name) })
  afterAll(() => db.pool.end())
  beforeEach(() => reset(db))

  type Tools = {
    sql: (text: string, values?: unknown[]) => Promise<Row[]>
    as: (user: string | null, text: string, values?: unknown[], sessionId?: string) => Promise<Answer>
    save: (user: string, d: ReturnType<typeof device>, sessionId?: string) => Promise<Answer>
    remove: (user: string | null, d: ReturnType<typeof device>) => Promise<Answer>
    claim: (user: string, retroId?: string, secret?: string) => Promise<{ retro: string; team: string; creator: string; devices: Row[] } | string | null>
    told: (user?: string, retroId?: string) => Promise<unknown>
  }
  /** Runs in a transaction that is rolled back, with a sender, a login for everybody and new retros. */
  async function scenario(fn: (t: Tools) => Promise<void>) {
    const c = await db.pool.connect()
    const sql: Tools['sql'] = async (text, values) => (await (c.query as (q: string, v?: unknown[]) => Promise<{ rows: Row[] }>)(text, values)).rows
    const as: Tools['as'] = async (user, text, values, sessionId) => {
      await sql('SAVEPOINT s')
      try {
        await sql(`SELECT set_config('request.jwt.claims', $1, true)`, [user ? JSON.stringify({ sub: user, session_id: sessionId ?? session(user) }) : ''])
        await sql(`SET LOCAL ROLE ${user ? 'authenticated' : 'anon'}`)
        const rows = await sql(text, values)
        await sql('RESET ROLE')
        return { rows, error: null }
      } catch (e) {
        await sql('ROLLBACK TO SAVEPOINT s')
        return { rows: [], error: (e as Error).message, code: (e as { code: string }).code }
      }
    }
    const save: Tools['save'] = (user, d, sessionId) => as(user, 'SELECT public.save_push_subscription($1, $2, $3)', [d.endpoint, d.p256dh, d.auth], sessionId)
    const remove: Tools['remove'] = (user, d) => as(user, 'SELECT public.remove_push_subscription($1, $2, $3)', [d.endpoint, d.p256dh, d.auth])
    const claim: Tools['claim'] = async (user, retroId = NEW_RETRO, secret = SECRET) => {
      const { rows, error } = await as(user, 'SELECT public.claim_retro_notification($1, $2) AS r', [secret, retroId])
      return error ?? (rows[0].r as never)
    }
    const told: Tools['told'] = async (user = MOD, retroId = NEW_RETRO) => {
      const answer = await claim(user, retroId)
      return answer && typeof answer === 'object' ? answer.devices.map((d) => String(d.endpoint).split('/').pop()).sort() : answer
    }
    try {
      await sql('BEGIN')
      await sql('INSERT INTO push_sender (secret_sha256) VALUES ($1)', [createHash('sha256').update(SECRET).digest('hex')])
      for (const user of [MOD, MEMBER, OUTSIDER]) for (const n of [0, 1]) await sql('INSERT INTO auth.sessions (id, user_id) VALUES ($1, $2)', [session(user, n), user])
      for (const r of [retro(NEW_RETRO, TEAM, 'lobby', MOD), retro(SECOND, TEAM, 'lobby', MOD), retro(FOREIGN_NEW, OTHER_TEAM, 'lobby', OUTSIDER)])
        await sql('INSERT INTO retros (id, team_id, name, template_type, phase, created_by, moderator_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $6, now())', [r.id, r.team_id, r.id === NEW_RETRO ? 'Sprint 24' : r.name, 'x', r.phase, r.created_by])
      await fn({ sql, as, save, remove, claim, told })
    } finally {
      await sql('ROLLBACK')
      c.release()
    }
  }

  // Who is told ------------------------------------------------------------

  it('tells the other members on all their devices, never the creator or another team', () => scenario(async ({ save, claim }) => {
    for (const [user, d] of [[MOD, 'creator'], [MEMBER, 'laptop'], [MEMBER, 'phone'], [OUTSIDER, 'other-team']])
      expect((await save(user, device(d))).error).toBeNull()
    const answer = await claim(MOD)
    expect(answer).toMatchObject({ retro: 'Sprint 24', team: 'T', creator: 'U0' })
    expect((answer as { devices: Row[] }).devices.map((d) => d.endpoint).sort()).toEqual([device('laptop').endpoint, device('phone').endpoint])
    expect(Object.keys((answer as { devices: Row[] }).devices[0]).sort()).toEqual(['auth', 'endpoint', 'id', 'p256dh'])
  }))

  it('announces a retro once, also after its phase changed or it was opened again', () => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('laptop'))
    expect(await told()).toEqual(['laptop'])
    expect(await told()).toBeNull()
    await sql(`UPDATE retros SET phase = 'write' WHERE id = $1`, [SECOND])
    expect(await told(MOD, SECOND)).toBeNull()
  }))

  it('two requests at the same moment announce it once', async () => {
    // Outside of the scenario: this needs two real transactions.
    const run = (text: string, values: unknown[] = []) => db.sql(text, values)
    await run('INSERT INTO push_sender (secret_sha256) VALUES ($1) ON CONFLICT (only_row) DO UPDATE SET secret_sha256 = EXCLUDED.secret_sha256', [createHash('sha256').update(SECRET).digest('hex')])
    await run(`INSERT INTO retros (id, team_id, name, template_type, phase, created_by, created_at) VALUES ($1, $2, 'n', 'x', 'lobby', $3, now())`, [NEW_RETRO, TEAM, MOD])
    try {
      const once = async () => {
        const c = await db.pool.connect()
        try {
          await c.query('BEGIN')
          await c.query(`SELECT set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: MOD })])
          await c.query('SET LOCAL ROLE authenticated')
          const { rows } = await c.query('SELECT public.claim_retro_notification($1, $2) AS r', [SECRET, NEW_RETRO])
          await c.query('COMMIT')
          return rows[0].r
        } finally { c.release() }
      }
      expect((await Promise.all(Array.from({ length: 6 }, once))).filter(Boolean)).toHaveLength(1)
    } finally {
      await run('DELETE FROM retro_notifications')
      await run('DELETE FROM push_sender')
      await run('DELETE FROM retros WHERE id = $1', [NEW_RETRO])
    }
  })

  it.each([
    ['is older than five minutes', `UPDATE retros SET created_at = now() - interval '6 minutes' WHERE id = '${NEW_RETRO}'`],
    ['is archived', `UPDATE retros SET archived_at = now() WHERE id = '${NEW_RETRO}'`],
    ['has started', `UPDATE retros SET phase = 'write' WHERE id = '${NEW_RETRO}'`],
    ['belongs to no team', `UPDATE retros SET team_id = NULL WHERE id = '${NEW_RETRO}'`],
    ['was created by somebody who left the team', `DELETE FROM team_members WHERE user_id = '${MOD}'`],
  ])('announces nothing when the retro %s', (_what, change) => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('laptop'))
    await sql(change)
    expect(await told()).toBeNull()
  }))

  it('follows membership at the moment of the announcement', () => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('leaver'))
    await save(OUTSIDER, device('joiner'))
    await sql('DELETE FROM team_members WHERE team_id = $1 AND user_id = $2', [TEAM, MEMBER])
    await sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [TEAM, OUTSIDER])
    expect(await told()).toEqual(['joiner'])
  }))

  it('respects the account switch and the choice for each team', () => scenario(async ({ sql, as, save, told }) => {
    await save(MEMBER, device('laptop'))
    await sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [OTHER_TEAM, MEMBER])
    expect((await as(MEMBER, 'INSERT INTO team_notification_mutes (user_id, team_id) VALUES ($1, $2)', [MEMBER, TEAM])).error).toBeNull()
    expect(await told()).toEqual([])
    expect(await told(OUTSIDER, FOREIGN_NEW)).toEqual(['laptop'])
    await as(MEMBER, 'DELETE FROM team_notification_mutes WHERE team_id = $1', [TEAM])
    expect(await told(MOD, SECOND)).toEqual(['laptop'])
    expect((await as(MEMBER, 'INSERT INTO notification_settings (user_id, enabled) VALUES ($1, false)', [MEMBER])).error).toBeNull()
    await sql('DELETE FROM retro_notifications')
    expect(await told()).toEqual([])
  }))

  it('stops after ten retros in an hour', () => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('laptop'))
    for (let n = 0; n < 10; n++) {
      await sql(`INSERT INTO retros (id, team_id, name, template_type, phase, created_by, created_at) VALUES ($1, $2, 'n', 'x', 'lobby', $3, now())`, [id(100 + n), TEAM, MOD])
      expect(await told(MOD, id(100 + n))).toEqual(['laptop'])
    }
    expect(await told()).toBeNull()
    await sql(`UPDATE retro_notifications SET created_at = now() - interval '61 minutes'`)
    expect(await told()).toEqual(['laptop'])
  }))

  // Who may ask --------------------------------------------------------------

  it('answers neither without the secret nor to anybody but the creator', () => scenario(async ({ sql, as, save, claim }) => {
    await save(MEMBER, device('laptop'))
    expect(await claim(MOD, NEW_RETRO, 'wrong')).toBe('Not allowed')
    expect(await claim(MOD, NEW_RETRO, null as never)).toBe('Not allowed')
    expect(await claim(MEMBER)).toBeNull()
    expect(await claim(OUTSIDER)).toBeNull()
    expect((await as(MEMBER, 'SELECT public.claim_test_notification($1, $2)', ['wrong', device('laptop').endpoint])).error).toBe('Not allowed')
    expect((await as(MEMBER, 'SELECT public.drop_push_subscriptions($1, $2)', ['wrong', []])).error).toBe('Not allowed')
    expect((await as(null, 'SELECT public.claim_retro_notification($1, $2)', [SECRET, NEW_RETRO])).code).toBe('42501')
    // Without a sender nothing is sent: the switch for all of it.
    await sql('DELETE FROM push_sender')
    expect(await claim(MOD)).toBe('Not allowed')
  }))

  it('shows a subscription, the sender and the log to nobody, not even their owner', () => scenario(async ({ as, save }) => {
    await save(MEMBER, device('laptop'))
    for (const user of [MEMBER, OUTSIDER, null]) for (const table of ['push_subscriptions', 'push_sender', 'retro_notifications']) {
      expect(await as(user, `SELECT * FROM public.${table}`)).toMatchObject({ rows: [], code: '42501' })
      expect(await as(user, `DELETE FROM public.${table}`)).toMatchObject({ code: '42501' })
    }
    expect((await as(MEMBER, `SELECT public.assert_push_sender('x')`)).code).toBe('42501')
  }))

  it('keeps the choices of a person to that person', () => scenario(async ({ as, sql }) => {
    await as(MEMBER, 'INSERT INTO notification_settings (user_id) VALUES ($1)', [MEMBER])
    await as(MEMBER, 'INSERT INTO team_notification_mutes (user_id, team_id) VALUES ($1, $2)', [MEMBER, TEAM])
    expect((await as(MOD, 'SELECT * FROM notification_settings')).rows).toEqual([])
    expect((await as(MOD, 'SELECT * FROM team_notification_mutes')).rows).toEqual([])
    await as(MOD, 'UPDATE notification_settings SET enabled = false')
    await as(MOD, 'DELETE FROM team_notification_mutes')
    expect(await sql('SELECT enabled FROM notification_settings')).toEqual([{ enabled: true }])
    expect(await sql('SELECT user_id FROM team_notification_mutes')).toEqual([{ user_id: MEMBER }])
    expect((await as(MOD, 'INSERT INTO notification_settings (user_id) VALUES ($1)', [OUTSIDER])).code).toBe('42501')
    expect((await as(MOD, 'INSERT INTO team_notification_mutes (user_id, team_id) VALUES ($1, $2)', [OUTSIDER, OTHER_TEAM])).code).toBe('42501')
    expect((await as(MOD, 'INSERT INTO team_notification_mutes (user_id, team_id) VALUES ($1, $2)', [MOD, OTHER_TEAM])).code).toBe('42501')
    expect((await as(null, 'SELECT * FROM notification_settings')).code).toBe('42501')
  }))

  // Browsers -----------------------------------------------------------------

  it('a browser goes over to the account that signs in there', () => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('shared'))
    expect((await save(OUTSIDER, device('shared'))).error).toBeNull()
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: OUTSIDER }])
    expect(await told()).toEqual([])
  }))

  it('nobody takes over a browser by its address alone', () => scenario(async ({ sql, save }) => {
    await save(MEMBER, device('laptop'))
    const guess = { ...device('laptop'), auth: 'z'.repeat(22) }
    expect(await save(OUTSIDER, guess)).toMatchObject({ code: '22023' })
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: MEMBER }])
  }))

  it('the browser removes itself, also for the account that used it before', () => scenario(async ({ sql, save, remove }) => {
    for (const who of [MEMBER, OUTSIDER]) {
      await save(MEMBER, device('laptop'))
      await remove(who, device('another'))
      expect((await remove(null, device('laptop'))).code).toBe('42501')
      expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: MEMBER }])
      await remove(who, device('laptop'))
      expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([])
    }
  }))

  it('nobody removes the browser of another account by its address, and nothing tells that it exists', () => scenario(async ({ sql, as, save, remove }) => {
    const laptop = device('laptop')
    await save(MEMBER, laptop)
    const unknown = await remove(OUTSIDER, device('unknown'))
    for (const guess of [{ auth: 'z'.repeat(22) }, { p256dh: 'z'.repeat(87) }, { auth: null }, { p256dh: null }, { auth: null, p256dh: null }, { auth: '', p256dh: '' }])
      expect(await remove(OUTSIDER, { ...laptop, ...guess } as typeof laptop)).toEqual(unknown)
    expect((await as(OUTSIDER, 'SELECT public.remove_push_subscription($1)', [laptop.endpoint])).code).toBe('42883')
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: MEMBER }])
    // Its owner may, from anywhere.
    await remove(MEMBER, { ...laptop, auth: 'z'.repeat(22) })
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([])
  }))

  it('two accounts take turns in one browser: it always belongs to the last one', () => scenario(async ({ sql, save, remove }) => {
    const shared = device('shared')
    await save(MEMBER, shared)
    // Without signing out, the next account removes what is left, and may turn it on for itself.
    await remove(OUTSIDER, shared)
    await save(OUTSIDER, shared)
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: OUTSIDER }])
    await save(MEMBER, shared)
    expect(await sql('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: MEMBER }])
  }))

  it('a browser that was not used for 90 days gets nothing and is deleted; a visit starts the time again', () => scenario(async ({ sql, as, save, told }) => {
    const age = (name: string, days: string) => sql('UPDATE push_subscriptions SET saved_at = now() - $2::interval WHERE endpoint = $1', [device(name).endpoint, days])
    const left = async () => (await sql('SELECT endpoint FROM push_subscriptions ORDER BY 1')).map((r) => String(r.endpoint).split('/').pop())
    for (const name of ['forgotten', 'recent', 'back']) await save(MEMBER, device(name))
    await age('forgotten', '90 days')
    await age('recent', '89 days 23 hours')
    await age('back', '200 days')
    expect(await told()).toEqual(['recent'])
    await save(MEMBER, device('back'))
    for (const user of [MEMBER, null]) expect((await as(user, 'SELECT public.delete_inactive_push_subscriptions()')).code).toBe('42501')
    // What the daily job runs, word for word.
    const jobs = await sql(`SELECT schedule, command, active FROM cron.job WHERE jobname = 'delete-inactive-push-subscriptions'`)
    expect(jobs).toEqual([{ schedule: '17 3 * * *', command: expect.any(String), active: true }])
    await sql(String(jobs[0].command))
    expect(await left()).toEqual(['back', 'recent'])
    expect(await told(MOD, SECOND)).toEqual(['back', 'recent'])
  }))

  it('a login that has ended gets nothing, and signing in again brings it back', () => scenario(async ({ sql, save, told }) => {
    await save(MEMBER, device('laptop'))
    await save(MEMBER, device('phone'), session(MEMBER, 1))
    await sql('DELETE FROM auth.sessions WHERE id = $1', [session(MEMBER)])
    expect(await told()).toEqual(['phone'])
    // The next save tidies up; the laptop itself comes back with its new login.
    await save(MEMBER, device('phone'), session(MEMBER, 1))
    expect(await sql('SELECT count(*)::int AS n FROM push_subscriptions')).toEqual([{ n: 1 }])
    await save(MEMBER, device('laptop'), session(MEMBER, 1))
    expect(await told(MOD, SECOND)).toEqual(['laptop', 'phone'])
    await sql(`UPDATE auth.sessions SET not_after = now() - interval '1 minute'`)
    await sql('DELETE FROM retro_notifications')
    expect(await told()).toEqual([])
  }))

  it('needs a login that exists and belongs to the caller', () => scenario(async ({ save }) => {
    expect((await save(MEMBER, device('laptop'), session(MOD))).error).toBe('Not signed in')
    expect((await save(MEMBER, device('laptop'), id(999))).error).toBe('Not signed in')
  }))

  it('keeps the ten browsers used last', () => scenario(async ({ sql, save }) => {
    for (let n = 0; n < 12; n++) {
      await save(MEMBER, device(`d${n}`))
      await sql(`UPDATE push_subscriptions SET saved_at = saved_at - interval '1 minute'`)
    }
    const left = (await sql('SELECT endpoint FROM push_subscriptions')).map((r) => String(r.endpoint).split('/').pop())
    expect(left).toHaveLength(10)
    expect(left).not.toContain('d0')
    expect(left).not.toContain('d1')
  }))

  it('saving again changes nothing but the login', () => scenario(async ({ sql, save }) => {
    await save(MEMBER, device('laptop'))
    const [before] = await sql('SELECT id FROM push_subscriptions')
    await save(MEMBER, device('laptop'), session(MEMBER, 1))
    expect(await sql('SELECT id, session_id FROM push_subscriptions')).toEqual([{ id: before.id, session_id: session(MEMBER, 1) }])
  }))

  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:DEF_-',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAA',
    'https://web.push.apple.com/QGuQ',
    'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA%3d',
  ])('the page and the database accept %s', (endpoint) => scenario(async ({ save }) => {
    expect(isPushEndpoint(endpoint)).toBe(true)
    expect((await save(MEMBER, { ...device('x'), endpoint })).error).toBeNull()
  }))

  it.each([
    'http://fcm.googleapis.com/fcm/send/a', 'https://fcm.googleapis.com:8443/a', 'https://user@fcm.googleapis.com/a',
    'https://fcm.googleapis.com@169.254.169.254/a', 'https://fcm.googleapis.com.example.test/a', 'https://example.test/fcm.googleapis.com/a',
    'https://127.0.0.1/a', 'https://localhost/a', 'https://notify.windows.com.example.test/a', 'https://push.apple.com.evil.test/a',
    'https://evilpush.apple.com.test/a', 'https://fcm.googleapis.com/', 'https://fcm.googleapis.com', 'https://fcm.googleapis.com/a b',
    'https://fcm.googleapis.com/a\nHost: x', 'https://fcm.googleapis.com\\@example.test/a', 'file:///etc/passwd', '',
    `https://fcm.googleapis.com/${'a'.repeat(1024)}`,
  ])('the page and the database refuse %j, without repeating it', (endpoint) => scenario(async ({ save, sql }) => {
    expect(isPushEndpoint(endpoint)).toBe(false)
    expect(await save(MEMBER, { ...device('x'), endpoint })).toMatchObject({ code: '22023', error: 'Not a push subscription' })
    expect(await sql('SELECT 1 FROM push_subscriptions')).toEqual([])
  }))

  it('a test goes to the own browser only, and at most every ten seconds for each person', () => scenario(async ({ sql, as, save, remove }) => {
    await save(MEMBER, device('laptop'))
    const test = async (user: string, name = 'laptop') => (await as(user, 'SELECT public.claim_test_notification($1, $2) AS r', [SECRET, device(name).endpoint])).rows[0].r
    expect(await test(MOD)).toEqual({ status: 'missing' })
    expect(await test(MEMBER)).toMatchObject({ status: 'ready', device: device('laptop') })
    expect(await test(MEMBER)).toEqual({ status: 'wait' })
    // Neither a new subscription, another browser nor the table gets around it.
    await remove(MEMBER, device('laptop'))
    await save(MEMBER, device('laptop'))
    expect(await test(MEMBER)).toEqual({ status: 'wait' })
    await save(MEMBER, device('phone'))
    expect(await test(MEMBER, 'phone')).toEqual({ status: 'wait' })
    expect((await as(MEMBER, 'UPDATE notification_settings SET tested_at = NULL')).code).toBe('42501')
    expect((await as(MEMBER, 'INSERT INTO notification_settings (user_id, tested_at) VALUES ($1, NULL)', [MEMBER])).code).toBe('42501')
    // What a person chose is not touched, and can still be saved.
    expect((await as(MEMBER, `INSERT INTO notification_settings (user_id, enabled) VALUES ($1, false)
      ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id, enabled = EXCLUDED.enabled`, [MEMBER])).error).toBeNull()
    await sql(`UPDATE notification_settings SET tested_at = now() - interval '11 seconds'`)
    expect(await test(MEMBER)).toMatchObject({ status: 'ready' })
    expect(await sql('SELECT user_id, enabled FROM notification_settings')).toEqual([{ user_id: MEMBER, enabled: false }])
  }))

  it('the server removes browsers that are gone', () => scenario(async ({ sql, as, save }) => {
    await save(MEMBER, device('laptop'))
    await save(MEMBER, device('phone'))
    const [gone] = await sql('SELECT id FROM push_subscriptions WHERE endpoint = $1', [device('laptop').endpoint])
    expect((await as(MOD, 'SELECT public.drop_push_subscriptions($1, $2)', [SECRET, [gone.id]])).error).toBeNull()
    expect(await sql('SELECT endpoint FROM push_subscriptions')).toEqual([{ endpoint: device('phone').endpoint }])
  }))

  // Rollout --------------------------------------------------------------------

  it('deleting a team, a retro or an account takes its rows along', () => scenario(async ({ sql, as, save, told }) => {
    await save(MEMBER, device('laptop'))
    await as(MEMBER, 'INSERT INTO notification_settings (user_id) VALUES ($1)', [MEMBER])
    await told()
    await sql('DELETE FROM retros WHERE id = $1', [NEW_RETRO])
    expect(await sql('SELECT 1 FROM retro_notifications')).toEqual([])
    const cascades = await sql(`SELECT conrelid::regclass::text AS t, confdeltype::text AS d FROM pg_constraint WHERE contype = 'f'
      AND conrelid IN ('push_subscriptions'::regclass, 'notification_settings'::regclass, 'team_notification_mutes'::regclass, 'retro_notifications'::regclass)`)
    expect(cascades).toHaveLength(7)
    expect(cascades.every((c) => c.d === 'c')).toBe(true)
  }))

  it('072 can be repeated and undone, touches nothing else, and the preflight and the readiness check agree', async () => {
    const c = await db.pool.connect()
    const rows = async (text: string) => (await c.query(text)).rows
    const verdict = async () => (await rows(PREFLIGHT))[0].status
    const others = async () => JSON.stringify(await rows(`
      SELECT 'p' AS k, tablename || policyname || coalesce(qual, '') || coalesce(with_check, '') AS v FROM pg_policies WHERE schemaname = 'public' AND tablename !~ 'notif|push'
      UNION ALL SELECT 'f', oid::regprocedure || md5(prosrc) || coalesce(proacl::text, '') FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname !~ 'push|notification'
      UNION ALL SELECT 'c', relname || coalesce(relacl::text, '') || relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname !~ 'push|notif'
      UNION ALL SELECT 't', tgrelid::regclass || tgname FROM pg_trigger WHERE NOT tgisinternal
      UNION ALL SELECT 'j', jobname FROM cron.job WHERE jobname !~ 'push'
      UNION ALL SELECT 'r', schemaname || tablename FROM pg_publication_tables ORDER BY 1, 2`))
    const readiness = async () => JSON.stringify((await rows(READINESS)).map((r) => [r.check_id, r.status]))
    try {
      await c.query('BEGIN')
      // The clock of retros.created_at is only right in UTC, which Supabase uses.
      await c.query(`SET LOCAL timezone = 'Europe/Istanbul'`)
      expect(await verdict()).toBe('STOP')
      await c.query(`SET LOCAL timezone = 'UTC'`)
      const [before, ready] = [await others(), await readiness()]
      expect(await verdict()).toBe('IN PLACE')
      await c.query(withoutTransaction(M072))
      expect(await verdict()).toBe('IN PLACE')
      await c.query('GRANT UPDATE (tested_at) ON public.notification_settings TO authenticated')
      expect(await verdict()).toBe('LOOK')
      await c.query(withoutTransaction(M072))
      expect(await verdict()).toBe('IN PLACE')
      // Without the daily job, addresses would be kept for longer than the privacy policy says.
      await c.query(`DELETE FROM cron.job WHERE jobname ~ 'push'`)
      expect(await verdict()).toBe('LOOK')
      await c.query(withoutTransaction(M072))
      await c.query(withoutTransaction(M072))
      expect(await rows(`SELECT jobname FROM cron.job WHERE jobname !~ '^delete-expired'`)).toEqual([{ jobname: 'delete-inactive-push-subscriptions' }])
      expect(await verdict()).toBe('IN PLACE')
      await c.query(`INSERT INTO cron.job (jobname, schedule, command) VALUES ('of somebody else', '* * * * *', 'SELECT 1')`)
      await c.query('GRANT SELECT ON public.push_subscriptions TO authenticated')
      expect(await verdict()).toBe('LOOK')
      // A visitor could call it: then it is a finding for the readiness check as well.
      await c.query('GRANT EXECUTE ON FUNCTION public.save_push_subscription(text, text, text) TO anon')
      expect(await readiness()).not.toBe(ready)
      await c.query(withoutTransaction(M072))
      expect(await verdict()).toBe('IN PLACE')
      await c.query(withoutTransaction(UNDO))
      expect(await verdict()).toBe('GO')
      expect(await rows(`SELECT jobname FROM cron.job WHERE jobname !~ '^delete-expired'`)).toEqual([{ jobname: 'of somebody else' }])
      await c.query(`DELETE FROM cron.job WHERE jobname = 'of somebody else'`)
      expect(await others()).toBe(before)
      expect(await readiness()).toBe(ready)
      await c.query(withoutTransaction(UNDO))
      await c.query(withoutTransaction(M072))
      expect(await verdict()).toBe('IN PLACE')
      expect(await others()).toBe(before)
      await c.query('ALTER TABLE auth.sessions RENAME TO sessions_gone')
      expect(await verdict()).toBe('STOP')
      await expect(c.query(withoutTransaction(M072))).rejects.toThrow('Nothing was changed')
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  })
})
